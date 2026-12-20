import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHostedStatelessUserHandler } from "../src/hosted/stateless.ts";
import { freePort } from "../scripts/fixtures.ts";

const origin = "https://users.example.test";
const DAILY = "hf://papers/daily/latest";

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

function request(method: string, path: string, options: { url?: string; body?: string } = {}): Request {
  return new Request(options.url ?? `${origin}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: options.body,
  });
}

async function jsonBody(response: Response): Promise<Record<string, any>> {
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  return JSON.parse(await response.text()) as Record<string, any>;
}

const PAPERS = [
  {
    type: "paper",
    name: "2612.10001",
    path: "2612.10001",
    title: "Top paper number 1 about MCP",
    description: "Summary of top paper number 1.",
    upvotes: 9,
    url: "https://huggingface.co/papers/2612.10001",
  },
  {
    type: "paper",
    name: "2612.10002",
    path: "2612.10002",
    title: "Top paper number 2 about MCP",
    description: "Summary of top paper number 2.",
    upvotes: 8,
    url: "https://huggingface.co/papers/2612.10002",
  },
  {
    type: "paper",
    name: "2612.10003",
    path: "2612.10003",
    title: "Top paper number 3 about MCP",
    description: "",
    upvotes: 7,
    url: "https://huggingface.co/papers/2612.10003",
  },
];

interface FakeHuggingFaceServer {
  baseUrl: string;
  calls: Array<{ name: string; arguments: Record<string, unknown> }>;
  initializations: number;
  stop: () => Promise<void>;
}

async function startFakeHuggingFaceServer(): Promise<FakeHuggingFaceServer> {
  const calls: FakeHuggingFaceServer["calls"] = [];
  const sessionId = "hf-test-session-id";
  let initializations = 0;
  let baseUrl = "";
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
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
    const message = JSON.parse((await readBody(req)).toString("utf8")) as Record<string, unknown>;
    const method = String(message.method ?? "");
    if (method !== "initialize" && req.headers["mcp-session-id"] !== sessionId) {
      jsonResponse(res, 400, {
        jsonrpc: "2.0",
        id: message.id ?? null,
        error: { code: -32600, message: "Session ID required" },
      });
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(message, "id")) {
      res.writeHead(202);
      res.end();
      return;
    }
    const id = message.id;
    let payload: Record<string, unknown>;
    if (method === "initialize") {
      initializations++;
      payload = {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "co.huggingface/mcp", version: "0.5.8" },
        },
      };
    } else if (method === "tools/list") {
      payload = {
        jsonrpc: "2.0",
        id,
        result: {
          tools: [
            {
              name: "hf_fs",
              description: "Browse Hugging Face Hub URIs such as hf://papers/daily/latest.",
              inputSchema: {
                type: "object",
                properties: {
                  operations: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: { cmd: { type: "string" }, args: { type: "array", items: { type: "string" } } },
                    },
                  },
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
      calls.push({ name, arguments: args });
      const operations = Array.isArray(args.operations) ? (args.operations as Array<Record<string, unknown>>) : [];
      const first = operations[0] ?? {};
      const operationArgs = Array.isArray(first.args) ? first.args.map(String) : [];
      const uri = operationArgs[0] ?? "";
      const entries = uri === DAILY ? PAPERS : [];
      payload = {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: `## Operation 1\n\n# hf_fs ls\n\nURI: \`${uri}\`` }],
          structuredContent: {
            results: [{ index: 0, status: "success", result: { uri, op: "ls", entries } }],
          },
        },
      };
    } else {
      payload = { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${String(method)}` } };
    }
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (method === "initialize") headers["mcp-session-id"] = sessionId;
    res.writeHead(200, headers);
    res.end(JSON.stringify(payload));
  });
  baseUrl = await listen(server);
  return {
    baseUrl,
    calls,
    get initializations() {
      return initializations;
    },
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const TRENDS = [
  { topic: "trend-01", displayName: "Trend 01", link: "https://bsky.app/feed/trend-01", postCount: 1000 },
  { topic: "trend-02", displayName: "Trend 02", link: "", postCount: null },
  { topic: "trend-03", displayName: "Trend 03", link: "https://bsky.app/feed/trend-03", postCount: 998 },
];

interface FakeBlueskyServer {
  baseUrl: string;
  calls: Array<{ name: string; arguments: Record<string, unknown> }>;
  stop: () => Promise<void>;
}

async function startFakeBlueskyServer(): Promise<FakeBlueskyServer> {
  const calls: FakeBlueskyServer["calls"] = [];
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
          serverInfo: { name: "fake-bluesky-mcp", version: "1.0.0" },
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
              name: "bsky_get_trending",
              description: "Fetch the current real-time trending topics on Bluesky",
              inputSchema: { type: "object", properties: { limit: { type: "integer", default: 10 } } },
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
      calls.push({ name, arguments: args });
      jsonResponse(res, 200, {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify({ trends: TRENDS }) }] },
      });
      return;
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

interface FakeHackerNewsServer {
  baseUrl: string;
  calls: Array<{ name: string; arguments: Record<string, unknown> }>;
  stop: () => Promise<void>;
}

const HN_STORIES = [
  {
    rank: 1,
    id: 101,
    type: "story",
    title: "Story one on Hacker News",
    url: "https://example.test/story-one",
    score: 131,
    by: "alice",
    descendants: 28,
  },
  {
    rank: 2,
    id: 102,
    type: "story",
    title: "Ask HN: Story two without a link",
    score: 7,
    by: "bob",
  },
  {
    rank: 3,
    id: 103,
    type: "story",
    title: "Story three with only a title",
  },
];

async function startFakeHackerNewsServer(): Promise<FakeHackerNewsServer> {
  const calls: FakeHackerNewsServer["calls"] = [];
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
          serverInfo: { name: "fake-hackernews-mcp", version: "1.0.0" },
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
              name: "hn_get_stories",
              description: "Fetch stories from an HN feed (top, new, best, ask, show, jobs)",
              inputSchema: {
                type: "object",
                properties: {
                  feed: { type: "string", enum: ["top", "new", "best", "ask", "show", "jobs"] },
                  count: { type: "integer", default: 30 },
                },
                required: ["feed"],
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
      calls.push({ name, arguments: args });
      jsonResponse(res, 200, {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: "## top stories" }],
          structuredContent: { stories: HN_STORIES, feed: "top", total: 3, offset: 0 },
        },
      });
      return;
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

test("hosted papers endpoint loads public Hugging Face papers per request without server state", async () => {
  const hf = await startFakeHuggingFaceServer();
  const vaultRoot = await mkdtemp(join(tmpdir(), "web-sample-hosted-papers-"));
  const vaultDir = join(vaultRoot, "vault");
  const secret = "papers-secret-env-value";
  const handler = createHostedStatelessUserHandler({
    origin,
    env: { HF_MCP_URL: `${hf.baseUrl}/mcp`, HOSTED_USER_VAULT_DIR: vaultDir, PUBLIC_FEED_SECRET: secret },
  });
  try {
    const response = await handler(request("GET", "/api/user/papers"));
    assert.equal(response.status, 200);
    const body = await jsonBody(response);
    assert.deepEqual(body, {
      papers: [
        {
          title: "Top paper number 1 about MCP",
          url: "https://huggingface.co/papers/2612.10001",
          summary: "Summary of top paper number 1.",
        },
        {
          title: "Top paper number 2 about MCP",
          url: "https://huggingface.co/papers/2612.10002",
          summary: "Summary of top paper number 2.",
        },
        {
          title: "Top paper number 3 about MCP",
          url: "https://huggingface.co/papers/2612.10003",
        },
      ],
    });
    const text = JSON.stringify(body);
    assert.equal(text.includes(secret), false);
    assert.equal(text.includes("upvotes"), false);
    assert.equal(text.includes("2612.10001\",\"upvotes"), false);
    assert.equal(hf.calls.length, 1);
    assert.equal(hf.calls[0]?.name, "hf_fs");
    assert.deepEqual(hf.calls[0]?.arguments, {
      operations: [{ cmd: "ls", args: [DAILY, "--limit", "3"] }],
    });

    // A second request opens a fresh anonymous connection: nothing is cached server-side.
    const second = await handler(request("GET", "/api/user/papers"));
    assert.equal(second.status, 200);
    await second.text();
    assert.equal(hf.initializations, 2);
    assert.equal(hf.calls.length, 2);

    assert.equal(existsSync(vaultDir), false);
    assert.deepEqual(await readdir(vaultRoot), []);
  } finally {
    await hf.stop();
    await rm(vaultRoot, { recursive: true, force: true });
  }
});

test("hosted bluesky endpoint loads public trends per request without server state", async () => {
  const bluesky = await startFakeBlueskyServer();
  const vaultRoot = await mkdtemp(join(tmpdir(), "web-sample-hosted-bluesky-"));
  const vaultDir = join(vaultRoot, "vault");
  const handler = createHostedStatelessUserHandler({
    origin,
    env: { BLUESKY_MCP_URL: `${bluesky.baseUrl}/mcp`, HOSTED_USER_VAULT_DIR: vaultDir },
  });
  try {
    const response = await handler(request("GET", "/api/user/bluesky"));
    assert.equal(response.status, 200);
    const body = await jsonBody(response);
    assert.deepEqual(body, {
      trends: [
        { title: "Trend 01", link: "https://bsky.app/feed/trend-01", postCount: 1000 },
        { title: "Trend 02" },
        { title: "Trend 03", link: "https://bsky.app/feed/trend-03", postCount: 998 },
      ],
    });
    assert.equal(bluesky.calls.length, 1);
    assert.equal(bluesky.calls[0]?.name, "bsky_get_trending");
    assert.equal(bluesky.calls[0]?.arguments.limit, 10);

    const second = await handler(request("GET", "/api/user/bluesky"));
    assert.equal(second.status, 200);
    await second.text();
    assert.equal(bluesky.calls.length, 2);

    assert.equal(existsSync(vaultDir), false);
    assert.deepEqual(await readdir(vaultRoot), []);
  } finally {
    await bluesky.stop();
    await rm(vaultRoot, { recursive: true, force: true });
  }
});

test("hosted hackernews endpoint loads public top stories per request without server state", async () => {
  const hn = await startFakeHackerNewsServer();
  const vaultRoot = await mkdtemp(join(tmpdir(), "web-sample-hosted-hn-"));
  const vaultDir = join(vaultRoot, "vault");
  const secret = "hackernews-secret-env-value";
  const handler = createHostedStatelessUserHandler({
    origin,
    env: { HN_MCP_URL: `${hn.baseUrl}/mcp`, HOSTED_USER_VAULT_DIR: vaultDir, PUBLIC_FEED_SECRET: secret },
  });
  try {
    const response = await handler(request("GET", "/api/user/hackernews"));
    assert.equal(response.status, 200);
    const body = await jsonBody(response);
    assert.deepEqual(body, {
      stories: [
        {
          title: "Story one on Hacker News",
          url: "https://example.test/story-one",
          points: 131,
          comments: 28,
          author: "alice",
        },
        {
          title: "Ask HN: Story two without a link",
          url: "https://news.ycombinator.com/item?id=102",
          points: 7,
          author: "bob",
        },
        {
          title: "Story three with only a title",
          url: "https://news.ycombinator.com/item?id=103",
        },
      ],
    });
    const text = JSON.stringify(body);
    assert.equal(text.includes(secret), false);
    assert.equal(text.includes("descendants"), false);
    assert.equal(text.includes("score"), false);
    assert.equal(hn.calls.length, 1);
    assert.equal(hn.calls[0]?.name, "hn_get_stories");
    assert.deepEqual(hn.calls[0]?.arguments, { feed: "top", count: 10 });

    // A second request opens a fresh anonymous connection: nothing is cached server-side.
    const second = await handler(request("GET", "/api/user/hackernews"));
    assert.equal(second.status, 200);
    await second.text();
    assert.equal(hn.calls.length, 2);

    assert.equal(existsSync(vaultDir), false);
    assert.deepEqual(await readdir(vaultRoot), []);
  } finally {
    await hn.stop();
    await rm(vaultRoot, { recursive: true, force: true });
  }
});

test("hosted public feed endpoints return 502 JSON when providers fail", async () => {
  const deadPort = await freePort();
  const handler = createHostedStatelessUserHandler({
    origin,
    env: {
      HF_MCP_URL: `http://127.0.0.1:${deadPort}/mcp`,
      BLUESKY_MCP_URL: `http://127.0.0.1:${deadPort}/mcp`,
      HN_MCP_URL: `http://127.0.0.1:${deadPort}/mcp`,
    },
  });
  for (const [path, error] of [
    ["/api/user/papers", "papers_unavailable"],
    ["/api/user/bluesky", "bluesky_unavailable"],
    ["/api/user/hackernews", "hackernews_unavailable"],
  ] as const) {
    const response = await handler(request("GET", path));
    assert.equal(response.status, 502, path);
    assert.deepEqual(await jsonBody(response), { error });
  }
});

test("hosted public feed endpoints enforce GET with 405 and Allow", async () => {
  const handler = createHostedStatelessUserHandler({ origin, env: {} });
  for (const path of ["/api/user/papers", "/api/user/bluesky", "/api/user/hackernews"]) {
    for (const method of ["POST", "PUT", "DELETE"]) {
      const response = await handler(request(method, path, { body: method === "POST" ? "{}" : undefined }));
      assert.equal(response.status, 405, `${method} ${path}`);
      assert.equal(response.headers.get("allow"), "GET");
      assert.deepEqual(await jsonBody(response), { error: "method_not_allowed" });
    }
  }
});

test("hosted stateless handler no longer serves Stack Overflow routes", async () => {
  const handler = createHostedStatelessUserHandler({ origin, env: {} });
  for (const [method, path] of [
    ["POST", "/api/user/stackoverflow/search"],
    ["POST", "/api/user/stackoverflow/signin/start"],
    ["POST", "/api/user/stackoverflow/token"],
  ] as const) {
    const response = await handler(request(method, path, { body: method === "POST" ? "{}" : undefined }));
    assert.equal(response.status, 404, `${method} ${path}`);
    assert.deepEqual(await jsonBody(response), { error: "not_found" });
  }
});
