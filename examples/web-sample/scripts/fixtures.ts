import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createNetServer } from "node:net";
import { fileURLToPath } from "node:url";
import { TOOLS, ToolInputError, callTool } from "../../custom-mcp-server/src/tools.ts";

export const webSampleServerPath = fileURLToPath(new URL("../src/server.ts", import.meta.url));
export const customServerPath = fileURLToPath(
  new URL("../../custom-mcp-server/src/server.ts", import.meta.url),
);
export const oauthFixturePath = fileURLToPath(
  new URL("../../../tests/fixtures/oauth-test-server/src/server.ts", import.meta.url),
);

export async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address === "object" && address !== null) {
        const port = address.port;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error("Could not resolve free port")));
      }
    });
  });
}

export async function waitForHealth(baseUrl: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server at ${baseUrl} did not become healthy: ${String(lastError)}`);
}

export interface SpawnedServer {
  baseUrl: string;
  stop: () => Promise<void>;
  stderr: () => string;
  stdout: () => string;
}

export async function startSpawnedServer(
  scriptPath: string,
  env: Record<string, string> = {},
): Promise<SpawnedServer> {
  const port = env.PORT !== undefined ? Number(env.PORT) : await freePort();
  const child = spawn(process.execPath, [scriptPath], {
    env: { ...process.env, PORT: String(port), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderrText = "";
  let stdoutText = "";
  child.stderr.on("data", (chunk) => {
    stderrText += String(chunk);
  });
  child.stdout.on("data", (chunk) => {
    stdoutText += String(chunk);
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl);
  } catch (error) {
    await stopChild(child);
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${stderrText}`);
  }
  return {
    baseUrl,
    stderr: () => stderrText,
    stdout: () => stdoutText,
    stop: async () => {
      await stopChild(child);
    },
  };
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 2000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

export interface AuthMcpServer {
  baseUrl: string;
  seenTokens: string[];
  stop: () => Promise<void>;
}

export interface StandInTool {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  handler: (args: Record<string, unknown>) => unknown;
}

export interface ToolMcpServer {
  baseUrl: string;
  calls: Array<{ name: string; arguments: Record<string, unknown> }>;
  stop: () => Promise<void>;
}

/** Minimal no-auth MCP server with caller-supplied tools, used for Notion/GitHub stand-ins. */
export async function startToolMcpServer(tools: StandInTool[]): Promise<ToolMcpServer> {
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  let baseUrl = "";
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (url.pathname !== "/mcp") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json", allow: "POST, DELETE" });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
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
          serverInfo: { name: "standin-mcp-test", version: "1.0.0" },
        },
      };
    } else if (method === "tools/list") {
      payload = {
        jsonrpc: "2.0",
        id,
        result: {
          tools: tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
          })),
        },
      };
    } else if (method === "tools/call") {
      const params = (message.params ?? {}) as Record<string, unknown>;
      const name = String(params.name ?? "");
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      const tool = tools.find((candidate) => candidate.name === name);
      if (!tool) {
        payload = { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${name}` } };
      } else {
        calls.push({ name, arguments: args });
        const output = tool.handler(args);
        const text = typeof output === "string" ? output : JSON.stringify(output);
        payload = { jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } };
      }
    } else {
      payload = { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${String(method)}` } };
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("No address");
  baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    calls,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export async function startAuthGatedMcpServer(fixtureBaseUrl: string): Promise<AuthMcpServer> {
  const seenTokens: string[] = [];
  let baseUrl = "";
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/.well-known/oauth-protected-resource/mcp") {
      const body = JSON.stringify({
        resource: `${baseUrl}/mcp`,
        authorization_servers: [fixtureBaseUrl],
        scopes_supported: ["mcp:tools"],
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(body);
      return;
    }
    if (url.pathname !== "/mcp") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json", allow: "POST, DELETE" });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }
    const authorization = req.headers.authorization;
    if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
      res.writeHead(401, {
        "content-type": "application/json",
        "www-authenticate": `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp"`,
      });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    seenTokens.push(authorization.slice("Bearer ".length));

    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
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
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("No address");
  baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    seenTokens,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
