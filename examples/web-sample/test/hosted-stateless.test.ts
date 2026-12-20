import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostedStatelessJudgeHandler } from "../src/hosted/stateless.ts";
import vercelJudge from "../api/judge/[...path].ts";

const origin = "https://judges.example.test";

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

function jsonResponse(res: ServerResponse, status: number, payload: unknown, extra?: Record<string, string>): void {
  res.writeHead(status, { "content-type": "application/json", ...extra });
  res.end(JSON.stringify(payload));
}

interface RequestOptions {
  browserOrigin?: string | null;
  url?: string;
  bearer?: string;
  contentType?: string | null;
  body?: string;
}

function request(method: string, path: string, options: RequestOptions = {}): Request {
  const headers = new Headers();
  const browserOrigin = options.browserOrigin === undefined ? origin : options.browserOrigin;
  if (method !== "GET" && browserOrigin !== null) headers.set("origin", browserOrigin);
  if (options.bearer !== undefined) headers.set("authorization", `Bearer ${options.bearer}`);
  const contentType = options.contentType === undefined ? "application/json" : options.contentType;
  if (contentType !== null) headers.set("content-type", contentType);
  return new Request(options.url ?? `${origin}${path}`, {
    method,
    headers,
    body: options.body,
  });
}

async function jsonBody(response: Response): Promise<Record<string, any>> {
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  return JSON.parse(await response.text()) as Record<string, any>;
}

interface FakeGithubOauth {
  baseUrl: string;
  deviceCodeRequests: URLSearchParams[];
  tokenRequests: URLSearchParams[];
  grant(deviceCode: string): void;
  stop(): Promise<void>;
}

async function startFakeGithubOauth(): Promise<FakeGithubOauth> {
  let started = 0;
  const granted = new Set<string>();
  const deviceCodeRequests: URLSearchParams[] = [];
  const tokenRequests: URLSearchParams[] = [];
  const server = createServer(async (req, res) => {
    const form = new URLSearchParams((await readBody(req)).toString("utf8"));
    if (req.method === "POST" && req.url === "/login/device/code") {
      deviceCodeRequests.push(form);
      started++;
      jsonResponse(res, 200, {
        device_code: `device-code-${started}`,
        user_code: `CODE-${started}`,
        verification_uri: "https://github.com/login/device",
        expires_in: 900,
        interval: 5,
      });
      return;
    }
    if (req.method === "POST" && req.url === "/login/oauth/access_token") {
      tokenRequests.push(form);
      const deviceCode = form.get("device_code") ?? "";
      if (!granted.has(deviceCode)) {
        jsonResponse(res, 200, { error: "authorization_pending" });
        return;
      }
      jsonResponse(res, 200, {
        access_token: `github-token-${deviceCode}`,
        token_type: "bearer",
        scope: "repo",
        refresh_token: `refresh-${deviceCode}`,
        expires_in: 3600,
      });
      return;
    }
    jsonResponse(res, 404, { error: "not_found" });
  });
  const baseUrl = await listen(server);
  return {
    baseUrl,
    deviceCodeRequests,
    tokenRequests,
    grant: (deviceCode) => granted.add(deviceCode),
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

async function startFakeGithubMcp(): Promise<FakeGithubMcp> {
  const calls: Array<{ token: string; name: string; args: Record<string, unknown> }> = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/mcp") {
      jsonResponse(res, 404, { error: "not_found" });
      return;
    }
    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== "POST") {
      jsonResponse(res, 405, { error: "method_not_allowed" }, { allow: "POST, DELETE" });
      return;
    }
    const authorization = req.headers.authorization;
    if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
      jsonResponse(res, 401, { error: "unauthorized" });
      return;
    }
    const token = authorization.slice("Bearer ".length);
    if (token === "bad-token") {
      jsonResponse(res, 401, { error: "unauthorized" });
      return;
    }
    const message = JSON.parse((await readBody(req)).toString("utf8")) as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(message, "id")) {
      res.writeHead(202);
      res.end();
      return;
    }
    const id = message.id;
    const method = message.method;
    if (method === "initialize") {
      jsonResponse(res, 200, {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "fake-github-mcp", version: "1.0.0" },
        },
      });
      return;
    }
    if (method === "tools/list") {
      jsonResponse(res, 200, {
        jsonrpc: "2.0",
        id,
        result: {
          tools: [
            { name: "get_me", description: "Get me", inputSchema: { type: "object", properties: {} } },
            { name: "search_repositories", description: "Search", inputSchema: { type: "object", properties: {} } },
          ],
        },
      });
      return;
    }
    if (method === "tools/call") {
      const params = (message.params ?? {}) as Record<string, unknown>;
      const name = String(params.name ?? "");
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      calls.push({ token, name, args });
      const login = `judge-${token}`;
      if (name === "get_me") {
        jsonResponse(res, 200, {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify({ login }) }] },
        });
        return;
      }
      if (name === "search_repositories") {
        jsonResponse(res, 200, {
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
        });
        return;
      }
    }
    jsonResponse(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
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

async function startFakeStackOverflowMcp(): Promise<FakeStackOverflowMcp> {
  const seenTokens: string[] = [];
  const searchArgs: Array<{ token: string; args: Record<string, unknown> }> = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/") {
      jsonResponse(res, 404, { error: "not_found" });
      return;
    }
    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== "POST") {
      jsonResponse(res, 405, { error: "method_not_allowed" }, { allow: "POST, DELETE" });
      return;
    }
    const authorization = req.headers.authorization;
    if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
      jsonResponse(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
      return;
    }
    const token = authorization.slice("Bearer ".length);
    if (token === "bad-token") {
      jsonResponse(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
      return;
    }
    if (!seenTokens.includes(token)) seenTokens.push(token);
    const message = JSON.parse((await readBody(req)).toString("utf8")) as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(message, "id")) {
      res.writeHead(202);
      res.end();
      return;
    }
    const id = message.id;
    const method = message.method;
    if (method === "initialize") {
      jsonResponse(res, 200, {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "fake-stackoverflow-mcp", version: "1.0.0" },
        },
      });
      return;
    }
    if (method === "tools/list") {
      jsonResponse(res, 200, {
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
      });
      return;
    }
    if (method === "tools/call") {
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
        jsonResponse(res, 200, {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: JSON.stringify(posts) }] },
        });
        return;
      }
    }
    jsonResponse(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
  });
  const baseUrl = await listen(server);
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

test("stateless GitHub device start and poll return the token to the browser and store nothing", async () => {
  const oauth = await startFakeGithubOauth();
  const vaultRoot = await mkdtemp(join(tmpdir(), "web-sample-stateless-device-"));
  const vaultDir = join(vaultRoot, "vault");
  const handler = createHostedStatelessJudgeHandler({
    origin,
    env: { ...githubEnv(oauth.baseUrl, "http://127.0.0.1:9"), HOSTED_JUDGE_VAULT_DIR: vaultDir },
  });
  try {
    const start = await handler(request("POST", "/api/judge/github/device/start", { contentType: null }));
    assert.equal(start.status, 200);
    assert.deepEqual(await jsonBody(start), {
      device_code: "device-code-1",
      user_code: "CODE-1",
      verification_uri: "https://github.com/login/device",
      interval: 5,
      expires_in: 900,
    });
    assert.equal(oauth.deviceCodeRequests.length, 1);
    assert.equal(oauth.deviceCodeRequests[0]?.get("scope"), "repo read:user offline_access");
    assert.ok((oauth.deviceCodeRequests[0]?.get("client_id") ?? "").length > 0);

    const pending = await handler(
      request("POST", "/api/judge/github/device/poll", {
        body: JSON.stringify({ device_code: "device-code-1" }),
      }),
    );
    assert.equal(pending.status, 200);
    assert.deepEqual(await jsonBody(pending), { status: "pending", intervalSeconds: 5 });
    assert.equal(oauth.tokenRequests[0]?.get("grant_type"), "urn:ietf:params:oauth:grant-type:device_code");
    assert.equal(oauth.tokenRequests[0]?.get("device_code"), "device-code-1");

    oauth.grant("device-code-1");
    const approved = await handler(
      request("POST", "/api/judge/github/device/poll", {
        body: JSON.stringify({ device_code: "device-code-1" }),
      }),
    );
    assert.equal(approved.status, 200);
    const tokenResult = await jsonBody(approved);
    assert.equal(tokenResult.status, "success");
    assert.equal(tokenResult.access_token, "github-token-device-code-1");
    assert.equal(tokenResult.refresh_token, "refresh-device-code-1");
    assert.equal(tokenResult.token_type, "bearer");

    // A second browser flow is independent: no flow state survives in the handler.
    const start2 = await handler(request("POST", "/api/judge/github/device/start", { contentType: null }));
    assert.equal((await jsonBody(start2)).device_code, "device-code-2");

    // The handler never creates a vault directory or any other persistent state.
    assert.equal(existsSync(vaultDir), false);
    assert.deepEqual(await readdir(vaultRoot), []);
  } finally {
    await oauth.stop();
    await rm(vaultRoot, { recursive: true, force: true });
  }
});

test("stateless GitHub repositories use the bearer token and never mix judges", async () => {
  const mcp = await startFakeGithubMcp();
  const vaultRoot = await mkdtemp(join(tmpdir(), "web-sample-stateless-repos-"));
  const handler = createHostedStatelessJudgeHandler({
    origin,
    env: { GITHUB_MCP_URL: `${mcp.baseUrl}/mcp`, HOSTED_JUDGE_VAULT_DIR: join(vaultRoot, "vault") },
  });
  try {
    const reposA = await handler(request("GET", "/api/judge/github/repos", { bearer: "token-a" }));
    assert.equal(reposA.status, 200);
    const bodyA = await jsonBody(reposA);
    assert.equal(bodyA.login, "judge-token-a");
    assert.equal(bodyA.repositories.length, 1);
    assert.equal(bodyA.repositories[0].name, "judge-token-a/alpha-repo");
    assert.equal(JSON.stringify(bodyA).includes("token-b"), false);

    const reposB = await handler(request("GET", "/api/judge/github/repos", { bearer: "token-b" }));
    assert.equal(reposB.status, 200);
    const bodyB = await jsonBody(reposB);
    assert.equal(bodyB.login, "judge-token-b");
    assert.equal(bodyB.repositories[0].name, "judge-token-b/alpha-repo");
    assert.equal(JSON.stringify(bodyB).includes("token-a"), false);

    // No per-user cache: repeating A's call uses A's token again and hits the MCP server again.
    const searchCallsBefore = mcp.calls.filter((call) => call.name === "search_repositories").length;
    const reposA2 = await handler(request("GET", "/api/judge/github/repos", { bearer: "token-a" }));
    assert.equal((await jsonBody(reposA2)).login, "judge-token-a");
    assert.equal(mcp.calls.filter((call) => call.name === "search_repositories").length, searchCallsBefore + 1);

    // Missing or malformed bearer tokens are rejected without touching the provider.
    const callsBefore = mcp.calls.length;
    for (const headers of [
      {},
      { authorization: "Basic abc" },
      { authorization: "Bearer " },
    ] as Array<Record<string, string>>) {
      const response = await handler(
        new Request(`${origin}/api/judge/github/repos`, { method: "GET", headers }),
      );
      assert.equal(response.status, 401);
      assert.deepEqual(await jsonBody(response), { error: "unauthorized" });
    }
    assert.equal(mcp.calls.length, callsBefore);

    // A provider-rejected bearer token is also 401 and never echoed back.
    const rejected = await handler(request("GET", "/api/judge/github/repos", { bearer: "bad-token" }));
    assert.equal(rejected.status, 401);
    const rejectedText = await rejected.text();
    assert.equal(rejectedText.includes("bad-token"), false);
    assert.equal(existsSync(join(vaultRoot, "vault")), false);
  } finally {
    await mcp.stop();
    await rm(vaultRoot, { recursive: true, force: true });
  }
});

test("stateless Stack Overflow search uses the bearer token and schema-derived args", async () => {
  const so = await startFakeStackOverflowMcp();
  const vaultRoot = await mkdtemp(join(tmpdir(), "web-sample-stateless-so-"));
  const handler = createHostedStatelessJudgeHandler({
    origin,
    env: { STACKOVERFLOW_MCP_URL: `${so.baseUrl}/`, HOSTED_JUDGE_VAULT_DIR: join(vaultRoot, "vault") },
  });
  try {
    const searchA = await handler(
      request("POST", "/api/judge/stackoverflow/search", {
        bearer: "so-token-a",
        body: JSON.stringify({ query: "typescript" }),
      }),
    );
    assert.equal(searchA.status, 200);
    const bodyA = await jsonBody(searchA);
    assert.equal(bodyA.posts.length, 10);
    for (const post of bodyA.posts) assert.ok(String(post.title).includes("so-token-a"));
    assert.equal(so.searchArgs.length, 1);
    assert.equal(so.searchArgs[0]?.token, "so-token-a");
    assert.equal(so.searchArgs[0]?.args.query, "typescript");
    assert.equal(so.searchArgs[0]?.args.order, "desc");
    assert.equal(so.searchArgs[0]?.args.limit, 10);

    const searchB = await handler(
      request("POST", "/api/judge/stackoverflow/search", {
        bearer: "so-token-b",
        body: JSON.stringify({ query: "javascript" }),
      }),
    );
    assert.equal(searchB.status, 200);
    const bodyB = await jsonBody(searchB);
    for (const post of bodyB.posts) assert.ok(String(post.title).includes("so-token-b"));
    assert.equal(JSON.stringify(bodyB).includes("so-token-a"), false);
    assert.equal(so.searchArgs[1]?.args.query, "javascript");

    // Missing, malformed and provider-rejected tokens are 401 without echoing the token.
    const missing = await handler(
      request("POST", "/api/judge/stackoverflow/search", { body: JSON.stringify({ query: "typescript" }) }),
    );
    assert.equal(missing.status, 401);
    assert.deepEqual(await jsonBody(missing), { error: "unauthorized" });

    const rejected = await handler(
      request("POST", "/api/judge/stackoverflow/search", {
        bearer: "bad-token",
        body: JSON.stringify({ query: "typescript" }),
      }),
    );
    assert.equal(rejected.status, 401);
    assert.equal((await rejected.text()).includes("bad-token"), false);
    assert.equal(existsSync(join(vaultRoot, "vault")), false);
  } finally {
    await so.stop();
    await rm(vaultRoot, { recursive: true, force: true });
  }
});

test("stateless handler enforces exact origin, methods and JSON request bodies", async () => {
  const mcp = await startFakeGithubMcp();
  const handler = createHostedStatelessJudgeHandler({
    origin,
    env: { GITHUB_MCP_URL: `${mcp.baseUrl}/mcp` },
  });
  try {
    // Requests outside the configured HTTPS origin are forbidden.
    for (const url of [
      `http://judges.example.test/api/judge/github/repos`,
      "https://other.example.test/api/judge/github/repos",
      "https://judges.example.test.evil.test/api/judge/github/repos",
    ]) {
      const forbidden = await handler(request("GET", "/api/judge/github/repos", { url, bearer: "token-a" }));
      assert.equal(forbidden.status, 403);
      assert.deepEqual(await jsonBody(forbidden), { error: "forbidden" });
    }

    // State-changing requests require the exact browser origin.
    for (const browserOrigin of [null, "null", "https://other.example.test"] as Array<string | null>) {
      const forbidden = await handler(
        request("POST", "/api/judge/github/device/start", { browserOrigin, contentType: null }),
      );
      assert.equal(forbidden.status, 403);
      assert.deepEqual(await jsonBody(forbidden), { error: "forbidden" });
    }

    // Device poll requires the exact browser origin too.
    const pollNoOrigin = await handler(
      request("POST", "/api/judge/github/device/poll", {
        browserOrigin: null,
        body: JSON.stringify({ device_code: "device-code-1" }),
      }),
    );
    assert.equal(pollNoOrigin.status, 403);

    // Unknown routes and unsupported methods are rejected with the right Allow header.
    const unknown = await handler(request("GET", "/api/judge/unknown"));
    assert.equal(unknown.status, 404);
    assert.deepEqual(await jsonBody(unknown), { error: "not_found" });

    const wrongMethod = await handler(request("PUT", "/api/judge/github/device/start"));
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "POST");
    assert.deepEqual(await jsonBody(wrongMethod), { error: "method_not_allowed" });

    const wrongGet = await handler(request("POST", "/api/judge/github/repos", { bearer: "token-a" }));
    assert.equal(wrongGet.status, 405);
    assert.equal(wrongGet.headers.get("allow"), "GET");

    // Poll rejects missing/wrong content type, malformed JSON and missing device_code.
    for (const contentType of [null, "text/plain"]) {
      const response = await handler(
        request("POST", "/api/judge/github/device/poll", {
          contentType,
          body: JSON.stringify({ device_code: "device-code-1" }),
        }),
      );
      assert.equal(response.status, 400);
    }
    const malformedPoll = await handler(
      request("POST", "/api/judge/github/device/poll", { body: "{not json" }),
    );
    assert.equal(malformedPoll.status, 400);
    const missingDeviceCode = await handler(
      request("POST", "/api/judge/github/device/poll", { body: JSON.stringify({}) }),
    );
    assert.equal(missingDeviceCode.status, 400);

    // Stack Overflow search rejects missing/wrong content type, malformed JSON and missing query.
    for (const contentType of [null, "text/plain"]) {
      const response = await handler(
        request("POST", "/api/judge/stackoverflow/search", {
          bearer: "so-token-a",
          contentType,
          body: JSON.stringify({ query: "typescript" }),
        }),
      );
      assert.equal(response.status, 400);
    }
    const malformedSearch = await handler(
      request("POST", "/api/judge/stackoverflow/search", { bearer: "so-token-a", body: "{" }),
    );
    assert.equal(malformedSearch.status, 400);
    const missingQuery = await handler(
      request("POST", "/api/judge/stackoverflow/search", { bearer: "so-token-a", body: JSON.stringify({}) }),
    );
    assert.equal(missingQuery.status, 400);
  } finally {
    await mcp.stop();
  }
});

test("stateless handler creates no vault directory across sequential provider calls", async () => {
  const mcp = await startFakeGithubMcp();
  const so = await startFakeStackOverflowMcp();
  const vaultRoot = await mkdtemp(join(tmpdir(), "web-sample-stateless-empty-"));
  const vaultDir = join(vaultRoot, "vault");
  const handler = createHostedStatelessJudgeHandler({
    origin,
    env: {
      GITHUB_MCP_URL: `${mcp.baseUrl}/mcp`,
      STACKOVERFLOW_MCP_URL: `${so.baseUrl}/`,
      HOSTED_JUDGE_VAULT_DIR: vaultDir,
    },
  });
  try {
    const a = await handler(request("GET", "/api/judge/github/repos", { bearer: "judge-a-token" }));
    const b = await handler(request("GET", "/api/judge/github/repos", { bearer: "judge-b-token" }));
    const c = await handler(
      request("POST", "/api/judge/stackoverflow/search", {
        bearer: "judge-c-token",
        body: JSON.stringify({ query: "mcp" }),
      }),
    );
    assert.equal((await jsonBody(a)).login, "judge-judge-a-token");
    assert.equal((await jsonBody(b)).login, "judge-judge-b-token");
    assert.ok((await jsonBody(c)).posts.every((post: Record<string, unknown>) =>
      String(post.title).includes("judge-c-token")));
    assert.equal(existsSync(vaultDir), false);
    assert.deepEqual(await readdir(vaultRoot), []);
    const rejected = await handler(request("GET", "/api/judge/github/repos", { bearer: "bad-token" }));
    assert.equal(rejected.status, 401);
    assert.deepEqual(await jsonBody(rejected), { error: "provider_unauthorized" });
    assert.equal(existsSync(vaultDir), false);
    assert.deepEqual(await readdir(vaultRoot), []);
  } finally {
    await mcp.stop();
    await so.stop();
    await rm(vaultRoot, { recursive: true, force: true });
  }
});

test("Vercel entrypoint delegates /api/judge/* requests to the stateless handler", async () => {
  const mcp = await startFakeGithubMcp();
  const previous = {
    origin: process.env.HOSTED_JUDGE_ORIGIN,
    mcp: process.env.GITHUB_MCP_URL,
  };
  process.env.HOSTED_JUDGE_ORIGIN = origin;
  process.env.GITHUB_MCP_URL = `${mcp.baseUrl}/mcp`;
  try {
    const response = await vercelJudge.fetch(
      new Request(`${origin}/api/judge/github/repos`, {
        method: "GET",
        headers: { authorization: "Bearer vercel-token" },
      }),
    );
    assert.equal(response.status, 200);
    const body = (await response.json()) as Record<string, any>;
    assert.equal(body.login, "judge-vercel-token");
    assert.equal(body.repositories[0].name, "judge-vercel-token/alpha-repo");
  } finally {
    if (previous.origin === undefined) delete process.env.HOSTED_JUDGE_ORIGIN;
    else process.env.HOSTED_JUDGE_ORIGIN = previous.origin;
    if (previous.mcp === undefined) delete process.env.GITHUB_MCP_URL;
    else process.env.GITHUB_MCP_URL = previous.mcp;
    await mcp.stop();
  }
});
