import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenVault } from "../../../packages/token-vault/src/index.ts";
import { freePort, startSpawnedServer, webSampleServerPath } from "../scripts/fixtures.ts";

const GITHUB_TOKEN = "github-test-access-token";
const GITHUB_LOGIN = "octocat";

interface WebSample {
  baseUrl: string;
  stop: () => Promise<void>;
  stdout: () => string;
  stderr: () => string;
}

interface FakeGithubServer {
  baseUrl: string;
  seenSearchArgs: Record<string, unknown>[];
  stop: () => Promise<void>;
}

interface FixtureRepo {
  name: string;
  full_name: string;
  html_url: string;
  description: string;
  pushed_at: string;
  stargazers_count: number;
}

const REPOS: FixtureRepo[] = Array.from({ length: 12 }, (_, index) => {
  const number = String(index + 1).padStart(2, "0");
  return {
    name: `repo-${number}`,
    full_name: `${GITHUB_LOGIN}/repo-${number}`,
    html_url: `https://github.com/${GITHUB_LOGIN}/repo-${number}`,
    description: `Description for repo ${number}`,
    // Descending recency: repo-01 was pushed last.
    pushed_at: `2026-12-18T10:${number}:00Z`,
    stargazers_count: 100 - index,
  };
});

async function startFakeGithubMcpServer(): Promise<FakeGithubServer> {
  const seenSearchArgs: Record<string, unknown>[] = [];
  let baseUrl = "";
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", tools: ["get_me", "search_repositories"] }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/.well-known/oauth-protected-resource/mcp") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          resource: `${baseUrl}/mcp`,
          authorization_servers: [baseUrl],
          scopes_supported: ["repo", "read:user"],
        }),
      );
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
    const token =
      typeof authorization === "string" && authorization.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length)
        : "";
    if (token !== GITHUB_TOKEN) {
      res.writeHead(401, {
        "content-type": "application/json",
        "www-authenticate": `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp"`,
      });
      res.end(JSON.stringify({ error: "unauthorized" }));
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
          serverInfo: { name: "fake-github-mcp", version: "1.0.0" },
        },
      };
    } else if (method === "tools/list") {
      payload = {
        jsonrpc: "2.0",
        id,
        result: {
          tools: [
            {
              name: "get_me",
              description: "Get the authenticated GitHub user",
              inputSchema: { type: "object", properties: {} },
            },
            {
              name: "search_repositories",
              description: "Search GitHub repositories",
              inputSchema: { type: "object", properties: { query: { type: "string" } } },
            },
          ],
        },
      };
    } else if (method === "tools/call") {
      const params = (message.params ?? {}) as Record<string, unknown>;
      const name = String(params.name ?? "");
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      if (name === "get_me") {
        payload = {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify({ login: GITHUB_LOGIN }) }] },
        };
      } else if (name === "search_repositories") {
        seenSearchArgs.push(args);
        payload = {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify({ total_size: REPOS.length, items: REPOS }) }] },
        };
      } else {
        payload = { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${name}` } };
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
    seenSearchArgs,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function startWebSample(vaultDir: string, env: Record<string, string> = {}): Promise<WebSample> {
  const localPort = await freePort();
  return await startSpawnedServer(webSampleServerPath, {
    WEB_SAMPLE_DISABLE_DOTENV: "1",
    WEB_SAMPLE_VAULT_DIR: vaultDir,
    LOCAL_MCP_PORT: String(localPort),
    LOCAL_MCP_URL: "",
    MASTODON_MCP_URL: "https://mastodon.invalid/mcp",
    HF_MCP_URL: "http://127.0.0.1:9/mcp",
    BLUESKY_MCP_URL: "http://127.0.0.1:9/mcp",
    ...env,
  });
}

async function seedGithubTokens(vaultDir: string): Promise<TokenVault> {
  const vault = new TokenVault({
    keyFilePath: join(vaultDir, "vault.key"),
    vaultFilePath: join(vaultDir, "vault.json"),
  });
  await vault.setTokens("github", {
    access_token: GITHUB_TOKEN,
    token_type: "Bearer",
    expires_in: 3600,
    refresh_token: "github-test-refresh-token",
  });
  return vault;
}

test("default home shows the signed-in user's 10 most recently pushed repositories with sign out", async () => {
  const fake = await startFakeGithubMcpServer();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-github-"));
  const vault = await seedGithubTokens(vaultDir);
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, {
      GITHUB_CLIENT_ID: "test-github-client-id",
      GITHUB_CLIENT_SECRET: "test-github-client-secret",
      GITHUB_MCP_URL: `${fake.baseUrl}/mcp`,
    });
    const response = await fetch(`${sample.baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Your 10 most recent GitHub projects/);
    assert.match(html, /repo-01/);
    // The listing is capped at 10 repositories even when the server returns more.
    const repoItems = [...html.matchAll(/repo-item/g)].length;
    assert.equal(repoItems, 10);
    assert.doesNotMatch(html, /repo-11/);
    assert.doesNotMatch(html, /repo-12/);
    assert.match(html, /Sign out/);
    assert.match(html, /github-signout/);
    // The listing is scoped to the signed-in user, newest pushes first, capped at 10.
    assert.equal(fake.seenSearchArgs.length, 1);
    assert.equal(fake.seenSearchArgs[0]?.query, `user:${GITHUB_LOGIN}`);
    assert.equal(fake.seenSearchArgs[0]?.sort, "updated");
    assert.equal(fake.seenSearchArgs[0]?.order, "desc");
    assert.equal(fake.seenSearchArgs[0]?.per_page, 10);
  } finally {
    await sample?.stop();
    await fake.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("signed-out home shows a GitHub sign-in control instead of repositories", async () => {
  const fake = await startFakeGithubMcpServer();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-github-"));
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, {
      GITHUB_CLIENT_ID: "test-github-client-id",
      GITHUB_CLIENT_SECRET: "test-github-client-secret",
      GITHUB_MCP_URL: `${fake.baseUrl}/mcp`,
    });
    const response = await fetch(`${sample.baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Sign in with GitHub/);
    assert.match(html, /github-signin/);
    assert.doesNotMatch(html, /repo-item/);
    assert.equal(fake.seenSearchArgs.length, 0);
  } finally {
    await sample?.stop();
    await fake.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("signing out clears the GitHub session and the home page returns to the sign-in state", async () => {
  const fake = await startFakeGithubMcpServer();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-github-"));
  const vault = await seedGithubTokens(vaultDir);
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, {
      GITHUB_CLIENT_ID: "test-github-client-id",
      GITHUB_CLIENT_SECRET: "test-github-client-secret",
      GITHUB_MCP_URL: `${fake.baseUrl}/mcp`,
    });
    const disconnect = await fetch(`${sample.baseUrl}/api/disconnect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ connection: "github", clearTokens: true }),
    });
    assert.equal(disconnect.status, 200);
    const stored = await vault.getTokens("github");
    assert.equal(stored, null);
    const response = await fetch(`${sample.baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Sign in with GitHub/);
    assert.doesNotMatch(html, /repo-item/);
  } finally {
    await sample?.stop();
    await fake.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});
