// Mastodon MCP server: a small stateless MCP server that exposes Mastodon
// read-only tools (`mastodon_list_posts`, `mastodon_get_post`) to an MCP host.
//
// Authorization model (see odd/tasks/mastodon-preset.md, S2):
// - The local server lazily registers a Mastodon application on the first
//   `GET /oauth-client` request (`POST {instance}/api/v1/apps`) and caches the
//   client credentials in memory. The credentials are returned only to the
//   loopback caller on `/oauth-client`; they are never logged.
// - Every `POST /mcp` must carry `Authorization: Bearer <token>` issued by the
//   configured Mastodon instance. Before any JSON-RPC handling we verify the
//   token against `GET {instance}/api/v1/accounts/verify_credentials`. A
//   Mastodon 401 surfaces as an MCP HTTP 401 with a `WWW-Authenticate:
//   Bearer resource_metadata=...` header; other upstream failures surface as
//   HTTP 502 with a generic message.
// - Token values and client secrets are never logged anywhere in this file.
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ToolInputError } from "./tools.ts";
import type { ToolCallResult, ToolDefinition } from "./tools.ts";

const SERVER_NAME = "mcp-multipass-mastodon";
const SERVER_VERSION = "0.1.0";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY_BYTES = 1024 * 1024;
const DEFAULT_PORT = 8788;
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_INSTANCE_URL = "https://mastodon.social";
const DEFAULT_CALLBACK_URL = "http://127.0.0.1:8765/callback";
const CLIENT_NAME = "MCP Multipass Web Sample";
const WEBSITE = "https://github.com/LTorrao/MCP-Multipass";
const SCOPES = ["read:statuses", "read:accounts"];
const SCOPES_PARAM = SCOPES.join(" ");
const MAX_POSTS_LIMIT = 40;
const MIN_POSTS_LIMIT = 1;
const DEFAULT_POSTS_LIMIT = 30;
const SNIPPET_LENGTH = 160;
const POST_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export const MASTODON_TOOLS: ToolDefinition[] = [
  {
    name: "mastodon_list_posts",
    description:
      "List the connected Mastodon account's most recent posts (id, author, createdAt, url, text, snippet).",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "number",
          description: "Maximum number of posts to return (1-40, default 30).",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mastodon_get_post",
    description: "Fetch one Mastodon post including its plain-text body.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "Post identifier from mastodon_list_posts." },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "mastodon_trending_tags",
    description:
      "List the Mastodon instance's currently trending hashtags (name, url, and the latest day's post and people counts).",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "number",
          description: "Maximum number of hashtags to return (1-40, default 20).",
        },
      },
      additionalProperties: false,
    },
  },
];

export interface MastodonMcpServerOptions {
  /** Port to listen on; 0 picks an ephemeral port. Defaults to 8788. */
  port?: number;
  /** Bind address. Defaults to 127.0.0.1. */
  host?: string;
  /** Mastodon instance base URL. Defaults to https://mastodon.social. */
  instanceUrl?: string;
  /** OAuth redirect URI registered with the instance. Defaults to http://127.0.0.1:8765/callback. */
  callbackUrl?: string;
  /** Fetch implementation used for Mastodon REST calls (injectable for tests). */
  fetchImpl?: typeof fetch;
}

export interface MastodonMcpServer {
  host: string;
  port: number;
  /** Origin of the bound server, e.g. http://127.0.0.1:8788. */
  origin: string;
  /** MCP endpoint URL, e.g. http://127.0.0.1:8788/mcp. */
  url: string;
  close: () => Promise<void>;
}

interface RegisteredClient {
  clientId: string;
  clientSecret: string;
}

/** Mastodon rejected the bearer token (HTTP 401): the client must refresh or re-authorize. */
class UpstreamUnauthorizedError extends Error {}

/** Any other Mastodon API failure (network error, 5xx, 4xx other than 401). */
class UpstreamError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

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

interface MastodonRequestContext {
  token: string;
  fetchImpl: typeof fetch;
  instanceUrl: string;
}

async function mastodonFetch(context: MastodonRequestContext, url: string): Promise<any> {
  let response: Response;
  try {
    response = await context.fetchImpl(url, {
      method: "GET",
      headers: { authorization: `Bearer ${context.token}` },
    });
  } catch {
    // Network-level failure talking to Mastodon; the token value is never logged.
    throw new UpstreamError("Mastodon API request failed");
  }
  if (response.status === 401) {
    throw new UpstreamUnauthorizedError("Mastodon API rejected the access token");
  }
  if (!response.ok) {
    throw new UpstreamError(`Mastodon API returned HTTP ${response.status}`, response.status);
  }
  try {
    return await response.json();
  } catch {
    throw new UpstreamError("Mastodon API returned invalid JSON");
  }
}

function decodeEntities(input: string): string {
  const named: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
  };
  return input
    .replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (match, entity: string) => {
      if (entity.startsWith("#x") || entity.startsWith("#X")) {
        const code = Number.parseInt(entity.slice(2), 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      if (entity.startsWith("#")) {
        const code = Number.parseInt(entity.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      const decoded = named[entity.toLowerCase()];
      return decoded !== undefined ? decoded : match;
    });
}

function stripHtml(input: unknown): string {
  if (typeof input !== "string") {
    return "";
  }
  return decodeEntities(input.replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function statusAuthor(status: any): string {
  const account = status?.account ?? {};
  if (typeof account.acct === "string" && account.acct.length > 0) {
    return account.acct;
  }
  if (typeof account.display_name === "string" && account.display_name.length > 0) {
    return account.display_name;
  }
  if (typeof account.username === "string") {
    return account.username;
  }
  return "";
}

function statusUrl(status: any): string {
  if (typeof status?.url === "string" && status.url.length > 0) {
    return status.url;
  }
  return typeof status?.uri === "string" ? status.uri : "";
}

function statusText(status: any): string {
  return stripHtml(status?.content);
}

async function listPosts(context: MastodonRequestContext, args: Record<string, unknown>): Promise<ToolCallResult> {
  let limit = DEFAULT_POSTS_LIMIT;
  if (args.limit !== undefined) {
    if (typeof args.limit !== "number" || !Number.isFinite(args.limit)) {
      throw new ToolInputError("Argument 'limit' must be a number.");
    }
    limit = Math.min(MAX_POSTS_LIMIT, Math.max(MIN_POSTS_LIMIT, Math.trunc(args.limit)));
  }

  const account = await mastodonFetch(
    context,
    `${context.instanceUrl}/api/v1/accounts/verify_credentials`,
  );
  const accountId = typeof account?.id === "string" ? account.id : null;
  if (accountId === null || accountId.length === 0) {
    throw new UpstreamError("Mastodon API returned an invalid account");
  }

  const statuses = await mastodonFetch(
    context,
    `${context.instanceUrl}/api/v1/accounts/${encodeURIComponent(accountId)}/statuses?limit=${limit}&exclude_replies=true&exclude_reblogs=true`,
  );
  const list: unknown[] = Array.isArray(statuses) ? statuses : [];
  const posts = list.map((status: any) => {
    const text = statusText(status);
    return {
      id: typeof status?.id === "string" ? status.id : "",
      author: statusAuthor(status),
      createdAt: typeof status?.created_at === "string" ? status.created_at : "",
      url: statusUrl(status),
      text,
      snippet: text.length > SNIPPET_LENGTH ? text.slice(0, SNIPPET_LENGTH) : text,
    };
  });
  return textResult(JSON.stringify(posts));
}

async function getPost(context: MastodonRequestContext, args: Record<string, unknown>): Promise<ToolCallResult> {
  const rawId = args.id;
  if (typeof rawId !== "string" || !POST_ID_PATTERN.test(rawId)) {
    throw new ToolInputError("Argument 'id' must match ^[A-Za-z0-9_-]{1,128}$.");
  }
  let status: any;
  try {
    status = await mastodonFetch(
      context,
      `${context.instanceUrl}/api/v1/statuses/${encodeURIComponent(rawId)}`,
    );
  } catch (error) {
    if (error instanceof UpstreamError && error.status === 404) {
      throw new ToolInputError(`Unknown post: ${rawId}`);
    }
    throw error;
  }
  return textResult(
    JSON.stringify({
      id: typeof status?.id === "string" ? status.id : rawId,
      author: statusAuthor(status),
      createdAt: typeof status?.created_at === "string" ? status.created_at : "",
      url: statusUrl(status),
      text: statusText(status),
    }),
  );
}

const TRENDING_TAGS_DEFAULT_LIMIT = 20;

/**
 * Reads a numeric counter from the tag history entry with the greatest `day`
 * timestamp (the latest full day of statistics the instance reports).
 */
function tagHistoryCount(tag: any, field: "uses" | "accounts"): number {
  const history = Array.isArray(tag?.history) ? tag.history : [];
  let best: any = null;
  for (const entry of history) {
    if (typeof entry !== "object" || entry === null) continue;
    const day = Number.parseInt(String((entry as any).day ?? ""), 10);
    if (!Number.isFinite(day) || (best !== null && day < Number.parseInt(String(best.day ?? ""), 10))) continue;
    best = entry;
  }
  if (best === null) return 0;
  const value = Number.parseInt(String((best as any)[field] ?? ""), 10);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

async function trendingTags(context: MastodonRequestContext, args: Record<string, unknown>): Promise<ToolCallResult> {
  let limit = TRENDING_TAGS_DEFAULT_LIMIT;
  if (args.limit !== undefined) {
    if (typeof args.limit !== "number" || !Number.isFinite(args.limit)) {
      throw new ToolInputError("Argument 'limit' must be a number.");
    }
    limit = Math.min(MAX_POSTS_LIMIT, Math.max(MIN_POSTS_LIMIT, Math.trunc(args.limit)));
  }

  let payload: any;
  try {
    payload = await mastodonFetch(context, `${context.instanceUrl}/api/v1/trends/tags?limit=${limit}`);
  } catch (error) {
    // Older Mastodon releases expose trends under /api/v1/trends.
    if (!(error instanceof UpstreamError) || error.status !== 404) {
      throw error;
    }
    payload = await mastodonFetch(context, `${context.instanceUrl}/api/v1/trends?limit=${limit}`);
  }
  const list: unknown[] = Array.isArray(payload) ? payload : [];
  const tags = list.map((tag: any) => ({
    name: typeof tag?.name === "string" ? tag.name : "",
    url: typeof tag?.url === "string" ? tag.url : "",
    uses: tagHistoryCount(tag, "uses"),
    accounts: tagHistoryCount(tag, "accounts"),
  }));
  return textResult(JSON.stringify(tags));
}

async function callMastodonTool(
  context: MastodonRequestContext,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolCallResult> {
  switch (name) {
    case "mastodon_list_posts":
      return await listPosts(context, args);
    case "mastodon_get_post":
      return await getPost(context, args);
    case "mastodon_trending_tags":
      return await trendingTags(context, args);
    default:
      throw new ToolInputError(`Unknown tool: ${name}`);
  }
}

async function handleRpcMessage(
  context: MastodonRequestContext,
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
    return { status: 200, body: rpcResult(id, { tools: MASTODON_TOOLS }) };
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
    const result = await callMastodonTool(context, call.name, args);
    return { status: 200, body: rpcResult(id, result) };
  }

  return { status: 200, body: rpcError(id, -32601, `Method not found: ${method}`) };
}

export async function startMastodonMcpServer(options: MastodonMcpServerOptions = {}): Promise<MastodonMcpServer> {
  const host = options.host ?? DEFAULT_HOST;
  const requestedPort = options.port ?? DEFAULT_PORT;
  const fetchImpl = options.fetchImpl ?? fetch;
  const instanceUrl = (options.instanceUrl ?? DEFAULT_INSTANCE_URL).replace(/\/+$/, "");
  const callbackUrl = options.callbackUrl ?? DEFAULT_CALLBACK_URL;
  let boundPort = requestedPort;

  let registrationPromise: Promise<RegisteredClient> | null = null;

  const registerClient = async (): Promise<RegisteredClient> => {
    const form = new URLSearchParams({
      client_name: CLIENT_NAME,
      redirect_uris: callbackUrl,
      scopes: SCOPES_PARAM,
      website: WEBSITE,
    });
    let response: Response;
    try {
      response = await fetchImpl(`${instanceUrl}/api/v1/apps`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          accept: "application/json",
        },
        body: form.toString(),
      });
    } catch {
      throw new UpstreamError("Mastodon app registration request failed");
    }
    if (!response.ok) {
      throw new UpstreamError(`Mastodon app registration returned HTTP ${response.status}`, response.status);
    }
    let payload: any;
    try {
      payload = await response.json();
    } catch {
      throw new UpstreamError("Mastodon app registration returned invalid JSON");
    }
    if (typeof payload?.client_id !== "string" || typeof payload?.client_secret !== "string") {
      throw new UpstreamError("Mastodon app registration returned an invalid client");
    }
    return { clientId: payload.client_id, clientSecret: payload.client_secret };
  };

  const getRegisteredClient = (): Promise<RegisteredClient> => {
    if (registrationPromise === null) {
      registrationPromise = registerClient().catch((error) => {
        // Allow a later request to retry after a failed registration.
        registrationPromise = null;
        throw error;
      });
    }
    return registrationPromise;
  };

  const sendUnauthorized = (req: IncomingMessage, res: ServerResponse): void => {
    sendJson(
      req,
      res,
      401,
      { error: "unauthorized", message: "A valid Mastodon access token is required" },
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
      sendJson(req, res, 200, { status: "ok", tools: MASTODON_TOOLS.map((tool) => tool.name) });
      return;
    }

    if (pathname === "/.well-known/oauth-protected-resource/mcp" && method === "GET") {
      sendJson(req, res, 200, {
        resource: `http://${host}:${boundPort}/mcp`,
        authorization_servers: [instanceUrl],
        scopes_supported: SCOPES,
      });
      return;
    }

    if (pathname === "/oauth-client" && method === "GET") {
      let client: RegisteredClient;
      try {
        client = await getRegisteredClient();
      } catch {
        // Never echo raw upstream registration text or credentials.
        sendJson(req, res, 502, {
          error: "upstream_error",
          message: "Failed to register the application with Mastodon",
        });
        return;
      }
      sendJson(req, res, 200, {
        instance: instanceUrl,
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        scopes: SCOPES,
        callbackUrl,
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

        // Verify the bearer token against Mastodon before any JSON-RPC handling
        // (see the authorization model comment at the top of this file).
        const context: MastodonRequestContext = { token, fetchImpl, instanceUrl };
        let profileResponse: Response;
        try {
          profileResponse = await fetchImpl(`${instanceUrl}/api/v1/accounts/verify_credentials`, {
            method: "GET",
            headers: { authorization: `Bearer ${token}` },
          });
        } catch {
          sendJson(req, res, 502, { error: "upstream_error", message: "Failed to verify the access token with Mastodon" });
          return;
        }
        if (profileResponse.status === 401) {
          sendUnauthorized(req, res);
          return;
        }
        if (!profileResponse.ok) {
          sendJson(req, res, 502, {
            error: "upstream_error",
            message: "Mastodon API failed while verifying the access token",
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
            sendJson(req, res, 502, { error: "upstream_error", message: "Mastodon API request failed" });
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
  const envPort = Number(process.env.MASTODON_MCP_PORT ?? String(DEFAULT_PORT));
  const instance = await startMastodonMcpServer({
    port: Number.isInteger(envPort) && envPort >= 0 ? envPort : DEFAULT_PORT,
    host: process.env.MASTODON_HOST ?? DEFAULT_HOST,
    instanceUrl: process.env.MASTODON_INSTANCE ?? DEFAULT_INSTANCE_URL,
    callbackUrl: process.env.MASTODON_CALLBACK_URL ?? DEFAULT_CALLBACK_URL,
  });
  console.log(`${SERVER_NAME} listening on ${instance.url}`);

  const shutdown = (): void => {
    instance.close().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
