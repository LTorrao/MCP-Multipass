import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { TOOLS, ToolInputError, callTool } from "./tools.ts";

const PORT = Number(process.env.MCP_PORT ?? process.env.PORT ?? "8786");
const HOST = process.env.MCP_HOST ?? "127.0.0.1";
const SERVER_NAME = "custom-mcp-server";
const SERVER_VERSION = "1.0.0";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY_BYTES = 1024 * 1024;

function corsHeaders(req: IncomingMessage): Record<string, string> {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "*";
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
    "access-control-allow-headers": "content-type, accept, authorization, mcp-session-id, mcp-protocol-version",
    "access-control-expose-headers": "mcp-session-id",
    vary: "Origin",
  };
}

function sendJson(req: IncomingMessage, res: ServerResponse, status: number, payload: unknown, extra?: Record<string, string>): void {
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

async function handleRpcMessage(message: unknown): Promise<{ status: number; body?: Record<string, unknown> }> {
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
    return { status: 200, body: rpcResult(id, { tools: TOOLS }) };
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
    try {
      const result = await callTool(call.name, args);
      return { status: 200, body: rpcResult(id, result) };
    } catch (error) {
      if (error instanceof ToolInputError) {
        return { status: 200, body: rpcError(id, -32602, error.message) };
      }
      throw error;
    }
  }

  return { status: 200, body: rpcError(id, -32601, `Method not found: ${method}`) };
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? `${HOST}:${PORT}`}`);
  const pathname = url.pathname;

  if (method === "OPTIONS") {
    sendEmpty(req, res, 204, { "access-control-max-age": "600" });
    return;
  }

  if (pathname === "/health" && method === "GET") {
    sendJson(req, res, 200, {
      status: "ok",
      service: SERVER_NAME,
      version: SERVER_VERSION,
      tools: TOOLS.map((tool) => tool.name),
    });
    return;
  }

  if (pathname === "/mcp") {
    if (method === "GET") {
      // This fixture is stateless and does not offer a server-initiated SSE stream.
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

      const outcome = await handleRpcMessage(parsed);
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

server.listen(PORT, HOST, () => {
  console.log(`${SERVER_NAME} listening on http://${HOST}:${PORT}`);
});

function shutdown(): void {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
