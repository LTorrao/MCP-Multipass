import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createNetServer } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Multipass } from "../src/index.ts";
import { TokenVault } from "../../token-vault/src/index.ts";
import { TOOLS, ToolInputError, callTool } from "../../../examples/custom-mcp-server/src/tools.ts";

const oauthFixturePath = fileURLToPath(new URL("../../../tests/fixtures/oauth-test-server/src/server.ts", import.meta.url));
const customServerPath = fileURLToPath(new URL("../../../examples/custom-mcp-server/src/server.ts", import.meta.url));

async function freePort(): Promise<number> {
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

async function startSpawnedServer(scriptPath: string): Promise<{ baseUrl: string; stop: () => Promise<void> }> {
  const port = await freePort();
  const child = spawn(process.execPath, [scriptPath], {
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

interface AuthMcpServer {
  baseUrl: string;
  seenTokens: string[];
  stop: () => Promise<void>;
}

async function startAuthGatedMcpServer(fixtureBaseUrl: string): Promise<AuthMcpServer> {
  const seenTokens: string[] = [];
  let baseUrl = "";
  const server = createHttpServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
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
    if (url.pathname !== "/mcp" || req.method !== "POST") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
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

test("SDK connect generic no-auth server, list and call tools", async () => {
  const custom = await startSpawnedServer(customServerPath);
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-sdk-noauth-"));
  try {
    const vault = new TokenVault({
      keyFilePath: join(dir, "vault.key"),
      vaultFilePath: join(dir, "vault.json"),
    });
    const multipass = new Multipass({ appName: "SDK NoAuth Test", vault, env: {} });
    const id = await multipass.connect({ url: `${custom.baseUrl}/mcp` });
    assert.equal(id, `${custom.baseUrl}/mcp`);
    const tools = await multipass.tools.list(id);
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      ["echo", "list_files", "posts_get", "posts_list", "tasks_create", "tasks_delete", "tasks_list", "tasks_update", "time"],
    );
    const result = await multipass.tools.call(id, "echo", { message: "hello from sdk" });
    assert.equal(result.content?.[0]?.text, "hello from sdk");
    await assert.rejects(() => multipass.tools.list("unknown-connection"), /not connected/i);
  } finally {
    await custom.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("SDK runs discovery, PKCE authorization, token vault storage, and authorized MCP tools", async () => {
  const fixture = await startSpawnedServer(oauthFixturePath);
  const authServer = await startAuthGatedMcpServer(fixture.baseUrl);
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-sdk-oauth-"));
  try {
    const vault = new TokenVault({
      keyFilePath: join(dir, "vault.key"),
      vaultFilePath: join(dir, "vault.json"),
    });
    const authorizationUrls: string[] = [];
    const multipass = new Multipass({
      appName: "SDK OAuth Test",
      vault,
      env: {},
      authorize: async (authorizationUrl) => {
        authorizationUrls.push(authorizationUrl);
        const response = await fetch(authorizationUrl, { redirect: "manual" });
        assert.equal(response.status, 302);
        const location = response.headers.get("location");
        assert(location);
        const callback = await fetch(location);
        assert.equal(callback.status, 200);
      },
    });
    const connectionId = await multipass.connect({
      url: `${authServer.baseUrl}/mcp`,
      scopes: ["mcp:tools"],
      client: { clientId: "mcp-multipass-test-client" },
      authorizationParams: { access_type: "offline", prompt: "consent" },
    });
    assert.equal(connectionId, `${authServer.baseUrl}/mcp`);
    assert.equal(authorizationUrls.length, 1);
    const authorizationUrl = new URL(authorizationUrls[0] ?? "");
    assert.equal(authorizationUrl.searchParams.get("code_challenge_method"), "S256");
    assert.equal(authorizationUrl.searchParams.get("resource"), `${authServer.baseUrl}/mcp`);
    assert.equal(authorizationUrl.searchParams.get("scope"), "mcp:tools");
    assert.equal(authorizationUrl.searchParams.get("access_type"), "offline");
    assert.equal(authorizationUrl.searchParams.get("prompt"), "consent");

    const tools = await multipass.tools.list(connectionId);
    assert.ok(tools.some((tool) => tool.name === "echo"));
    const result = await multipass.tools.call(connectionId, "echo", { message: "authorized hello" });
    assert.equal(result.content?.[0]?.text, "authorized hello");

    const stored = await vault.getTokens(connectionId);
    assert.ok(stored?.access_token);
    assert.ok(stored?.refresh_token);
    assert.ok(authServer.seenTokens.includes(stored.access_token));
    const rawVault = await readFile(join(dir, "vault.json"), "utf8");
    assert.equal(rawVault.includes(stored.access_token), false);
  } finally {
    await authServer.stop();
    await fixture.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("SDK per-connection callbackUrl uses the fixed loopback port", async () => {
  const fixture = await startSpawnedServer(oauthFixturePath);
  const authServer = await startAuthGatedMcpServer(fixture.baseUrl);
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-sdk-callback-"));
  try {
    const vault = new TokenVault({
      keyFilePath: join(dir, "vault.key"),
      vaultFilePath: join(dir, "vault.json"),
    });
    const fixedPort = await freePort();
    const expectedRedirect = `http://127.0.0.1:${fixedPort}/callback`;
    const authorizationUrls: string[] = [];
    const multipass = new Multipass({
      appName: "SDK Callback Test",
      vault,
      env: {},
      authorize: async (authorizationUrl) => {
        authorizationUrls.push(authorizationUrl);
        const response = await fetch(authorizationUrl, { redirect: "manual" });
        assert.equal(response.status, 302);
        const location = response.headers.get("location");
        assert(location);
        const callback = await fetch(location);
        assert.equal(callback.status, 200);
      },
    });
    const connectionId = await multipass.connect(
      {
        url: `${authServer.baseUrl}/mcp`,
        scopes: ["mcp:tools"],
        client: { clientId: "mcp-multipass-test-client" },
      },
      { callbackUrl: expectedRedirect },
    );
    assert.equal(authorizationUrls.length, 1);
    const authorizationUrl = new URL(authorizationUrls[0] ?? "");
    assert.equal(authorizationUrl.searchParams.get("redirect_uri"), expectedRedirect);
    const tools = await multipass.tools.list(connectionId);
    assert.ok(tools.some((tool) => tool.name === "echo"));
  } finally {
    await authServer.stop();
    await fixture.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
