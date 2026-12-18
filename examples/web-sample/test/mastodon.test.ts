import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { connect } from "node:net";
import { TokenVault } from "../../../packages/token-vault/src/index.ts";
import { freePort, startSpawnedServer, webSampleServerPath } from "../scripts/fixtures.ts";

const mastodonServerPath = fileURLToPath(
  new URL("../../custom-mcp-server/src/mastodon-server.ts", import.meta.url),
);

const MASTODON_TOKEN = "mastodon-test-access-token";
const FAKE_CLIENT_ID = "fake-mastodon-client-id";
const FAKE_CLIENT_SECRET = "fake-mastodon-client-secret-value";
const MASTODON_SCOPES = ["read:statuses", "read:accounts"];
const POST_COUNT = 30;
const POSTS = Array.from({ length: POST_COUNT }, (_, index) => {
  const number = index + 1;
  return {
    id: `post-${number}`,
    author: "@judge@example.social",
    createdAt: `2026-02-${String((number % 28) + 1).padStart(2, "0")}T10:00:00.000Z`,
    url: `https://mastodon.example/@judge/${1000 + number}`,
    text: `Full text of Mastodon post ${number} for the connected judge account.`,
    snippet: `Snippet ${number}`,
  };
});
const TAGS = [
  { name: "introductions", url: "https://mastodon.example/tags/introductions", uses: 42, accounts: 7 },
  { name: "mastodon", url: "https://mastodon.example/tags/mastodon", uses: 15, accounts: 4 },
];

interface WebSample {
  baseUrl: string;
  stop: () => Promise<void>;
  stdout: () => string;
  stderr: () => string;
}

interface FakeMastodonServer {
  baseUrl: string;
  seenTokens: string[];
  listCalls: Array<Record<string, unknown>>;
  trendCalls: Array<Record<string, unknown>>;
  stop: () => Promise<void>;
}

interface FakeMastodonServerOptions {
  acceptedToken?: string;
  failTools?: boolean;
  toolError?: string;
  failOAuthClient?: boolean;
  oauthClientError?: string;
}

/**
 * In-process stand-in for examples/custom-mcp-server/src/mastodon-server.ts:
 * /health, /oauth-client, protected-resource + authorization-server metadata,
 * a bearer-gated /mcp endpoint, and the two Mastodon tools with canned posts.
 */
async function startFakeMastodonMcpServer(
  options: FakeMastodonServerOptions = {},
): Promise<FakeMastodonServer> {
  const acceptedToken = options.acceptedToken ?? MASTODON_TOKEN;
  const seenTokens: string[] = [];
  const listCalls: Array<Record<string, unknown>> = [];
  const trendCalls: Array<Record<string, unknown>> = [];
  let baseUrl = "";
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ status: "ok", tools: ["mastodon_list_posts", "mastodon_get_post", "mastodon_trending_tags"] }),
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/oauth-client") {
      if (options.failOAuthClient) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: "upstream_error",
            message: options.oauthClientError ?? "Failed to register the application",
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          instance: baseUrl,
          clientId: FAKE_CLIENT_ID,
          clientSecret: FAKE_CLIENT_SECRET,
          scopes: MASTODON_SCOPES,
          callbackUrl: "http://127.0.0.1:8765/callback",
        }),
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/.well-known/oauth-protected-resource/mcp") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          resource: `${baseUrl}/mcp`,
          authorization_servers: [baseUrl],
          scopes_supported: MASTODON_SCOPES,
        }),
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/.well-known/oauth-authorization-server") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: baseUrl,
          authorization_endpoint: `${baseUrl}/oauth/authorize`,
          token_endpoint: `${baseUrl}/oauth/token`,
          code_challenge_methods_supported: ["S256"],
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
    if (token !== acceptedToken) {
      res.writeHead(401, {
        "content-type": "application/json",
        "www-authenticate": `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp"`,
      });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    seenTokens.push(token);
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
          serverInfo: { name: "fake-mastodon-mcp", version: "1.0.0" },
        },
      };
    } else if (method === "tools/list") {
      payload = {
        jsonrpc: "2.0",
        id,
        result: {
          tools: [
            {
              name: "mastodon_list_posts",
              description: "List recent Mastodon posts",
              inputSchema: {
                type: "object",
                properties: { limit: { type: "number" } },
              },
            },
            {
              name: "mastodon_get_post",
              description: "Get one Mastodon post",
              inputSchema: {
                type: "object",
                properties: { id: { type: "string" } },
                required: ["id"],
              },
            },
            {
              name: "mastodon_trending_tags",
              description: "List trending Mastodon hashtags",
              inputSchema: {
                type: "object",
                properties: { limit: { type: "number" } },
              },
            },
          ],
        },
      };
    } else if (method === "tools/call") {
      if (options.failTools) {
        payload = {
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: options.toolError ?? "Mastodon API unavailable" },
        };
      } else {
        const params = (message.params ?? {}) as Record<string, unknown>;
        const name = String(params.name ?? "");
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        if (name === "mastodon_list_posts") {
          listCalls.push(args);
          payload = {
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(POSTS) }] },
          };
        } else if (name === "mastodon_trending_tags") {
          trendCalls.push(args);
          payload = {
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(TAGS) }] },
          };
        } else if (name === "mastodon_get_post") {
          const postId = String(args.id ?? "");
          const post = POSTS.find((candidate) => candidate.id === postId);
          if (!post) {
            payload = {
              jsonrpc: "2.0",
              id,
              result: { isError: true, content: [{ type: "text", text: `Unknown post: ${postId}` }] },
            };
          } else {
            payload = {
              jsonrpc: "2.0",
              id,
              result: { content: [{ type: "text", text: JSON.stringify(post) }] },
            };
          }
        } else {
          payload = { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${name}` } };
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
    listCalls,
    trendCalls,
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
    // Nothing should auto-spawn the real Mastodon server unless a test opts in.
    MASTODON_MCP_URL: "https://mastodon.invalid/mcp",
    ...env,
  });
}

async function postJson(url: string, body: unknown): Promise<{ status: number; body: any; text: string }> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: any = null;
  try {
    parsed = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed, text };
}

async function seedMastodonTokens(vaultDir: string): Promise<TokenVault> {
  const vault = new TokenVault({
    keyFilePath: join(vaultDir, "vault.key"),
    vaultFilePath: join(vaultDir, "vault.json"),
  });
  await vault.setTokens("mastodon", {
    access_token: MASTODON_TOKEN,
    token_type: "Bearer",
    expires_in: 3600,
    refresh_token: "mastodon-test-refresh-token",
  });
  return vault;
}

async function isListening(port: number): Promise<boolean> {
  return await new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function waitForPortClosed(port: number, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isListening(port))) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Port ${port} is still listening after the web server stopped`);
}

test("/api/profiles includes the mastodon profile configured for judges", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-mastodon-profiles-"));
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"));
    const response = await fetch(`${web.baseUrl}/api/profiles`);
    assert.equal(response.status, 200);
    const payload = (await response.json()) as any;
    const mastodon = (payload.profiles as any[]).find((profile) => profile.id === "mastodon");
    assert.ok(mastodon, "profiles should include a mastodon entry");
    assert.equal(mastodon.label, "Mastodon");
    assert.equal(mastodon.kind, "profile");
    assert.equal(mastodon.profile, "mastodon");
    assert.equal(mastodon.configured, true);
  } finally {
    if (web) await web.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("signed-out home shows the Mastodon sign-in button while keeping the local posts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-mastodon-signedout-"));
  const fake = await startFakeMastodonMcpServer();
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"), {
      MASTODON_MCP_URL: `${fake.baseUrl}/mcp`,
    });
    const homeResponse = await fetch(`${web.baseUrl}/`);
    assert.equal(homeResponse.status, 200);
    const home = await homeResponse.text();
    assert.match(home, /Sign in with Mastodon/);
    assert.match(home, /mastodon-section/);
    assert.match(home, /A blog without a backend/);
    assert.equal(home.includes(MASTODON_TOKEN), false);
    assert.equal(fake.seenTokens.length, 0);
  } finally {
    if (web) await web.stop();
    await fake.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("connected Mastodon lists trending hashtags, renders a post page, and sign-out clears tokens", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-mastodon-trends-"));
  const vaultDir = join(dir, "vault");
  const fake = await startFakeMastodonMcpServer();
  let web: WebSample | null = null;
  try {
    const vault = await seedMastodonTokens(vaultDir);
    web = await startWebSample(vaultDir, {
      MASTODON_MCP_URL: `${fake.baseUrl}/mcp`,
    });

    const homeResponse = await fetch(`${web.baseUrl}/`);
    assert.equal(homeResponse.status, 200);
    const home = await homeResponse.text();
    assert.match(home, /#introductions/);
    assert.match(home, /#mastodon/);
    assert.match(home, /href="https:\/\/mastodon\.example\/tags\/introductions"/);
    assert.match(home, /42 posts/);
    assert.match(home, /7 people today/);
    assert.match(home, /Sign out/);
    assert.doesNotMatch(home, /Sign in with Mastodon/);
    // The home page no longer lists the account's posts.
    assert.doesNotMatch(home, /href="\/status\/post-1"/);
    assert.equal(home.includes(MASTODON_TOKEN), false);
    assert.equal(fake.seenTokens.includes(MASTODON_TOKEN), true);
    assert.equal(fake.trendCalls.length > 0, true);
    for (const call of fake.trendCalls) {
      assert.equal(call.limit, 20);
    }
    assert.equal(fake.listCalls.length, 0);

    const postResponse = await fetch(`${web.baseUrl}/status/post-1`);
    assert.equal(postResponse.status, 200);
    const post = await postResponse.text();
    assert.match(post, /@judge@example\.social/);
    assert.match(post, /2026-02-/);
    assert.match(post, /Full text of Mastodon post 1 for the connected judge account\./);
    assert.match(post, /Back to the blog/);
    assert.equal(post.includes(MASTODON_TOKEN), false);

    const missingResponse = await fetch(`${web.baseUrl}/status/does-not-exist`);
    assert.equal(missingResponse.status, 404);
    const missing = await missingResponse.text();
    assert.equal(missing.includes("does-not-exist"), false);
    assert.equal(missing.includes(MASTODON_TOKEN), false);

    const injectedId = encodeURIComponent("<script>alert(1)</script>");
    const injected = await fetch(`${web.baseUrl}/status/${injectedId}`);
    assert.equal(injected.status, 404);
    const injectedBody = await injected.text();
    assert.equal(injectedBody.includes("<script>alert(1)</script>"), false);
    assert.equal(injectedBody.includes("alert(1)"), false);

    const disconnected = await postJson(`${web.baseUrl}/api/disconnect`, {
      connection: "mastodon",
      clearTokens: true,
    });
    assert.equal(disconnected.status, 200);
    assert.equal(await vault.getTokens("mastodon"), null);

    const signedOutHome = await (await fetch(`${web.baseUrl}/`)).text();
    assert.match(signedOutHome, /Sign in with Mastodon/);
    assert.doesNotMatch(signedOutHome, /#introductions/);
  } finally {
    if (web) await web.stop();
    await fake.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a rejected Mastodon token is cleared so the next visit offers sign-in again", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-mastodon-rejected-"));
  const vaultDir = join(dir, "vault");
  const fake = await startFakeMastodonMcpServer({ acceptedToken: "different-valid-token" });
  let web: WebSample | null = null;
  try {
    const vault = await seedMastodonTokens(vaultDir);
    web = await startWebSample(vaultDir, {
      MASTODON_MCP_URL: `${fake.baseUrl}/mcp`,
    });

    const first = await fetch(`${web.baseUrl}/`);
    assert.equal(first.status, 200);
    const firstHome = await first.text();
    assert.match(firstHome, /Sign in with Mastodon/);
    assert.doesNotMatch(firstHome, /Full text of Mastodon post/);
    assert.equal(firstHome.includes(MASTODON_TOKEN), false);
    assert.equal(await vault.getTokens("mastodon"), null);

    const second = await fetch(`${web.baseUrl}/`);
    assert.equal(second.status, 200);
    const secondHome = await second.text();
    assert.match(secondHome, /Sign in with Mastodon/);
    assert.equal(secondHome.includes(MASTODON_TOKEN), false);
    assert.equal(fake.seenTokens.length, 0);
  } finally {
    if (web) await web.stop();
    await fake.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("Mastodon tool failures render generic errors without raw upstream details", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-mastodon-toolerror-"));
  const vaultDir = join(dir, "vault");
  const secretDetail =
    "client_secret=fake-mastodon-client-secret-value refresh_token=super-secret-refresh-value";
  const fake = await startFakeMastodonMcpServer({
    failTools: true,
    toolError: `Mastodon API unavailable: ${secretDetail}`,
  });
  let web: WebSample | null = null;
  try {
    await seedMastodonTokens(vaultDir);
    web = await startWebSample(vaultDir, {
      MASTODON_MCP_URL: `${fake.baseUrl}/mcp`,
    });

    const home = await (await fetch(`${web.baseUrl}/`)).text();
    assert.equal(home.includes(FAKE_CLIENT_SECRET), false);
    assert.equal(home.includes("super-secret-refresh-value"), false);
    assert.equal(home.includes("refresh_token"), false);
    assert.match(home, /Mastodon is unavailable/i);
    assert.doesNotMatch(home, /Full text of Mastodon post/);

    const failed = await fetch(`${web.baseUrl}/status/post-1`);
    assert.equal(failed.status, 502);
    const failedBody = await failed.text();
    assert.equal(failedBody.includes(FAKE_CLIENT_SECRET), false);
    assert.equal(failedBody.includes("super-secret-refresh-value"), false);
    assert.equal(failedBody.includes("refresh_token"), false);
    assert.match(failedBody, /Mastodon is unavailable/i);

    const injectedId = encodeURIComponent("<script>alert(1)</script>");
    const injected = await fetch(`${web.baseUrl}/status/${injectedId}`);
    assert.equal(injected.status, 404);
    const injectedBody = await injected.text();
    assert.equal(injectedBody.includes("alert(1)"), false);
    assert.equal(injectedBody.includes(FAKE_CLIENT_SECRET), false);
  } finally {
    if (web) await web.stop();
    await fake.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("connecting the Mastodon preset returns a generic 502 when the oauth-client fetch fails", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-mastodon-clientfail-"));
  const secretDetail = `registration failed client_secret=${FAKE_CLIENT_SECRET}`;
  const fake = await startFakeMastodonMcpServer({
    failOAuthClient: true,
    oauthClientError: secretDetail,
  });
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"), {
      MASTODON_MCP_URL: `${fake.baseUrl}/mcp`,
    });
    const connect = await postJson(`${web.baseUrl}/api/connections`, { profile: "mastodon" });
    assert.equal(connect.status, 502);
    assert.match(connect.text, /Mastodon is unavailable/i);
    assert.equal(connect.text.includes(FAKE_CLIENT_SECRET), false);
    assert.equal(connect.text.includes("registration failed"), false);
  } finally {
    if (web) await web.stop();
    await fake.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("connecting the Mastodon preset starts the authorization flow with the pre-registered client", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-mastodon-connect-"));
  const callbackPort = await freePort();
  const fake = await startFakeMastodonMcpServer();
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"), {
      MASTODON_MCP_URL: `${fake.baseUrl}/mcp`,
      MASTODON_CALLBACK_URL: `http://127.0.0.1:${callbackPort}/callback`,
    });

    const connect = await postJson(`${web.baseUrl}/api/connections`, { profile: "mastodon" });
    assert.equal(connect.status, 200);
    assert.equal(connect.body.status, "authorization_required");
    assert.equal(typeof connect.body.attemptId, "string");
    const authorizationUrl = new URL(connect.body.authorizationUrl);
    assert.equal(
      authorizationUrl.origin + authorizationUrl.pathname,
      `${fake.baseUrl}/oauth/authorize`,
    );
    assert.equal(authorizationUrl.searchParams.get("client_id"), FAKE_CLIENT_ID);
    assert.equal(authorizationUrl.searchParams.get("scope"), MASTODON_SCOPES.join(" "));
    assert.equal(authorizationUrl.searchParams.get("code_challenge_method"), "S256");
    assert.equal(
      authorizationUrl.searchParams.get("redirect_uri"),
      `http://127.0.0.1:${callbackPort}/callback`,
    );

    const attemptResponse = await fetch(
      `${web.baseUrl}/api/authorizations/${encodeURIComponent(connect.body.attemptId)}`,
    );
    assert.equal(attemptResponse.status, 200);
    const attempt = (await attemptResponse.json()) as any;
    assert.equal(attempt.status, "pending");
    assert.equal(attempt.authorizationUrl, connect.body.authorizationUrl);
  } finally {
    if (web) await web.stop();
    await fake.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("web sample auto-starts the Mastodon MCP server on MASTODON_MCP_PORT and stops it on exit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-mastodon-autostart-"));
  const port = await freePort();
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"), {
      MASTODON_MCP_PORT: String(port),
      MASTODON_MCP_URL: "",
    });
    assert.match(web.stdout(), /Auto-started Mastodon MCP server/);

    const healthResponse = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(healthResponse.status, 200);
    const health = (await healthResponse.json()) as any;
    assert.equal(health.status, "ok");
    assert.ok((health.tools as string[]).includes("mastodon_list_posts"));

    await web.stop();
    web = null;
    await waitForPortClosed(port);
  } finally {
    if (web) await web.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("WEB_SAMPLE_REMOTE_ONLY=1 starts no local MCP servers and offers only remote presets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-remote-only-"));
  const localPort = await freePort();
  const gmailPort = await freePort();
  const mastodonPort = await freePort();
  let web: WebSample | null = null;
  try {
    web = await startWebSample(dir, {
      WEB_SAMPLE_REMOTE_ONLY: "1",
      LOCAL_MCP_PORT: String(localPort),
      GMAIL_MCP_PORT: String(gmailPort),
      MASTODON_MCP_PORT: String(mastodonPort),
      MASTODON_MCP_URL: "",
      GMAIL_MCP_URL: "",
    });
    assert.doesNotMatch(web.stdout(), /Auto-started/);
    assert.equal(await isListening(localPort), false);
    assert.equal(await isListening(gmailPort), false);
    assert.equal(await isListening(mastodonPort), false);
    const profiles = await (await fetch(`${web.baseUrl}/api/profiles`)).json();
    assert.deepEqual(
      (profiles.profiles as Array<{ id: string }>).map((profile) => profile.id),
      ["github", "notion"],
    );
    const home = await (await fetch(`${web.baseUrl}/`)).text();
    assert.doesNotMatch(home, /Sign in with Mastodon/);
    assert.doesNotMatch(home, /gmail-section/);
    assert.match(home, /Remote-only mode/);
    const mastodonConnect = await postJson(`${web.baseUrl}/api/connections`, { profile: "mastodon" });
    assert.equal(mastodonConnect.status, 400);
    const gmailConnect = await postJson(`${web.baseUrl}/api/connections`, { profile: "gmail" });
    assert.equal(gmailConnect.status, 400);
  } finally {
    if (web) await web.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("web sample reuses an already-running Mastodon MCP server instead of spawning another", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-mastodon-reuse-"));
  const port = await freePort();
  const existing = await startSpawnedServer(mastodonServerPath, {
    PORT: String(port),
    MASTODON_MCP_PORT: String(port),
  });
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"), {
      MASTODON_MCP_PORT: String(port),
      MASTODON_MCP_URL: "",
    });
    assert.doesNotMatch(web.stdout(), /Auto-started Mastodon MCP server/);

    await web.stop();
    web = null;

    const healthResponse = await fetch(`${existing.baseUrl}/health`);
    assert.equal(healthResponse.status, 200);
  } finally {
    if (web) await web.stop();
    await existing.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
