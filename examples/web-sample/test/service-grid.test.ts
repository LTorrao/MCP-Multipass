import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenVault } from "../../../packages/token-vault/src/index.ts";
import { freePort, startSpawnedServer, webSampleServerPath } from "../scripts/fixtures.ts";

const STACKOVERFLOW_TOKEN = "stackoverflow-test-access-token";

interface WebSample {
  baseUrl: string;
  stop: () => Promise<void>;
  stdout: () => string;
  stderr: () => string;
}

interface FakeMcpServer {
  baseUrl: string;
  seenToolArgs: Record<string, unknown>[];
  stop: () => Promise<void>;
}

function jsonResult(id: unknown, value: unknown): Record<string, unknown> {
  return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(value) }] } };
}

// Shared Streamable-HTTP MCP plumbing for the fake servers below.
async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

function respond(res: ServerResponse, status: number, payload: Record<string, unknown>): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

interface FakeMcpOptions {
  /** MCP endpoint path. Stack Overflow serves MCP at the origin root, Bluesky at /mcp. */
  path: string;
  /** WWW-Authenticate header returned on unauthenticated calls. */
  wwwAuthenticate: string;
  /** When false, the well-known RFC 9728 metadata endpoints return 404 (Stack Overflow). */
  wellKnownMetadata: boolean;
  tools: Array<{ name: string; inputSchema: Record<string, unknown> }>;
  onToolCall: (name: string, args: Record<string, unknown>) => Record<string, unknown>;
  /** When null, the fake serves tools anonymously (the hosted Bluesky server allows anonymous reads). */
  bearerToken: string | null;
}

async function startFakeMcpServer(options: FakeMcpOptions): Promise<FakeMcpServer> {
  const seenToolArgs: Record<string, unknown>[] = [];
  let baseUrl = "";
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      respond(res, 200, { status: "ok", tools: options.tools.map((tool) => tool.name) });
      return;
    }
    if (options.wellKnownMetadata && req.method === "GET" && url.pathname === `/.well-known/oauth-protected-resource${options.path}`) {
      respond(res, 200, {
        resource: `${baseUrl}${options.path}`,
        authorization_servers: [baseUrl],
        scopes_supported: ["mcp:read"],
      });
      return;
    }
    if (url.pathname !== options.path) {
      respond(res, 404, { error: "not_found" });
      return;
    }
    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json", allow: "POST, DELETE" });
      respond(res, 405, { error: "method_not_allowed" });
      return;
    }
    const authorization = req.headers.authorization;
    const token =
      typeof authorization === "string" && authorization.startsWith("Bearer ")
        ? authorization.slice("Bearer ".length)
        : "";
    if (options.bearerToken !== null && token !== options.bearerToken) {
      res.writeHead(401, { "content-type": "application/json", "www-authenticate": options.wwwAuthenticate });
      respond(res, 401, { error: "unauthorized" });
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
    let payload: Record<string, unknown>;
    if (method === "initialize") {
      payload = {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: `fake-${options.path}`, version: "1.0.0" },
        },
      };
    } else if (method === "tools/list") {
      payload = { jsonrpc: "2.0", id, result: { tools: options.tools } };
    } else if (method === "tools/call") {
      const params = (message.params ?? {}) as Record<string, unknown>;
      const name = String(params.name ?? "");
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      seenToolArgs.push({ name, ...args });
      payload = jsonResult(id, options.onToolCall(name, args));
    } else {
      payload = { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${String(method)}` } };
    }
    respond(res, 200, payload);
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
    seenToolArgs,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const BLUESKY_TRENDS = Array.from({ length: 12 }, (_, index) => {
  const number = String(index + 1).padStart(2, "0");
  return {
    topic: `trend-${number}`,
    displayName: `Trend ${number}`,
    description: `Description for trend ${number}`,
    link: `https://bsky.app/feed/trend-${number}`,
    // Descending volume: Trend 01 has the most posts.
    postCount: 1000 - index,
    status: "trending",
  };
});

const STACKOVERFLOW_POSTS = Array.from({ length: 12 }, (_, index) => {
  const number = String(index + 1).padStart(2, "0");
  return {
    question_id: 1000 + index,
    title: `Stack Overflow question ${number}`,
    url: `https://stackoverflow.com/questions/${1000 + index}`,
    // Descending recency: question 01 received the most recent comment.
    last_activity_date: `2026-12-18T11:${number}:00Z`,
    excerpt: `Excerpt for question ${number}`,
  };
});

async function startFakeBlueskyServer(): Promise<FakeMcpServer & { seenTrendingArgs: Record<string, unknown>[] }> {
  const fake = await startFakeMcpServer({
    path: "/mcp",
    wwwAuthenticate: "Bearer",
    wellKnownMetadata: false,
    bearerToken: null,
    tools: [
      {
        name: "bsky_get_trending",
        description: "Fetch the current real-time trending topics on Bluesky",
        inputSchema: { type: "object", properties: { limit: { type: "integer", default: 10 } } },
      },
    ],
    onToolCall: (name, args) => (name === "bsky_get_trending" ? { trends: BLUESKY_TRENDS } : {}),
  });
  return { ...fake, seenTrendingArgs: fake.seenToolArgs };
}

async function startFakeStackOverflowServer(): Promise<FakeMcpServer & { seenSearchArgs: Record<string, unknown>[] }> {
  const fake = await startFakeMcpServer({
    // Stack Overflow serves MCP at the origin root and publishes no well-known metadata.
    path: "/",
    wwwAuthenticate: "Bearer",
    wellKnownMetadata: false,
    bearerToken: STACKOVERFLOW_TOKEN,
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
    onToolCall: (name) => (name === "so_search" ? STACKOVERFLOW_POSTS : {}),
  });
  return { ...fake, seenSearchArgs: fake.seenToolArgs };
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
    ...env,
  });
}

async function seedTokens(vaultDir: string, connectionId: string, accessToken: string): Promise<TokenVault> {
  const vault = new TokenVault({
    keyFilePath: join(vaultDir, "vault.key"),
    vaultFilePath: join(vaultDir, "vault.json"),
  });
  await vault.setTokens(connectionId, {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: 3600,
    refresh_token: `${connectionId}-test-refresh-token`,
  });
  return vault;
}

test("home hero says Daily things over MCP and the four service boxes sit in a 4x1 row under the site logo", async () => {
  const bluesky = await startFakeBlueskyServer();
  const stackoverflow = await startFakeStackOverflowServer();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-grid-"));
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, {
      BLUESKY_MCP_URL: `${bluesky.baseUrl}/mcp`,
      STACKOVERFLOW_MCP_URL: `${stackoverflow.baseUrl}/`,
    });
    const response = await fetch(`${sample.baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Daily things over MCP/);
    assert.match(
      html,
      /This page is ordinary software loading live data over MCP from Hugging Face, GitHub, Bluesky and Stack Overflow\./,
    );
    assert.doesNotMatch(html, /Daily papers over MCP/);
    assert.match(html, /service-grid/);
    assert.match(html, /id="huggingface-section"/);
    assert.match(html, /id="github-section"/);
    assert.match(html, /id="bluesky-section"/);
    assert.match(html, /id="stackoverflow-section"/);
    // Exactly four boxes: Gmail, Mastodon and Notion stay off the home page.
    assert.doesNotMatch(html, /id="gmail-section"/);
    assert.doesNotMatch(html, /id="mastodon-section"/);
    assert.doesNotMatch(html, /id="notion-section"/);
    assert.equal([...html.matchAll(/<section class="[^"]*-section"/g)].length, 4);
    // The header shows the Multipass icon left of the site title and as favicon.
    assert.match(html, /<link rel="icon" href="\/icon\.png" type="image\/png" \/>/);
    assert.match(
      html,
      /<a class="site-title" href="\/"><img class="site-logo" src="\/icon\.png" alt="" width="40" height="40" \/>MCP Multipass Blog<\/a>/,
    );
    const iconResponse = await fetch(`${sample.baseUrl}/icon.png`);
    assert.equal(iconResponse.status, 200);
    assert.equal(iconResponse.headers.get("content-type"), "image/png");
    const iconBytes = new Uint8Array(await iconResponse.arrayBuffer());
    assert.equal(iconBytes.length > 0, true);
    assert.equal(iconBytes[0], 0x89);
    assert.equal(iconBytes[1], 0x50);
  } finally {
    await sample?.stop();
    await bluesky.stop();
    await stackoverflow.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

const NOTION_PAGES = Array.from({ length: 12 }, (_, index) => {
  const number = String(index + 1).padStart(2, "0");
  return {
    type: index % 2 === 0 ? "page" : "database",
    title: `Project ${number}`,
    url: `https://notion.so/project-${number}`,
  };
});

async function startFakeNotionServer(): Promise<FakeMcpServer & { seenListArgs: Record<string, unknown>[] }> {
  const fake = await startFakeMcpServer({
    path: "/mcp",
    wwwAuthenticate: "Bearer",
    wellKnownMetadata: true,
    bearerToken: "notion-test-access-token",
    tools: [
      {
        name: "notion-list-pages",
        description: "List pages and databases from the user's sidebar",
        inputSchema: {
          type: "object",
          properties: { source: { type: "string" }, limit: { type: "integer" } },
        },
      },
    ],
    onToolCall: (name, args) => (name === "notion-list-pages" ? { results: NOTION_PAGES } : {}),
  });
  return { ...fake, seenListArgs: fake.seenToolArgs };
}

test("the Bluesky box shows the top 10 trending topics with no sign-in", async () => {
  const bluesky = await startFakeBlueskyServer();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-bluesky-"));
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, { BLUESKY_MCP_URL: `${bluesky.baseUrl}/mcp` });
    const response = await fetch(`${sample.baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Trending topics on Bluesky/);
    // The listing is capped at 10 trends even when the server returns more.
    const trendItems = [...html.matchAll(/trend-item/g)].length;
    assert.equal(trendItems, 10);
    assert.match(html, /Trend 01/);
    assert.doesNotMatch(html, /Trend 11/);
    assert.doesNotMatch(html, /Trend 12/);
    // Anonymous read access: no sign-in or sign-out control at all.
    assert.doesNotMatch(html, /bluesky-signin/);
    assert.doesNotMatch(html, /bluesky-signout/);
    assert.equal(bluesky.seenTrendingArgs.length, 1);
    assert.equal(bluesky.seenTrendingArgs[0]?.limit, 10);
  } finally {
    await sample?.stop();
    await bluesky.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("a connected Notion adds no box to the home page", async () => {
  const notion = await startFakeNotionServer();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-notion-"));
  await seedTokens(vaultDir, "notion", "notion-test-access-token");
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, { NOTION_MCP_URL: `${notion.baseUrl}/mcp` });
    const response = await fetch(`${sample.baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.doesNotMatch(html, /notion-section/);
    assert.doesNotMatch(html, /Your recent Notion projects/);
    assert.doesNotMatch(html, /notion-signout/);
    assert.doesNotMatch(html, /notion-signin/);
    assert.doesNotMatch(html, /notion-item/);
    assert.equal(html.includes("notion-test-access-token"), false);
    assert.equal(notion.seenListArgs.length, 0);
  } finally {
    await sample?.stop();
    await notion.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("connected Stack Overflow shows the 10 most recently active posts with sign out", async () => {
  const stackoverflow = await startFakeStackOverflowServer();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-stackoverflow-"));
  await seedTokens(vaultDir, "stackoverflow", STACKOVERFLOW_TOKEN);
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, { STACKOVERFLOW_MCP_URL: `${stackoverflow.baseUrl}/` });
    const response = await fetch(`${sample.baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Stack Overflow/);
    const postItems = [...html.matchAll(/stack-item/g)].length;
    assert.equal(postItems, 10);
    assert.match(html, /Stack Overflow question 01/);
    assert.doesNotMatch(html, /Stack Overflow question 11/);
    assert.doesNotMatch(html, /Stack Overflow question 12/);
    assert.match(html, /stackoverflow-signout/);
    assert.equal(stackoverflow.seenSearchArgs.length, 1);
    assert.equal(stackoverflow.seenSearchArgs[0]?.limit, 10);
  } finally {
    await sample?.stop();
    await stackoverflow.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("signed-out home shows a Stack Overflow sign-in control instead of posts", async () => {
  const stackoverflow = await startFakeStackOverflowServer();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-stackoverflow-out-"));
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, { STACKOVERFLOW_MCP_URL: `${stackoverflow.baseUrl}/` });
    const response = await fetch(`${sample.baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Sign in with Stack Overflow/);
    assert.match(html, /stackoverflow-signin/);
    assert.doesNotMatch(html, /stack-item/);
  } finally {
    await sample?.stop();
    await stackoverflow.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});
