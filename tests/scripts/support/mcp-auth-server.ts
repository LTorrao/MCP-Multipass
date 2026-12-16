import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { TOOLS, ToolInputError, callTool } from "../../../examples/custom-mcp-server/src/tools.ts";

export interface AuthMcpServerOptions {
  authorizationServerUrl: string;
  resourcePath?: string;
  scopes?: string[];
}

export interface AuthMcpServer {
  baseUrl: string;
  resourceUrl: string;
  protectedResourceMetadataUrl: string;
  seenTokens: string[];
  stop: () => Promise<void>;
}

function sendJson(
  res: ServerResponse,
  status: number,
  payload: unknown,
  extra?: Record<string, string>,
): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    ...extra,
  });
  res.end(body);
}

export async function startAuthGatedMcpServer(options: AuthMcpServerOptions): Promise<AuthMcpServer> {
  const resourcePath = options.resourcePath ?? "/mcp";
  const protectedResourceMetadataPath = `/.well-known/oauth-protected-resource${resourcePath}`;
  const scopes = options.scopes ?? ["mcp:tools"];
  const seenTokens: string[] = [];
  let baseUrl = "";
  let resourceUrl = "";

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, { status: "ok" });
      return;
    }
    if (req.method === "GET" && url.pathname === protectedResourceMetadataPath) {
      sendJson(res, 200, {
        resource: resourceUrl,
        authorization_servers: [options.authorizationServerUrl],
        scopes_supported: scopes,
      });
      return;
    }
    if (url.pathname !== resourcePath) {
      sendJson(res, 404, { error: "not_found" });
      return;
    }
    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== "POST") {
      sendJson(res, 405, { error: "method_not_allowed" }, { allow: "POST, DELETE" });
      return;
    }
    const authorization = req.headers.authorization;
    if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
      sendJson(
        res,
        401,
        { error: "unauthorized" },
        {
          "www-authenticate": `Bearer resource_metadata="${baseUrl}${protectedResourceMetadataPath}"`,
        },
      );
      return;
    }
    seenTokens.push(authorization.slice("Bearer ".length));

    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    } catch {
      sendJson(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(message, "id")) {
      res.writeHead(202);
      res.end();
      return;
    }
    const id = message.id;
    const method = message.method;
    let payload: Record<string, unknown>;
    if (method === "initialize") {
      payload = {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "auth-mcp-test", version: "1.0.0" },
        },
      };
    } else if (method === "tools/list") {
      payload = { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    } else if (method === "tools/call") {
      const params = (message.params ?? {}) as Record<string, unknown>;
      try {
        const result = await callTool(String(params.name ?? ""), (params.arguments ?? {}) as Record<string, unknown>);
        payload = { jsonrpc: "2.0", id, result };
      } catch (error) {
        if (error instanceof ToolInputError) {
          payload = { jsonrpc: "2.0", id, error: { code: -32602, message: error.message } };
        } else {
          throw error;
        }
      }
    } else {
      payload = { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${String(method)}` } };
    }
    sendJson(res, 200, payload);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("No address");
  baseUrl = `http://127.0.0.1:${address.port}`;
  resourceUrl = `${baseUrl}${resourcePath}`;
  return {
    baseUrl,
    resourceUrl,
    protectedResourceMetadataUrl: `${baseUrl}${protectedResourceMetadataPath}`,
    seenTokens,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
