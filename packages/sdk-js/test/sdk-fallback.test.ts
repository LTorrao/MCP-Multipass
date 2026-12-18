import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Multipass } from "../src/index.ts";
import { TokenVault } from "../../token-vault/src/index.ts";

const ACCESS_TOKEN = "metadataless-access-token";

interface FakeMetadatalessServer {
  baseUrl: string;
  stop: () => Promise<void>;
}

/**
 * Fake of a metadata-less MCP authorization server in the style of
 * https://mcp.stackoverflow.com/: MCP at the origin root behind a bare
 * `WWW-Authenticate: Bearer`, no RFC 9728 well-known metadata, and the full
 * OAuth authorization server at conventional origin paths (/register,
 * /authorize, /token).
 */
async function startFakeMetadatalessServer(): Promise<FakeMetadatalessServer> {
  let baseUrl = "";
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
    const readBody = async (): Promise<string> => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks).toString("utf8");
    };
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/register") {
      await readBody();
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ client_id: "metadataless-dcr-client", grant_types: ["authorization_code"] }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/authorize") {
      const redirectUri = url.searchParams.get("redirect_uri") ?? "";
      const state = url.searchParams.get("state") ?? "";
      res.writeHead(302, { location: `${redirectUri}?code=fallback-test-code&state=${encodeURIComponent(state)}` });
      res.end();
      return;
    }
    if (req.method === "POST" && url.pathname === "/token") {
      await readBody();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ access_token: ACCESS_TOKEN, token_type: "Bearer", expires_in: 3600 }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/") {
      const message = JSON.parse(await readBody()) as Record<string, unknown>;
      const authorization = req.headers.authorization;
      const token =
        typeof authorization === "string" && authorization.startsWith("Bearer ")
          ? authorization.slice("Bearer ".length)
          : "";
      if (token !== ACCESS_TOKEN) {
        res.writeHead(401, { "content-type": "application/json", "www-authenticate": "Bearer" });
        res.end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      if (!Object.prototype.hasOwnProperty.call(message, "id")) {
        res.writeHead(202);
        res.end();
        return;
      }
      const payload =
        message.method === "initialize"
          ? {
              jsonrpc: "2.0",
              id: message.id,
              result: {
                protocolVersion: "2025-03-26",
                capabilities: { tools: {} },
                serverInfo: { name: "fake-metadataless-mcp", version: "1.0.0" },
              },
            }
          : message.method === "tools/list"
            ? {
                jsonrpc: "2.0",
                id: message.id,
                result: { tools: [{ name: "echo", inputSchema: { type: "object", properties: {} } }] },
              }
            : {
                jsonrpc: "2.0",
                id: message.id,
                result: { content: [{ type: "text", text: "fallback ok" }] },
              };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
      return;
    }
    // Deliberately no /.well-known/* endpoints: everything else is a 404.
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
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
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

test("connect falls back to origin OAuth endpoints when the server publishes no metadata", async () => {
  const fake = await startFakeMetadatalessServer();
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-sdk-fallback-"));
  try {
    const vault = new TokenVault({
      keyFilePath: join(dir, "vault.key"),
      vaultFilePath: join(dir, "vault.json"),
    });
    const multipass = new Multipass({
      appName: "SDK Metadataless Fallback Test",
      vault,
      env: {},
      authorize: async (authorizationUrl) => {
        const response = await fetch(authorizationUrl, { redirect: "manual" });
        assert.equal(response.status, 302);
        const location = response.headers.get("location");
        assert(location);
        const callback = await fetch(location);
        assert.equal(callback.status, 200);
      },
    });
    const connectionId = await multipass.connect({ url: `${fake.baseUrl}/` });
    assert.equal(connectionId, `${fake.baseUrl}/`);
    const tools = await multipass.tools.list(connectionId);
    assert.ok(tools.some((tool) => tool.name === "echo"));
    const stored = await vault.getTokens(connectionId);
    assert.equal(stored?.access_token, ACCESS_TOKEN);
  } finally {
    await fake.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
