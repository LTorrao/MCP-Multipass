// Gmail MCP server: a small stateless MCP server that exposes Gmail REST
// read-only tools (`gmail_list_messages`, `gmail_get_message`) to an MCP host.
//
// Authorization model (see odd/tasks/gmail-preset.md, S3):
// - Every `POST /mcp` must carry `Authorization: Bearer <token>` issued by
//   Google for this resource. Before any JSON-RPC handling we verify the token
//   against `GET <gmailApiBaseUrl>/gmail/v1/users/me/profile`. We verify on
//   every request (instead of trusting the presence of the header) so that a
//   Google 401 surfaces as an MCP HTTP 401 with a `WWW-Authenticate:
//   Bearer resource_metadata=...` header, which lets the Multipass SDK refresh
//   or re-run authorization; other upstream failures surface as HTTP 502.
// - Token values are never logged anywhere in this file.
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ToolInputError } from "./tools.ts";
import type { ToolCallResult, ToolDefinition } from "./tools.ts";

const SERVER_NAME = "mcp-multipass-gmail";
const SERVER_VERSION = "0.1.0";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_GMAIL_API_BASE_URL = "https://gmail.googleapis.com";
const AUTHORIZATION_SERVERS = ["https://accounts.google.com"];
const SCOPES_SUPPORTED = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "openid",
  "email",
];

export const GMAIL_TOOLS: ToolDefinition[] = [
  {
    name: "gmail_list_messages",
    description:
      "List messages from the connected Gmail account (id, from, subject, date, snippet).",
    inputSchema: {
      type: "object",
      properties: {
        maxResults: {
          type: "number",
          description: "Maximum number of messages to return (1-50, default 10).",
        },
        query: {
          type: "string",
          description: "Optional Gmail search query, for example 'from:alice'.",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "gmail_get_message",
    description: "Fetch one Gmail message including its plain-text body.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Message identifier from gmail_list_messages." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
];

export interface GmailMcpServerOptions {
  /** Port to listen on; 0 picks an ephemeral port. Defaults to 8787. */
  port?: number;
  /** Bind address. Defaults to 127.0.0.1. */
  host?: string;
  /** Fetch implementation used for Gmail REST calls (injectable for tests). */
  fetchImpl?: typeof fetch;
  /** Gmail REST base URL. Defaults to https://gmail.googleapis.com. */
  gmailApiBaseUrl?: string;
}

export interface GmailMcpServer {
  host: string;
  port: number;
  /** Origin of the bound server, e.g. http://127.0.0.1:8787. */
  origin: string;
  /** MCP endpoint URL, e.g. http://127.0.0.1:8787/mcp. */
  url: string;
  close: () => Promise<void>;
}

/** Google rejected the bearer token (HTTP 401): the client must refresh or re-authorize. */
class UpstreamUnauthorizedError extends Error {}

/** Any other Gmail API failure (network error, 5xx, 4xx other than 401). */
class UpstreamError extends Error {}

function corsHeaders(req: IncomingMessage): Record<string, string> {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "*";
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    "access-control-allow-headers": "content-type, accept, authorization, mcp-protocol-version",
    "access-control-expose-headers": "www-authenticate",
    vary: "Origin",
  };
}

function sendJson(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  payload: unknown,
  extra?: Record<string, string>,
): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    ...corsHeaders(req),
    ...extra,
  });
  res.end(body);
}

function sendEmpty(req: IncomingMessage, res: ServerResponse, status: number, extra?: Record<string, string>): void {
  res.writeHead(status, { ...corsHeaders(req), ...extra });
  res.end();
}

class BodyTooLargeError extends Error {}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_BODY_BYTES) {
      throw new BodyTooLargeError("Request body too large");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function rpcError(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function rpcResult(id: unknown, result: unknown): Record<string, unknown> {
  return { jsonrpc: "2.0", id, result };
}

function extractBearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== "string") {
    return null;
  }
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

function textResult(text: string): ToolCallResult {
  return { content: [{ type: "text", text }] };
}

interface GmailRequestContext {
  token: string;
  fetchImpl: typeof fetch;
  gmailApiBaseUrl: string;
}

async function gmailFetch(context: GmailRequestContext, url: string): Promise<any> {
  let response: Response;
  try {
    response = await context.fetchImpl(url, {
      method: "GET",
      headers: { authorization: `Bearer ${context.token}` },
    });
  } catch {
    // Network-level failure talking to Gmail; the token value is never logged.
    throw new UpstreamError("Gmail API request failed");
  }
  if (response.status === 401) {
    throw new UpstreamUnauthorizedError("Gmail API rejected the access token");
  }
  if (!response.ok) {
    throw new UpstreamError(`Gmail API returned HTTP ${response.status}`);
  }
  try {
    return await response.json();
  } catch {
    throw new UpstreamError("Gmail API returned invalid JSON");
  }
}

function headerValue(headers: unknown, name: string): string {
  if (!Array.isArray(headers)) {
    return "";
  }
  const target = name.toLowerCase();
  for (const entry of headers) {
    if (typeof entry === "object" && entry !== null) {
      const record = entry as Record<string, unknown>;
      if (typeof record.name === "string" && record.name.toLowerCase() === target && typeof record.value === "string") {
        return record.value;
      }
    }
  }
  return "";
}

async function listMessages(context: GmailRequestContext, args: Record<string, unknown>): Promise<ToolCallResult> {
  let maxResults = 10;
  if (args.maxResults !== undefined) {
    if (typeof args.maxResults !== "number" || !Number.isFinite(args.maxResults)) {
      throw new ToolInputError("Argument 'maxResults' must be a number.");
    }
    maxResults = Math.min(50, Math.max(1, Math.trunc(args.maxResults)));
  }
  let query: string | undefined;
  if (args.query !== undefined) {
    if (typeof args.query !== "string") {
      throw new ToolInputError("Argument 'query' must be a string.");
    }
    query = args.query;
  }

  let listUrl = `${context.gmailApiBaseUrl}/gmail/v1/users/me/messages?maxResults=${maxResults}`;
  if (query !== undefined && query.length > 0) {
    listUrl += `&q=${encodeURIComponent(query)}`;
  }
  const listing = await gmailFetch(context, listUrl);
  const ids: string[] = Array.isArray(listing?.messages)
    ? listing.messages
        .map((message: unknown) => {
          const record = message as Record<string, unknown> | null;
          return typeof record?.id === "string" ? record.id : null;
        })
        .filter((id: string | null): id is string => id !== null)
    : [];

  const metadataUrl = (id: string): string =>
    `${context.gmailApiBaseUrl}/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`;

  const messages = await Promise.all(
    ids.map(async (id) => {
      const detail = await gmailFetch(context, metadataUrl(id));
      const payload = detail?.payload ?? {};
      return {
        id: typeof detail?.id === "string" ? detail.id : id,
        from: headerValue(payload.headers, "From"),
        subject: headerValue(payload.headers, "Subject"),
        date: headerValue(payload.headers, "Date"),
        snippet: typeof detail?.snippet === "string" ? detail.snippet : "",
      };
    }),
  );
  return textResult(JSON.stringify(messages));
}

function findPlainTextBody(payload: any): string | null {
  if (payload === null || typeof payload !== "object") {
    return null;
  }
  if (payload.mimeType === "text/plain" && typeof payload.body?.data === "string" && payload.body.data.length > 0) {
    return Buffer.from(payload.body.data, "base64url").toString("utf8");
  }
  if (Array.isArray(payload.parts)) {
    for (const part of payload.parts) {
      const found = findPlainTextBody(part);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
}

async function getMessage(context: GmailRequestContext, args: Record<string, unknown>): Promise<ToolCallResult> {
  const id = args.id;
  if (typeof id !== "string" || id.trim().length === 0) {
    throw new ToolInputError("Argument 'id' must be a non-empty string.");
  }
  const detail = await gmailFetch(
    context,
    `${context.gmailApiBaseUrl}/gmail/v1/users/me/messages/${encodeURIComponent(id.trim())}?format=full`,
  );
  const payload = detail?.payload ?? {};
  const decoded = findPlainTextBody(payload);
  return textResult(
    JSON.stringify({
      id: typeof detail?.id === "string" ? detail.id : id.trim(),
      from: headerValue(payload.headers, "From"),
      subject: headerValue(payload.headers, "Subject"),
      date: headerValue(payload.headers, "Date"),
      // Prefer the decoded text/plain body; fall back to the Gmail snippet.
      body: decoded ?? (typeof detail?.snippet === "string" ? detail.snippet : ""),
    }),
  );
}

async function callGmailTool(
  context: GmailRequestContext,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolCallResult> {
  switch (name) {
    case "gmail_list_messages":
      return await listMessages(context, args);
    case "gmail_get_message":
      return await getMessage(context, args);
    default:
      throw new ToolInputError(`Unknown tool: ${name}`);
  }
}

async function handleRpcMessage(
  context: GmailRequestContext,
  message: unknown,
): Promise<{ status: number; body?: Record<string, unknown> }> {
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    return { status: 400, body: rpcError(null, -32600, "Invalid Request") };
  }
  const request = message as Record<string, unknown>;
  if (request.jsonrpc !== "2.0" || typeof request.method !== "string") {
    return { status: 400, body: rpcError(request.id, -32600, "Invalid Request") };
  }
  const hasId = Object.prototype.hasOwnProperty.call(request, "id");
  const id = request.id;
  const method = request.method;
  const params = request.params;

  if (!hasId) {
    // JSON-RPC notification (for example notifications/initialized): accept without a response body.
    return { status: 202 };
  }

  if (method === "initialize") {
    const requestedVersion =
      typeof params === "object" && params !== null && typeof (params as Record<string, unknown>).protocolVersion === "string"
        ? ((params as Record<string, unknown>).protocolVersion as string)
        : undefined;
    const protocolVersion =
      requestedVersion && SUPPORTED_PROTOCOL_VERSIONS.includes(requestedVersion)
        ? requestedVersion
        : SUPPORTED_PROTOCOL_VERSIONS[0];
    return {
      status: 200,
      body: rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      }),
    };
  }

  if (method === "ping") {
    return { status: 200, body: rpcResult(id, {}) };
  }

  if (method === "tools/list") {
    return { status: 200, body: rpcResult(id, { tools: GMAIL_TOOLS }) };
  }

  if (method === "tools/call") {
    if (typeof params !== "object" || params === null || Array.isArray(params)) {
      return { status: 200, body: rpcError(id, -32602, "Invalid params: expected an object") };
    }
    const call = params as Record<string, unknown>;
    if (typeof call.name !== "string" || call.name.length === 0) {
      return { status: 200, body: rpcError(id, -32602, "Invalid params: missing tool name") };
    }
    let args: Record<string, unknown> = {};
    if (call.arguments !== undefined) {
      if (typeof call.arguments !== "object" || call.arguments === null || Array.isArray(call.arguments)) {
        return { status: 200, body: rpcError(id, -32602, "Invalid params: arguments must be an object") };
      }
      args = call.arguments as Record<string, unknown>;
    }
    const result = await callGmailTool(context, call.name, args);
    return { status: 200, body: rpcResult(id, result) };
  }

  return { status: 200, body: rpcError(id, -32601, `Method not found: ${method}`) };
}

export async function startGmailMcpServer(options: GmailMcpServerOptions = {}): Promise<GmailMcpServer> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 8787;
  const fetchImpl = options.fetchImpl ?? fetch;
  const gmailApiBaseUrl = (options.gmailApiBaseUrl ?? DEFAULT_GMAIL_API_BASE_URL).replace(/\/+$/, "");
  let boundPort = requestedPort;

  const sendUnauthorized = (req: IncomingMessage, res: ServerResponse): void => {
    sendJson(
      req,
      res,
      401,
      { error: "unauthorized", message: "A valid Google access token is required" },
      {
        // RFC 9449 / RFC 6750 style challenge pointing the client at the
        // protected-resource metadata document so it can discover the
        // authorization server.
        "www-authenticate": `Bearer resource_metadata="http://${host}:${boundPort}/.well-known/oauth-protected-resource/mcp"`,
      },
    );
  };

  const server = createServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      console.error("Unhandled request error:", error);
      if (!res.headersSent) {
        sendJson(req, res, 500, rpcError(null, -32603, "Internal error"));
      } else {
        res.end();
      }
    });
  });

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? `${host}:${boundPort}`}`);
    const pathname = url.pathname;

    if (method === "OPTIONS") {
      sendEmpty(req, res, 204, { "access-control-max-age": "600" });
      return;
    }

    if (pathname === "/health" && method === "GET") {
      sendJson(req, res, 200, { status: "ok", tools: GMAIL_TOOLS.map((tool) => tool.name) });
      return;
    }

    if (pathname === "/.well-known/oauth-protected-resource/mcp" && method === "GET") {
      sendJson(req, res, 200, {
        resource: `http://${host}:${boundPort}/mcp`,
        authorization_servers: AUTHORIZATION_SERVERS,
        scopes_supported: SCOPES_SUPPORTED,
      });
      return;
    }

    if (pathname === "/mcp") {
      if (method === "GET") {
        // This server is stateless and does not offer a server-initiated SSE stream.
        sendJson(req, res, 405, rpcError(null, -32600, "Method Not Allowed: use POST for Streamable HTTP"), {
          allow: "POST, DELETE, OPTIONS",
        });
        return;
      }
      if (method === "DELETE") {
        sendEmpty(req, res, 204);
        return;
      }
      if (method === "POST") {
        const token = extractBearerToken(req);
        if (token === null) {
          sendUnauthorized(req, res);
          return;
        }

        // Verify the bearer token against Gmail before any JSON-RPC handling
        // (see the authorization model comment at the top of this file).
        const context: GmailRequestContext = { token, fetchImpl, gmailApiBaseUrl };
        let profileResponse: Response;
        try {
          profileResponse = await fetchImpl(`${gmailApiBaseUrl}/gmail/v1/users/me/profile`, {
            method: "GET",
            headers: { authorization: `Bearer ${token}` },
          });
        } catch {
          sendJson(req, res, 502, { error: "upstream_error", message: "Failed to verify the access token with Gmail" });
          return;
        }
        if (profileResponse.status === 401) {
          sendUnauthorized(req, res);
          return;
        }
        if (!profileResponse.ok) {
          sendJson(req, res, 502, {
            error: "upstream_error",
            message: `Gmail API returned HTTP ${profileResponse.status} while verifying the access token`,
          });
          return;
        }

        let rawBody: string;
        try {
          rawBody = await readBody(req);
        } catch (error) {
          if (error instanceof BodyTooLargeError) {
            sendJson(req, res, 413, rpcError(null, -32600, "Request body too large"));
            return;
          }
          throw error;
        }

        let parsed: unknown;
        try {
          parsed = JSON.parse(rawBody);
        } catch {
          sendJson(req, res, 400, rpcError(null, -32700, "Parse error"));
          return;
        }

        let outcome: { status: number; body?: Record<string, unknown> };
        try {
          outcome = await handleRpcMessage(context, parsed);
        } catch (error) {
          if (error instanceof ToolInputError) {
            sendJson(req, res, 200, rpcError((parsed as Record<string, unknown>).id, -32602, error.message));
            return;
          }
          if (error instanceof UpstreamUnauthorizedError) {
            sendUnauthorized(req, res);
            return;
          }
          if (error instanceof UpstreamError) {
            sendJson(req, res, 502, { error: "upstream_error", message: error.message });
            return;
          }
          throw error;
        }
        if (outcome.body === undefined) {
          sendEmpty(req, res, outcome.status);
          return;
        }
        sendJson(req, res, outcome.status, outcome.body);
        return;
      }
      sendJson(req, res, 405, rpcError(null, -32600, "Method Not Allowed"), { allow: "POST, DELETE, OPTIONS" });
      return;
    }

    sendJson(req, res, 404, { error: "not_found", message: `No route for ${method} ${pathname}` });
  }

  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(requestedPort, host, () => {
      const address = server.address();
      if (address !== null && typeof address === "object") {
        boundPort = address.port;
      }
      resolvePromise();
    });
  });

  return {
    host,
    port: boundPort,
    origin: `http://${host}:${boundPort}`,
    url: `http://${host}:${boundPort}/mcp`,
    close: () =>
      new Promise<void>((resolvePromise, rejectPromise) => {
        server.close((error) => (error ? rejectPromise(error) : resolvePromise()));
      }),
  };
}

const isMain =
  process.argv[1] !== undefined && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isMain) {
  const envPort = Number(process.env.GMAIL_MCP_PORT ?? "8787");
  const instance = await startGmailMcpServer({
    port: Number.isInteger(envPort) && envPort >= 0 ? envPort : 8787,
  });
  console.log(`${SERVER_NAME} listening on ${instance.url}`);

  const shutdown = (): void => {
    instance.close().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
