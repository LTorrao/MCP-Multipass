import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { AuthRequiredError, JsonRpcError, McpClient } from "../src/index.ts";

const serverPath = fileURLToPath(new URL("../../../examples/custom-mcp-server/src/server.ts", import.meta.url));

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer();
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

async function waitForHealth(baseUrl: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // retry
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Server did not become healthy");
}

async function startFixture(): Promise<{ baseUrl: string; stop: () => Promise<void> }> {
  const port = await freePort();
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  await waitForHealth(baseUrl);
  return {
    baseUrl,
    stop: async () => {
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
    },
  };
}

test("mcp-client performs initialize, tools/list, and tools/call over Streamable HTTP", async () => {
  const fixture = await startFixture();
  try {
    const client = new McpClient(`${fixture.baseUrl}/mcp`, {
      clientInfo: { name: "mcp-client-test", version: "1.0.0" },
    });
    const init = await client.initialize();
    assert.equal(typeof init.protocolVersion, "string");
    assert.equal(init.serverInfo?.name, "custom-mcp-server");

    const tools = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      ["echo", "list_files", "posts_get", "posts_list", "tasks_create", "tasks_delete", "tasks_list", "tasks_update", "time"],
    );
    const call = await client.callTool("echo", { message: "framed hello" });
    assert.equal(call.isError, undefined);
    assert.equal(call.content?.[0]?.text, "framed hello");

    await assert.rejects(() => client.callTool("missing_tool", {}), (error: unknown) => {
      return error instanceof JsonRpcError && error.code === -32602;
    });
  } finally {
    await fixture.stop();
  }
});

test("mcp-client surfaces 401 with WWW-Authenticate as AuthRequiredError", async () => {
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ error: "unauthorized" }), {
      status: 401,
      headers: {
        "content-type": "application/json",
        "www-authenticate":
          'Bearer resource_metadata="https://service.example.com/.well-known/oauth-protected-resource/mcp"',
      },
    })) as typeof fetch;

  const client = new McpClient("https://service.example.com/mcp", { fetchImpl });
  await assert.rejects(
    () => client.initialize(),
    (error: unknown) => {
      return (
        error instanceof AuthRequiredError &&
        error.status === 401 &&
        error.resourceMetadataUrl === "https://service.example.com/.well-known/oauth-protected-resource/mcp"
      );
    },
  );
});

test("mcp-client sends bearer token and parses SSE JSON-RPC responses", async () => {
  let capturedAuthorization = "";
  const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    capturedAuthorization = headers.get("authorization") ?? "";
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (body.method === "notifications/initialized") {
      return new Response(null, { status: 202 });
    }
    const payload = {
      jsonrpc: "2.0",
      id: body.id,
      result:
        body.method === "initialize"
          ? { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "mock", version: "1" } }
          : { tools: [{ name: "echo", inputSchema: { type: "object" } }] },
    };
    return new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }) as typeof fetch;

  const client = new McpClient("https://service.example.com/mcp", {
    fetchImpl,
    accessToken: "access-token-1",
  });
  await client.initialize();
  const tools = await client.listTools();
  assert.equal(capturedAuthorization, "Bearer access-token-1");
  assert.equal(tools[0]?.name, "echo");
});
