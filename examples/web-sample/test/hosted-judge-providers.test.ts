import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenVault } from "../../../packages/token-vault/src/index.ts";
import { oauthFixturePath, startSpawnedServer } from "../scripts/fixtures.ts";
import { createHostedJudgeHandler, judgeProviderScope } from "../src/hosted/judge.ts";
import type { HostedSessionStore } from "../src/hosted/session.ts";

const origin = "https://judges.example.test";
const cookieName = "__Host-judge-session";
const lifetimeMs = 30 * 60 * 1000;

interface SessionFixture {
  store: HostedSessionStore;
  state: { now: number };
  records: Map<string, number>;
}

function sessionFixture(): SessionFixture {
  const records = new Map<string, number>();
  const state = { now: 1_800_000_000_000 };
  const store: HostedSessionStore = {
    async createIfAbsent(digest, expiresAt) {
      if (records.has(digest)) return false;
      records.set(digest, expiresAt);
      return true;
    },
    async lookup(digest) {
      return records.get(digest);
    },
    async delete(digest) {
      records.delete(digest);
    },
  };
  return { store, state, records };
}

interface RequestOptions {
  cookie?: string;
  browserOrigin?: string | null;
  url?: string;
}

function request(method: string, path: string, options: RequestOptions = {}): Request {
  const headers = new Headers();
  if (options.cookie !== undefined) headers.set("cookie", options.cookie);
  const browserOrigin = options.browserOrigin === undefined ? origin : options.browserOrigin;
  if (method !== "GET" && browserOrigin !== null) headers.set("origin", browserOrigin);
  return new Request(options.url ?? `${origin}${path}`, { method, headers });
}

function judgeHandler(fixture: SessionFixture, env: Record<string, string>, vaultDir: string) {
  return createHostedJudgeHandler({
    origin,
    store: fixture.store,
    now: () => fixture.state.now,
    env,
    vaultDir,
  });
}

async function newSession(handler: (request: Request) => Promise<Response>): Promise<{ cookie: string; digest: string }> {
  const response = await handler(request("POST", "/api/judge/session"));
  assert.equal(response.status, 201);
  const setCookie = response.headers.getSetCookie()[0] ?? "";
  const cookie = setCookie.split(";", 1)[0] ?? "";
  assert.match(cookie, /^__Host-judge-session=[A-Za-z0-9_-]{43}$/);
  const id = cookie.slice(cookieName.length + 1);
  return { cookie, digest: createHash("sha256").update(id).digest("hex") };
}

async function body(response: Response): Promise<Record<string, any>> {
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  return JSON.parse(await response.text()) as Record<string, any>;
}

function vaultFor(vaultDir: string): TokenVault {
  return new TokenVault({
    keyFilePath: join(vaultDir, "vault.key"),
    vaultFilePath: join(vaultDir, "vault.json"),
  });
}

async function waitUntil(check: () => Promise<boolean> | boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Condition was not met within the timeout");
}

async function listen(server: ReturnType<typeof createServer>): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("Fake server has no address");
  return `http://127.0.0.1:${address.port}`;
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** Plays the resource owner: follows the authorization URL and completes the loopback callback. */
async function completeAuthorization(authorizationUrl: string): Promise<void> {
  const authorizeResponse = await fetch(authorizationUrl, { redirect: "manual" });
  assert.equal(authorizeResponse.status, 302);
  const location = authorizeResponse.headers.get("location");
  assert.ok(location, "authorize response missing location");
  const callbackResponse = await fetch(location);
  assert.equal(callbackResponse.status, 200);
}

interface FakeGithubOauth {
  baseUrl: string;
  grant(deviceCode: string): void;
  holdNextSuccess(): { reached: Promise<void>; release: () => void };
  deviceCodeRequests: URLSearchParams[];
  tokenRequests: URLSearchParams[];
  stop(): Promise<void>;
}

/**
 * Fake GitHub OAuth server that issues a distinct device code per start
 * (`device-code-N`) and, once a code is granted, returns a per-code access
 * token so each judge signs in as a different GitHub identity.
 */
async function startFakeGithubOauth(): Promise<FakeGithubOauth> {
  let started = 0;
  const granted = new Set<string>();
  const deviceCodeRequests: URLSearchParams[] = [];
  const tokenRequests: URLSearchParams[] = [];
  let hold: { markReached: () => void; gate: Promise<void> } | null = null;
  const server = createServer(async (req, res) => {
    const form = new URLSearchParams((await readBody(req)).toString("utf8"));
    if (req.method === "POST" && req.url === "/login/device/code") {
      deviceCodeRequests.push(form);
      started++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          device_code: `device-code-${started}`,
          user_code: `CODE-${started}`,
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5,
        }),
      );
      return;
    }
    if (req.method === "POST" && req.url === "/login/oauth/access_token") {
      tokenRequests.push(form);
      const deviceCode = form.get("device_code") ?? "";
      if (!granted.has(deviceCode)) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "authorization_pending" }));
        return;
      }
      if (hold !== null) {
        const current = hold;
        hold = null;
        current.markReached();
        await current.gate;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ access_token: `github-token-${deviceCode}`, token_type: "bearer", scope: "repo" }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });
  const baseUrl = await listen(server);
  return {
    baseUrl,
    grant: (deviceCode: string) => {
      granted.add(deviceCode);
    },
    holdNextSuccess: () => {
      let markReached!: () => void;
      const reached = new Promise<void>((resolve) => {
        markReached = resolve;
      });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      hold = { markReached, gate };
      return { reached, release: () => release() };
    },
    deviceCodeRequests,
    tokenRequests,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface FakeGithubMcp {
  baseUrl: string;
  calls: Array<{ token: string; name: string; args: Record<string, unknown> }>;
  stop(): Promise<void>;
}

/** Fake GitHub MCP server: bearer-gated, identity derived from the caller's token. */
async function startFakeGithubMcp(): Promise<FakeGithubMcp> {
  const calls: Array<{ token: string; name: string; args: Record<string, unknown> }> = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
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
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const token = authorization.slice("Bearer ".length);
    const message = JSON.parse((await readBody(req)).toString("utf8")) as Record<string, unknown>;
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
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      calls.push({ token, name, args });
      const login = `judge-${token}`;
      if (name === "get_me") {
        payload = {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify({ login }) }] },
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
                      full_name: `${login}/alpha-repo`,
                      html_url: `https://github.com/${login}/alpha-repo`,
                      description: `Repository owned by ${login}`,
                      pushed_at: "2026-12-18T10:00:00Z",
                      stargazers_count: 3,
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
  const baseUrl = await listen(server);
  return {
    baseUrl,
    calls,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

interface FakeStackOverflowMcp {
  baseUrl: string;
  seenTokens: string[];
  searchArgs: Array<{ token: string; args: Record<string, unknown> }>;
  stop(): Promise<void>;
}

/**
 * Fake Stack Overflow MCP server at the origin root: bearer-gated so_search
 * whose results are flavored with the caller's token, advertising the shared
 * OAuth fixture as its authorization server.
 */
async function startFakeStackOverflowMcp(fixtureBaseUrl: string): Promise<FakeStackOverflowMcp> {
  const seenTokens: string[] = [];
  const searchArgs: Array<{ token: string; args: Record<string, unknown> }> = [];
  let baseUrl = "";
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/.well-known/oauth-protected-resource") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          resource: `${baseUrl}/`,
          authorization_servers: [fixtureBaseUrl],
          scopes_supported: ["mcp:tools"],
        }),
      );
      return;
    }
    if (url.pathname !== "/") {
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
      res.writeHead(401, { "content-type": "application/json", "www-authenticate": "Bearer" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const token = authorization.slice("Bearer ".length);
    if (!seenTokens.includes(token)) seenTokens.push(token);
    const message = JSON.parse((await readBody(req)).toString("utf8")) as Record<string, unknown>;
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
          serverInfo: { name: "fake-stackoverflow-mcp", version: "1.0.0" },
        },
      };
    } else if (method === "tools/list") {
      payload = {
        jsonrpc: "2.0",
        id,
        result: {
          tools: [
            {
              name: "so_search",
              description: "Lexical search over Stack Overflow questions",
              inputSchema: {
                type: "object",
                properties: {
                  query: { type: "string" },
                  sort: { type: "string" },
                  order: { type: "string" },
                  limit: { type: "number" },
                },
              },
            },
          ],
        },
      };
    } else if (method === "tools/call") {
      const params = (message.params ?? {}) as Record<string, unknown>;
      const name = String(params.name ?? "");
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      if (name === "so_search") {
        searchArgs.push({ token, args });
        const posts = Array.from({ length: 12 }, (_, index) => ({
          question_id: 1000 + index,
          title: `Question ${index + 1} for ${token}`,
          url: `https://stackoverflow.com/questions/${1000 + index}`,
          last_activity_date: `2026-12-18T11:${String(index + 1).padStart(2, "0")}:00Z`,
          excerpt: `Excerpt for ${token}`,
        }));
        payload = {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify(posts) }] },
        };
      } else {
        payload = { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${name}` } };
      }
    } else {
      payload = { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  });
  baseUrl = await listen(server);
  return {
    baseUrl,
    seenTokens,
    searchArgs,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function githubEnv(oauthBaseUrl: string, mcpBaseUrl: string): Record<string, string> {
  return {
    GITHUB_DEVICE_CODE_URL: `${oauthBaseUrl}/login/device/code`,
    GITHUB_DEVICE_TOKEN_URL: `${oauthBaseUrl}/login/oauth/access_token`,
    GITHUB_MCP_URL: `${mcpBaseUrl}/mcp`,
  };
}

test("GitHub device sign-in, tokens and cached repositories stay bound to one judge session", async () => {
  const oauth = await startFakeGithubOauth();
  const mcp = await startFakeGithubMcp();
  const fixture = sessionFixture();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-hosted-github-"));
  const handler = judgeHandler(fixture, githubEnv(oauth.baseUrl, mcp.baseUrl), vaultDir);
  const vault = vaultFor(vaultDir);
  try {
    const a = await newSession(handler);
    const b = await newSession(handler);
    assert.notEqual(a.cookie, b.cookie);

    // Judge A starts a device flow bound to A's session.
    const signinA = await handler(request("POST", "/api/judge/github/signin", { cookie: a.cookie }));
    const flowA = await body(signinA);
    assert.equal(signinA.status, 200);
    assert.equal(flowA.userCode, "CODE-1");
    assert.equal(flowA.verificationUri, "https://github.com/login/device");
    assert.equal(flowA.intervalSeconds, 5);
    assert.match(String(flowA.flowId), /^[A-Za-z0-9_-]{1,128}$/);
    assert.equal(oauth.deviceCodeRequests[0]?.get("scope"), "repo read:user offline_access");

    // Judge B cannot poll A's in-flight flow, even with a valid session of its own.
    const foreignPoll = await handler(
      request("POST", `/api/judge/github/signin/${encodeURIComponent(String(flowA.flowId))}`, { cookie: b.cookie }),
    );
    assert.equal(foreignPoll.status, 404);
    assert.deepEqual(await body(foreignPoll), { error: "flow_not_found" });

    const pending = await handler(
      request("POST", `/api/judge/github/signin/${encodeURIComponent(String(flowA.flowId))}`, { cookie: a.cookie }),
    );
    assert.equal(pending.status, 200);
    assert.deepEqual(await body(pending), { status: "pending", intervalSeconds: 5 });

    oauth.grant("device-code-1");
    const approved = await handler(
      request("POST", `/api/judge/github/signin/${encodeURIComponent(String(flowA.flowId))}`, { cookie: a.cookie }),
    );
    assert.equal(approved.status, 200);
    assert.deepEqual(await body(approved), { status: "success" });

    // Tokens are stored under A's per-judge scope, never the global connection id.
    assert.equal((await vault.getTokens(judgeProviderScope(a.digest, "github")))?.access_token, "github-token-device-code-1");
    assert.equal(await vault.getTokens(judgeProviderScope(b.digest, "github")), null);
    assert.equal(await vault.getTokens("github"), null);

    const reposA = await handler(request("GET", "/api/judge/github/repos", { cookie: a.cookie }));
    assert.equal(reposA.status, 200);
    const stateA = await body(reposA);
    assert.equal(stateA.connected, true);
    assert.equal(stateA.repositories.length, 1);
    assert.equal(stateA.repositories[0].name, "judge-github-token-device-code-1/alpha-repo");

    // The result is cached per judge: a second load makes no new MCP calls.
    const reposA2 = await handler(request("GET", "/api/judge/github/repos", { cookie: a.cookie }));
    assert.deepEqual((await body(reposA2)).repositories, stateA.repositories);
    assert.equal(mcp.calls.filter((call) => call.name === "search_repositories" && call.token === "github-token-device-code-1").length, 1);

    // Judge B is not signed in and sees no repositories.
    const reposB = await handler(request("GET", "/api/judge/github/repos", { cookie: b.cookie }));
    assert.equal(reposB.status, 200);
    assert.deepEqual(await body(reposB), { connected: false, repositories: [] });

    // Judge B signs in as its own identity and sees only its own repositories.
    const signinB = await handler(request("POST", "/api/judge/github/signin", { cookie: b.cookie }));
    const flowB = await body(signinB);
    assert.equal(flowB.userCode, "CODE-2");
    assert.notEqual(flowB.flowId, flowA.flowId);
    const pendingB = await handler(
      request("POST", `/api/judge/github/signin/${encodeURIComponent(String(flowB.flowId))}`, { cookie: b.cookie }),
    );
    assert.deepEqual(await body(pendingB), { status: "pending", intervalSeconds: 5 });
    oauth.grant("device-code-2");
    const approvedB = await handler(
      request("POST", `/api/judge/github/signin/${encodeURIComponent(String(flowB.flowId))}`, { cookie: b.cookie }),
    );
    assert.deepEqual(await body(approvedB), { status: "success" });
    assert.equal((await vault.getTokens(judgeProviderScope(b.digest, "github")))?.access_token, "github-token-device-code-2");

    const reposB2 = await handler(request("GET", "/api/judge/github/repos", { cookie: b.cookie }));
    const stateB = await body(reposB2);
    assert.equal(stateB.connected, true);
    assert.equal(stateB.repositories.length, 1);
    assert.equal(stateB.repositories[0].name, "judge-github-token-device-code-2/alpha-repo");
    assert.equal(JSON.stringify(stateB).includes("device-code-1"), false);

    // A cannot poll B's flow either, and A's cached results stay A's own.
    const foreignPollA = await handler(
      request("POST", `/api/judge/github/signin/${encodeURIComponent(String(flowB.flowId))}`, { cookie: a.cookie }),
    );
    assert.equal(foreignPollA.status, 404);
    const reposA3 = await handler(request("GET", "/api/judge/github/repos", { cookie: a.cookie }));
    const stateA3 = await body(reposA3);
    assert.equal(stateA3.repositories[0].name, "judge-github-token-device-code-1/alpha-repo");
    assert.equal(JSON.stringify(stateA3).includes("device-code-2"), false);
    assert.equal(mcp.calls.filter((call) => call.name === "search_repositories" && call.token === "github-token-device-code-1").length, 1);
  } finally {
    await oauth.stop();
    await mcp.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("Stack Overflow signed-in MCP search stays bound to one judge session", async () => {
  const oauthFixture = await startSpawnedServer(oauthFixturePath);
  const so = await startFakeStackOverflowMcp(oauthFixture.baseUrl);
  const fixture = sessionFixture();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-hosted-stackoverflow-"));
  const handler = judgeHandler(
    fixture,
    {
      STACKOVERFLOW_MCP_URL: `${so.baseUrl}/`,
      STACKOVERFLOW_CLIENT_ID: "mcp-multipass-test-client",
    },
    vaultDir,
  );
  const vault = vaultFor(vaultDir);
  try {
    const a = await newSession(handler);
    const b = await newSession(handler);

    // Judge A starts the signed-in Stack Overflow flow.
    const signinA = await handler(request("POST", "/api/judge/stackoverflow/signin", { cookie: a.cookie }));
    assert.equal(signinA.status, 200);
    const startA = await body(signinA);
    assert.equal(startA.status, "authorization_required");
    assert.match(String(startA.authorizationUrl), new RegExp(`^${oauthFixture.baseUrl}/authorize`));
    assert.match(String(startA.attemptId), /^[A-Za-z0-9-]+$/);

    // Judge B cannot observe A's authorization attempt.
    const foreignAttempt = await handler(
      request("GET", `/api/judge/stackoverflow/signin/${encodeURIComponent(String(startA.attemptId))}`, { cookie: b.cookie }),
    );
    assert.equal(foreignAttempt.status, 404);
    assert.deepEqual(await body(foreignAttempt), { error: "attempt_not_found" });

    await completeAuthorization(String(startA.authorizationUrl));
    await waitUntil(async () => {
      const status = await handler(
        request("GET", `/api/judge/stackoverflow/signin/${encodeURIComponent(String(startA.attemptId))}`, { cookie: a.cookie }),
      );
      return (await body(status)).status === "connected";
    });

    // Judge A sees only the posts its own signed-in token returns, capped at 10.
    const postsA = await handler(request("GET", "/api/judge/stackoverflow/posts", { cookie: a.cookie }));
    assert.equal(postsA.status, 200);
    const stateA = await body(postsA);
    assert.equal(stateA.configured, true);
    assert.equal(stateA.connected, true);
    assert.equal(stateA.posts.length, 10);
    const tokenA = so.seenTokens[0];
    assert.ok(tokenA);
    for (const post of stateA.posts) {
      assert.ok(String(post.title).includes(tokenA));
    }
    // The MCP-only so_search path drives the call, with schema-derived arguments.
    assert.equal(so.searchArgs.length, 1);
    assert.equal(so.searchArgs[0]?.args.limit, 10);
    assert.equal(so.searchArgs[0]?.args.order, "desc");

    // Cached per judge: a second load makes no new so_search call.
    const postsA2 = await handler(request("GET", "/api/judge/stackoverflow/posts", { cookie: a.cookie }));
    assert.deepEqual((await body(postsA2)).posts, stateA.posts);
    assert.equal(so.searchArgs.length, 1);

    // Judge B is not signed in and sees no posts.
    const postsB = await handler(request("GET", "/api/judge/stackoverflow/posts", { cookie: b.cookie }));
    assert.deepEqual(await body(postsB), { configured: true, connected: false, posts: [] });

    // Judge B signs in with its own account and sees only its own results.
    const signinB = await handler(request("POST", "/api/judge/stackoverflow/signin", { cookie: b.cookie }));
    const startB = await body(signinB);
    assert.equal(startB.status, "authorization_required");
    await completeAuthorization(String(startB.authorizationUrl));
    await waitUntil(async () => {
      const status = await handler(
        request("GET", `/api/judge/stackoverflow/signin/${encodeURIComponent(String(startB.attemptId))}`, { cookie: b.cookie }),
      );
      return (await body(status)).status === "connected";
    });
    const postsB2 = await handler(request("GET", "/api/judge/stackoverflow/posts", { cookie: b.cookie }));
    const stateB = await body(postsB2);
    assert.equal(stateB.connected, true);
    assert.equal(stateB.posts.length, 10);
    const tokenB = so.seenTokens[1];
    assert.ok(tokenB);
    assert.notEqual(tokenA, tokenB);
    for (const post of stateB.posts) {
      assert.ok(String(post.title).includes(tokenB));
    }
    assert.equal(JSON.stringify(stateB).includes(tokenA), false);

    // Tokens are stored under per-judge scopes, never the global connection id.
    const tokensA = await vault.getTokens(judgeProviderScope(a.digest, "stackoverflow"));
    const tokensB = await vault.getTokens(judgeProviderScope(b.digest, "stackoverflow"));
    assert.ok(tokensA?.access_token);
    assert.ok(tokensB?.access_token);
    assert.notEqual(tokensA?.access_token, tokensB?.access_token);
    assert.equal(await vault.getTokens("stackoverflow"), null);

    // Judge A cannot observe B's authorization attempt.
    const foreignAttemptA = await handler(
      request("GET", `/api/judge/stackoverflow/signin/${encodeURIComponent(String(startB.attemptId))}`, { cookie: a.cookie }),
    );
    assert.equal(foreignAttemptA.status, 404);
  } finally {
    await oauthFixture.stop();
    await so.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("sign-out clears the judge's session, provider tokens, flows and cached repositories", async () => {
  const oauth = await startFakeGithubOauth();
  const mcp = await startFakeGithubMcp();
  const fixture = sessionFixture();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-hosted-signout-"));
  const handler = judgeHandler(fixture, githubEnv(oauth.baseUrl, mcp.baseUrl), vaultDir);
  const vault = vaultFor(vaultDir);
  try {
    const a = await newSession(handler);
    const signinA = await handler(request("POST", "/api/judge/github/signin", { cookie: a.cookie }));
    const flowA = await body(signinA);
    oauth.grant("device-code-1");
    await handler(
      request("POST", `/api/judge/github/signin/${encodeURIComponent(String(flowA.flowId))}`, { cookie: a.cookie }),
    );
    const reposA = await handler(request("GET", "/api/judge/github/repos", { cookie: a.cookie }));
    assert.equal((await body(reposA)).connected, true);
    assert.ok((await vault.getTokens(judgeProviderScope(a.digest, "github")))?.access_token);
    await vault.setTokens(judgeProviderScope(a.digest, "stackoverflow"), {
      access_token: "stackoverflow-seeded-token",
      token_type: "Bearer",
      expires_in: 3600,
    });

    // Sign out: the session, provider grant and cached data all go away.
    const signOut = await handler(request("DELETE", "/api/judge/session", { cookie: a.cookie }));
    assert.equal(signOut.status, 200);
    assert.deepEqual(await body(signOut), { available: false });
    assert.equal(fixture.records.has(a.digest), false);
    assert.equal(await vault.getTokens(judgeProviderScope(a.digest, "github")), null);
    assert.equal(await vault.getTokens(judgeProviderScope(a.digest, "stackoverflow")), null);
    assert.equal(await vault.getTokens("github"), null);
    const afterSignOut = await handler(request("GET", "/api/judge/github/repos", { cookie: a.cookie }));
    assert.equal(afterSignOut.status, 401);
    assert.deepEqual(await body(afterSignOut), { error: "session_required" });

    // A fresh session on the same handler starts completely clean.
    const c = await newSession(handler);
    const reposC = await handler(request("GET", "/api/judge/github/repos", { cookie: c.cookie }));
    assert.deepEqual(await body(reposC), { connected: false, repositories: [] });
    assert.equal(mcp.calls.length, 2); // only judge A's earlier get_me + search calls
  } finally {
    await oauth.stop();
    await mcp.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("a GitHub poll completing after sign-out never restores the judge's provider grant", async () => {
  const oauth = await startFakeGithubOauth();
  const mcp = await startFakeGithubMcp();
  const fixture = sessionFixture();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-hosted-inflight-"));
  const handler = judgeHandler(fixture, githubEnv(oauth.baseUrl, mcp.baseUrl), vaultDir);
  const vault = vaultFor(vaultDir);
  try {
    const a = await newSession(handler);
    const signinA = await handler(request("POST", "/api/judge/github/signin", { cookie: a.cookie }));
    const flowA = await body(signinA);
    oauth.grant("device-code-1");
    await handler(
      request("POST", `/api/judge/github/signin/${encodeURIComponent(String(flowA.flowId))}`, { cookie: a.cookie }),
    );
    await handler(request("GET", "/api/judge/github/repos", { cookie: a.cookie }));

    // A second flow whose approval response is held in-flight across sign-out.
    const signinA2 = await handler(request("POST", "/api/judge/github/signin", { cookie: a.cookie }));
    const flowA2 = await body(signinA2);
    oauth.grant("device-code-2");
    const hold = oauth.holdNextSuccess();
    const pollPromise = handler(
      request("POST", `/api/judge/github/signin/${encodeURIComponent(String(flowA2.flowId))}`, { cookie: a.cookie }),
    );
    await hold.reached;

    const signOut = await handler(request("DELETE", "/api/judge/session", { cookie: a.cookie }));
    assert.equal(signOut.status, 200);
    hold.release();

    const poll = await pollPromise;
    assert.equal(poll.status, 401);
    assert.deepEqual(await body(poll), { error: "session_required" });
    // The in-flight success stored a token after cleanup; it must not survive.
    await waitUntil(async () => (await vault.getTokens(judgeProviderScope(a.digest, "github"))) === null);
    assert.equal(mcp.calls.some((call) => call.token === "github-token-device-code-2" && call.name === "search_repositories"), false);
  } finally {
    await oauth.stop();
    await mcp.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("a Stack Overflow connect completing after sign-out never restores the judge's provider grant", async () => {
  const oauthFixture = await startSpawnedServer(oauthFixturePath);
  const so = await startFakeStackOverflowMcp(oauthFixture.baseUrl);
  const fixture = sessionFixture();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-hosted-so-inflight-"));
  const handler = judgeHandler(
    fixture,
    {
      STACKOVERFLOW_MCP_URL: `${so.baseUrl}/`,
      STACKOVERFLOW_CLIENT_ID: "mcp-multipass-test-client",
    },
    vaultDir,
  );
  const vault = vaultFor(vaultDir);
  try {
    const a = await newSession(handler);
    const signinA = await handler(request("POST", "/api/judge/stackoverflow/signin", { cookie: a.cookie }));
    const start = await body(signinA);
    assert.equal(start.status, "authorization_required");

    // Sign out while the authorization is still pending, then complete it late.
    const signOut = await handler(request("DELETE", "/api/judge/session", { cookie: a.cookie }));
    assert.equal(signOut.status, 200);
    await completeAuthorization(String(start.authorizationUrl));

    // The late connect initializes with a token, then the grant is removed again.
    await waitUntil(() => so.seenTokens.length >= 1);
    await waitUntil(async () => (await vault.getTokens(judgeProviderScope(a.digest, "stackoverflow"))) === null);

    const attempt = await handler(
      request("GET", `/api/judge/stackoverflow/signin/${encodeURIComponent(String(start.attemptId))}`, { cookie: a.cookie }),
    );
    assert.equal(attempt.status, 401);
    assert.deepEqual(await body(attempt), { error: "session_required" });
  } finally {
    await oauthFixture.stop();
    await so.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("hosted provider endpoints require an exact-origin valid session and reject unknown routes", async () => {
  const oauth = await startFakeGithubOauth();
  const mcp = await startFakeGithubMcp();
  const fixture = sessionFixture();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-hosted-guards-"));
  const handler = judgeHandler(fixture, githubEnv(oauth.baseUrl, mcp.baseUrl), vaultDir);
  try {
    // The session route keeps its T1 behavior through the hosted judge handler.
    const anonymous = await handler(request("GET", "/api/judge/session"));
    assert.equal(anonymous.status, 200);
    assert.deepEqual(await body(anonymous), { available: false });

    // Provider calls without a session cookie are rejected.
    const noCookie = await handler(request("POST", "/api/judge/github/signin"));
    assert.equal(noCookie.status, 401);
    assert.deepEqual(await body(noCookie), { error: "session_required" });

    // Malformed cookies are rejected without touching the store.
    const malformed = await handler(request("POST", "/api/judge/github/signin", { cookie: `${cookieName}=malformed` }));
    assert.equal(malformed.status, 400);
    assert.deepEqual(await body(malformed), { error: "invalid_cookie" });

    const a = await newSession(handler);

    // State-changing provider calls require the exact browser origin.
    for (const browserOrigin of [null, "null", "https://other.example.test"] as Array<string | null>) {
      const badOrigin = await handler(
        request("POST", "/api/judge/github/signin", { cookie: a.cookie, browserOrigin }),
      );
      assert.equal(badOrigin.status, 403);
      assert.deepEqual(await body(badOrigin), { error: "forbidden" });
    }

    // Requests outside the configured HTTPS origin are forbidden.
    const insecure = await handler(
      request("GET", "/api/judge/github/repos", {
        cookie: a.cookie,
        url: `http://judges.example.test/api/judge/github/repos`,
      }),
    );
    assert.equal(insecure.status, 403);
    assert.deepEqual(await body(insecure), { error: "forbidden" });

    // Unknown routes and unsupported methods are rejected.
    const unknown = await handler(request("GET", "/api/judge/unknown", { cookie: a.cookie }));
    assert.equal(unknown.status, 404);
    assert.deepEqual(await body(unknown), { error: "not_found" });
    const wrongMethod = await handler(request("PUT", "/api/judge/github/signin", { cookie: a.cookie }));
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "POST");
    assert.deepEqual(await body(wrongMethod), { error: "method_not_allowed" });
    const wrongMethodGet = await handler(request("POST", "/api/judge/github/repos", { cookie: a.cookie }));
    assert.equal(wrongMethodGet.status, 405);
    assert.equal(wrongMethodGet.headers.get("allow"), "GET");

    // Unrelated cookies alongside a valid judge cookie are accepted; duplicates are rejected.
    const unrelated = await handler(
      request("GET", "/api/judge/github/repos", { cookie: `theme=dark; ${a.cookie}` }),
    );
    assert.equal(unrelated.status, 200);
    const duplicate = await handler(
      request("GET", "/api/judge/github/repos", { cookie: `${a.cookie}; ${a.cookie}` }),
    );
    assert.equal(duplicate.status, 400);
    assert.deepEqual(await body(duplicate), { error: "invalid_cookie" });

    // A sign-out with the wrong origin is rejected and does not revoke the session.
    const noRevoke = await handler(
      request("DELETE", "/api/judge/session", { cookie: a.cookie, browserOrigin: "https://evil.example.test" }),
    );
    assert.equal(noRevoke.status, 403);
    assert.equal(fixture.records.has(a.digest), true);

    // An expired session no longer authorizes provider access.
    fixture.state.now += lifetimeMs + 1;
    const expired = await handler(request("POST", "/api/judge/github/signin", { cookie: a.cookie }));
    assert.equal(expired.status, 401);
    assert.deepEqual(await body(expired), { error: "session_required" });
  } finally {
    await oauth.stop();
    await mcp.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});
