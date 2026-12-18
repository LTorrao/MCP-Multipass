import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenVault } from "../../../packages/token-vault/src/index.ts";
import { freePort, startSpawnedServer, webSampleServerPath } from "../scripts/fixtures.ts";

const TELEGRAM_TOKEN = "telegram-test-access-token";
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
  /** MCP endpoint path. Stack Overflow serves MCP at the origin root, Telegram at /mcp. */
  path: string;
  /** WWW-Authenticate header returned on unauthenticated calls. */
  wwwAuthenticate: string;
  /** When false, the well-known RFC 9728 metadata endpoints return 404 (Stack Overflow). */
  wellKnownMetadata: boolean;
  tools: Array<{ name: string; inputSchema: Record<string, unknown> }>;
  onToolCall: (name: string, args: Record<string, unknown>) => Record<string, unknown>;
  bearerToken: string;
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
    if (token !== options.bearerToken) {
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

const TELEGRAM_CHATS = Array.from({ length: 12 }, (_, index) => {
  const number = String(index + 1).padStart(2, "0");
  return {
    id: `chat-${number}`,
    title: `Chat ${number}`,
    // Descending recency: Chat 01 is the most recent.
    lastMessage: `Last message in chat ${number}`,
    lastMessageAt: `2026-12-18T10:${number}:00Z`,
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

async function startFakeTelegramServer(): Promise<FakeMcpServer & { seenChatsArgs: Record<string, unknown>[] }> {
  const fake = await startFakeMcpServer({
    path: "/mcp",
    wwwAuthenticate: `Bearer resource_metadata="PLACEHOLDER"`,
    wellKnownMetadata: true,
    bearerToken: TELEGRAM_TOKEN,
    tools: [
      {
        name: "telegram-list-chats",
        description: "List chats",
        inputSchema: { type: "object", properties: { limit: { type: "number" } } },
      },
    ],
    onToolCall: (name, args) => (name === "telegram-list-chats" ? { chats: TELEGRAM_CHATS } : {}),
  });
  return { ...fake, seenChatsArgs: fake.seenToolArgs };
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

test("home hero says Daily things over MCP and the four service boxes sit in a 2x2 grid", async () => {
  const telegram = await startFakeTelegramServer();
  const stackoverflow = await startFakeStackOverflowServer();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-grid-"));
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, {
      TELEGRAM_MCP_URL: `${telegram.baseUrl}/mcp`,
      STACKOVERFLOW_MCP_URL: `${stackoverflow.baseUrl}/`,
    });
    const response = await fetch(`${sample.baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Daily things over MCP/);
    assert.match(
      html,
      /This page is ordinary software loading live data over MCP from Hugging Face, GitHub, Telegram and Stack Overflow/,
    );
    assert.doesNotMatch(html, /Daily papers over MCP/);
    assert.match(html, /service-grid/);
    assert.match(html, /id="huggingface-section"/);
    assert.match(html, /id="github-section"/);
    assert.match(html, /id="telegram-section"/);
    assert.match(html, /id="stackoverflow-section"/);
  } finally {
    await sample?.stop();
    await telegram.stop();
    await stackoverflow.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("connected Telegram shows the 10 most recent chats with sign out", async () => {
  const telegram = await startFakeTelegramServer();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-telegram-"));
  await seedTokens(vaultDir, "telegram", TELEGRAM_TOKEN);
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, { TELEGRAM_MCP_URL: `${telegram.baseUrl}/mcp` });
    const response = await fetch(`${sample.baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Your recent Telegram chats/);
    // The listing is capped at 10 chats even when the server returns more.
    const chatItems = [...html.matchAll(/chat-item/g)].length;
    assert.equal(chatItems, 10);
    assert.match(html, /Chat 01/);
    assert.doesNotMatch(html, /Chat 11/);
    assert.doesNotMatch(html, /Chat 12/);
    assert.match(html, /telegram-signout/);
    assert.equal(telegram.seenChatsArgs.length, 1);
    assert.equal(telegram.seenChatsArgs[0]?.limit, 10);
  } finally {
    await sample?.stop();
    await telegram.stop();
    await rm(vaultDir, { recursive: true, force: true });
  }
});

test("signed-out home shows a Telegram sign-in control instead of chats", async () => {
  const telegram = await startFakeTelegramServer();
  const vaultDir = await mkdtemp(join(tmpdir(), "web-sample-telegram-out-"));
  let sample: WebSample | null = null;
  try {
    sample = await startWebSample(vaultDir, { TELEGRAM_MCP_URL: `${telegram.baseUrl}/mcp` });
    const response = await fetch(`${sample.baseUrl}/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /Sign in with Telegram/);
    assert.match(html, /telegram-signin/);
    assert.doesNotMatch(html, /chat-item/);
  } finally {
    await sample?.stop();
    await telegram.stop();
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
