import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenVault } from "../../../packages/token-vault/src/index.ts";
import { freePort, startSpawnedServer, webSampleServerPath } from "../scripts/fixtures.ts";

const PUBLIC_CLIENT_ID = "Ov23li5CgFAjcmhmVZXf";
const DEVICE_CODE = "device-code-test-1";
const USER_CODE = "WXYZ-1234";
const VERIFICATION_URI = "https://github.com/login/device";
const ACCESS_TOKEN = "github-device-access-token";
const GITHUB_LOGIN = "octocat";

interface WebSample {
  baseUrl: string;
  stop: () => Promise<void>;
  stdout: () => string;
  stderr: () => string;
}

type TokenScriptEntry =
  | { error: "authorization_pending" | "slow_down" | "expired_token" | "access_denied" }
  | { access_token: string; token_type?: string; scope?: string; refresh_token?: string; expires_in?: number };

interface FakeGithubOAuthServer {
  baseUrl: string;
  deviceCodeRequests: URLSearchParams[];
  tokenRequests: URLSearchParams[];
  acceptHeaders: string[];
  stop: () => Promise<void>;
}

async function startFakeGithubOAuthServer(script: TokenScriptEntry[]): Promise<FakeGithubOAuthServer> {
  const deviceCodeRequests: URLSearchParams[] = [];
  const tokenRequests: URLSearchParams[] = [];
  const acceptHeaders: string[] = [];
  const queue = [...script];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const form = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
    acceptHeaders.push(String(req.headers.accept ?? ""));
    if (req.method === "POST" && req.url === "/login/device/code") {
      deviceCodeRequests.push(form);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          device_code: DEVICE_CODE,
          user_code: USER_CODE,
          verification_uri: VERIFICATION_URI,
          expires_in: 900,
          interval: 5,
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url === "/login/oauth/access_token") {
      tokenRequests.push(form);
      const next = queue.length > 0 ? queue.shift()! : { error: "authorization_pending" as const };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(next));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("No address");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    deviceCodeRequests,
    tokenRequests,
    acceptHeaders,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function startFakeGithubMcpServer(token: string): Promise<{ baseUrl: string; stop: () => Promise<void> }> {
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
      res.writeHead(405, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }
    const authorization = req.headers.authorization;
    if (authorization !== `Bearer ${token}`) {
      res.writeHead(401, { "content-type": "application/json" });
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
            { name: "get_me", description: "Get me", inputSchema: { type: "object", properties: {} } },
            { name: "search_repositories", description: "Search", inputSchema: { type: "object", properties: {} } },
          ],
        },
      };
    } else if (method === "tools/call") {
      const params = (message.params ?? {}) as Record<string, unknown>;
      const name = String(params.name ?? "");
      if (name === "get_me") {
        payload = {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify({ login: GITHUB_LOGIN }) }] },
        };
      } else {
        payload = {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  items: [
                    {
                      full_name: `${GITHUB_LOGIN}/device-flow-repo`,
                      html_url: `https://github.com/${GITHUB_LOGIN}/device-flow-repo`,
                      description: "Repo loaded after device sign-in",
                      pushed_at: "2026-12-18T10:00:00Z",
                      stargazers_count: 7,
                    },
                  ],
                }),
              },
            ],
          },
        };
      }
    } else {
      payload = { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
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
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function startWebSample(vaultDir: string, env: Record<string, string>): Promise<WebSample> {
  const localPort = await freePort();
  return await startSpawnedServer(webSampleServerPath, {
    WEB_SAMPLE_DISABLE_DOTENV: "1",
    WEB_SAMPLE_VAULT_DIR: vaultDir,
    LOCAL_MCP_PORT: String(localPort),
    LOCAL_MCP_URL: "",
    MASTODON_MCP_URL: "https://mastodon.invalid/mcp",
    HF_MCP_URL: "http://127.0.0.1:9/mcp",
    BLUESKY_MCP_URL: "http://127.0.0.1:9/mcp",
    GITHUB_CLIENT_ID: "",
    GITHUB_CLIENT_SECRET: "",
    ...env,
  });
}

function vaultFor(vaultDir: string): TokenVault {
  return new TokenVault({
    keyFilePath: join(vaultDir, "vault.key"),
    vaultFilePath: join(vaultDir, "vault.json"),
  });
}

test("device sign-in start renders the user code, verification link and refresh interval", async () => {
  const oauth = await startFakeGithubOAuthServer([{ error: "authorization_pending" }]);
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-github-device-"));
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, {
      GITHUB_DEVICE_CODE_URL: `${oauth.baseUrl}/login/device/code`,
      GITHUB_DEVICE_TOKEN_URL: `${oauth.baseUrl}/login/oauth/access_token`,
      GITHUB_MCP_URL: "http://127.0.0.1:9/mcp",
    });
    const response = await fetch(`${sample.baseUrl}/github/signin`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(response.url, /\/github\/signin\/[A-Za-z0-9_-]+$/);
    assert.match(html, new RegExp(USER_CODE));
    assert.match(html, /href="https:\/\/github\.com\/login\/device"/);
    assert.match(html, /<meta http-equiv="refresh" content="5"/);
    // The device code request uses the public client id and the .NET/Unreal scopes.
    assert.equal(oauth.deviceCodeRequests.length, 1);
    assert.equal(oauth.deviceCodeRequests[0]?.get("client_id"), PUBLIC_CLIENT_ID);
    assert.equal(oauth.deviceCodeRequests[0]?.get("scope"), "repo read:user offline_access");
    assert.match(oauth.acceptHeaders[0] ?? "", /application\/json/);
    // The first page load polls the token endpoint with the RFC 8628 grant type.
    assert.equal(oauth.tokenRequests.length, 1);
    assert.equal(oauth.tokenRequests[0]?.get("grant_type"), "urn:ietf:params:oauth:grant-type:device_code");
    assert.equal(oauth.tokenRequests[0]?.get("device_code"), DEVICE_CODE);
    assert.equal(oauth.tokenRequests[0]?.get("client_id"), PUBLIC_CLIENT_ID);
  } finally {
    await sample?.stop();
    await oauth.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("device sign-in keeps waiting on pending and increases the interval by 5s on slow_down", async () => {
  const oauth = await startFakeGithubOAuthServer([
    { error: "authorization_pending" },
    { error: "slow_down" },
    { error: "authorization_pending" },
  ]);
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-github-device-"));
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, {
      GITHUB_DEVICE_CODE_URL: `${oauth.baseUrl}/login/device/code`,
      GITHUB_DEVICE_TOKEN_URL: `${oauth.baseUrl}/login/oauth/access_token`,
      GITHUB_MCP_URL: "http://127.0.0.1:9/mcp",
    });
    const start = await fetch(`${sample.baseUrl}/github/signin`);
    assert.equal(start.status, 200);
    const flowUrl = start.url;
    const pendingHtml = await start.text();
    assert.match(pendingHtml, new RegExp(USER_CODE));
    assert.match(pendingHtml, /<meta http-equiv="refresh" content="5"/);

    const slowed = await fetch(flowUrl);
    assert.equal(slowed.status, 200);
    const slowedHtml = await slowed.text();
    assert.match(slowedHtml, new RegExp(USER_CODE));
    assert.match(slowedHtml, /<meta http-equiv="refresh" content="10"/);

    const stillWaiting = await fetch(flowUrl);
    assert.equal(stillWaiting.status, 200);
    const stillHtml = await stillWaiting.text();
    assert.match(stillHtml, /<meta http-equiv="refresh" content="10"/);
    assert.equal(oauth.tokenRequests.length, 3);
  } finally {
    await sample?.stop();
    await oauth.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("device sign-in success stores tokens in the vault, redirects home, and sign out clears them", async () => {
  const oauth = await startFakeGithubOAuthServer([
    { error: "authorization_pending" },
    { access_token: ACCESS_TOKEN, token_type: "bearer", scope: "repo,read:user" },
  ]);
  const mcp = await startFakeGithubMcpServer(ACCESS_TOKEN);
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-github-device-"));
  const vault = vaultFor(vaultDir);
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, {
      GITHUB_DEVICE_CODE_URL: `${oauth.baseUrl}/login/device/code`,
      GITHUB_DEVICE_TOKEN_URL: `${oauth.baseUrl}/login/oauth/access_token`,
      GITHUB_MCP_URL: `${mcp.baseUrl}/mcp`,
    });
    const start = await fetch(`${sample.baseUrl}/github/signin`);
    assert.equal(start.status, 200);
    const flowUrl = start.url;
    await start.text();

    const completed = await fetch(flowUrl, { redirect: "manual" });
    assert.equal(completed.status, 303);
    assert.equal(completed.headers.get("location"), "/");
    const stored = await vault.getTokens("github");
    assert.equal(stored?.access_token, ACCESS_TOKEN);

    const home = await fetch(`${sample.baseUrl}/`);
    assert.equal(home.status, 200);
    const homeHtml = await home.text();
    assert.match(homeHtml, /Sign out/);
    assert.match(homeHtml, /device-flow-repo/);

    const disconnect = await fetch(`${sample.baseUrl}/api/disconnect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ connection: "github", clearTokens: true }),
    });
    assert.equal(disconnect.status, 200);
    assert.equal(await vault.getTokens("github"), null);
    const signedOutHtml = await (await fetch(`${sample.baseUrl}/`)).text();
    assert.match(signedOutHtml, /Sign in with GitHub/);
  } finally {
    await sample?.stop();
    await oauth.stop();
    await mcp.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("device sign-in shows an expired page with a retry link on expired_token", async () => {
  const oauth = await startFakeGithubOAuthServer([{ error: "expired_token" }]);
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-github-device-"));
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, {
      GITHUB_DEVICE_CODE_URL: `${oauth.baseUrl}/login/device/code`,
      GITHUB_DEVICE_TOKEN_URL: `${oauth.baseUrl}/login/oauth/access_token`,
      GITHUB_MCP_URL: "http://127.0.0.1:9/mcp",
    });
    const response = await fetch(`${sample.baseUrl}/github/signin`);
    const html = await response.text();
    assert.match(html, /expired/i);
    assert.match(html, /href="\/github\/signin"/);
    assert.equal(await vaultFor(vaultDir).getTokens("github"), null);
  } finally {
    await sample?.stop();
    await oauth.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("device sign-in shows a denied page with a retry link on access_denied", async () => {
  const oauth = await startFakeGithubOAuthServer([{ error: "access_denied" }]);
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-github-device-"));
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, {
      GITHUB_DEVICE_CODE_URL: `${oauth.baseUrl}/login/device/code`,
      GITHUB_DEVICE_TOKEN_URL: `${oauth.baseUrl}/login/oauth/access_token`,
      GITHUB_MCP_URL: "http://127.0.0.1:9/mcp",
    });
    const response = await fetch(`${sample.baseUrl}/github/signin`);
    const html = await response.text();
    assert.match(html, /denied/i);
    assert.match(html, /href="\/github\/signin"/);
    assert.equal(await vaultFor(vaultDir).getTokens("github"), null);
  } finally {
    await sample?.stop();
    await oauth.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("home GitHub box is always configured and shows Sign in with GitHub with no env vars set", async () => {
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-github-device-"));
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, { GITHUB_MCP_URL: "http://127.0.0.1:9/mcp" });
    const response = await fetch(`${sample.baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Sign in with GitHub/);
    assert.match(html, /github-signin/);
    assert.doesNotMatch(html, /GitHub sign-in is not configured/);
    assert.doesNotMatch(html, /GITHUB_CLIENT_SECRET/);
  } finally {
    await sample?.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("GITHUB_CLIENT_ID overrides the public client id after trimming", async () => {
  const oauth = await startFakeGithubOAuthServer([{ error: "authorization_pending" }]);
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-github-device-"));
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, {
      GITHUB_CLIENT_ID: "  custom-client-id  ",
      GITHUB_DEVICE_CODE_URL: `${oauth.baseUrl}/login/device/code`,
      GITHUB_DEVICE_TOKEN_URL: `${oauth.baseUrl}/login/oauth/access_token`,
      GITHUB_MCP_URL: "http://127.0.0.1:9/mcp",
    });
    const response = await fetch(`${sample.baseUrl}/github/signin`);
    await response.text();
    assert.equal(oauth.deviceCodeRequests[0]?.get("client_id"), "custom-client-id");
  } finally {
    await sample?.stop();
    await oauth.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});
