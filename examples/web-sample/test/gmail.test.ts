import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenVault } from "../../../packages/token-vault/src/index.ts";
import { freePort, startSpawnedServer, webSampleServerPath } from "../scripts/fixtures.ts";

const GMAIL_TOKEN = "gmail-test-access-token";

interface WebSample {
  baseUrl: string;
  stop: () => Promise<void>;
  stdout: () => string;
  stderr: () => string;
}

interface FakeGmailServer {
  baseUrl: string;
  seenTokens: string[];
  stop: () => Promise<void>;
}

interface FakeGmailServerOptions {
  acceptedToken?: string;
  failTools?: boolean;
  toolError?: string;
}

async function startFakeGmailMcpServer(options: FakeGmailServerOptions = {}): Promise<FakeGmailServer> {
  const acceptedToken = options.acceptedToken ?? GMAIL_TOKEN;
  const seenTokens: string[] = [];
  const messages = [
    {
      id: "msg-1",
      from: "alice@example.com",
      subject: "Welcome to Gmail",
      date: "2026-01-02",
      snippet: "First email snippet",
    },
    {
      id: "msg-2",
      from: "bob@example.com",
      subject: "Second message",
      date: "2026-01-03",
      snippet: "Second email snippet",
    },
  ];
  const bodies: Record<string, string> = {
    "msg-1": "Hello from the first email body.",
    "msg-2": "Body of the second message.",
  };
  let baseUrl = "";
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", tools: ["gmail_list_messages", "gmail_get_message"] }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/.well-known/oauth-protected-resource/mcp") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          resource: `${baseUrl}/mcp`,
          authorization_servers: [baseUrl],
          scopes_supported: ["https://www.googleapis.com/auth/gmail.readonly", "openid", "email"],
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
          serverInfo: { name: "fake-gmail-mcp", version: "1.0.0" },
        },
      };
    } else if (method === "tools/list") {
      payload = {
        jsonrpc: "2.0",
        id,
        result: {
          tools: [
            {
              name: "gmail_list_messages",
              description: "List Gmail messages",
              inputSchema: { type: "object", properties: {} },
            },
            {
              name: "gmail_get_message",
              description: "Get a Gmail message",
              inputSchema: {
                type: "object",
                properties: { id: { type: "string" } },
                required: ["id"],
              },
            },
          ],
        },
      };
    } else if (method === "tools/call") {
      if (options.failTools) {
        payload = { jsonrpc: "2.0", id, error: { code: -32000, message: options.toolError ?? "Gmail API unavailable" } };
      } else {
        const params = (message.params ?? {}) as Record<string, unknown>;
        const name = String(params.name ?? "");
        const args = (params.arguments ?? {}) as Record<string, unknown>;
        if (name === "gmail_list_messages") {
          payload = {
            jsonrpc: "2.0",
            id,
            result: { content: [{ type: "text", text: JSON.stringify(messages) }] },
          };
        } else if (name === "gmail_get_message") {
          const messageId = String(args.id ?? "");
          const summary = messages.find((candidate) => candidate.id === messageId);
          if (!summary) {
            payload = {
              jsonrpc: "2.0",
              id,
              result: { isError: true, content: [{ type: "text", text: `Unknown message: ${messageId}` }] },
            };
          } else {
            payload = {
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: JSON.stringify({ ...summary, body: bodies[messageId] ?? "" }) }],
              },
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
    // These tests exercise the local example servers (Gmail preset and blog).
    WEB_SAMPLE_START_LOCAL_SERVERS: "1",
    // Keep the existing Gmail assertions focused: nothing may auto-spawn the
    // real Mastodon MCP server on the default port during these tests.
    MASTODON_MCP_URL: "https://mastodon.invalid/mcp",
    HF_MCP_URL: "http://127.0.0.1:9/mcp",
    BLUESKY_MCP_URL: "http://127.0.0.1:9/mcp",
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

async function seedGmailTokens(vaultDir: string): Promise<TokenVault> {
  const vault = new TokenVault({
    keyFilePath: join(vaultDir, "vault.key"),
    vaultFilePath: join(vaultDir, "vault.json"),
  });
  await vault.setTokens("gmail", {
    access_token: GMAIL_TOKEN,
    token_type: "Bearer",
    expires_in: 3600,
    refresh_token: "gmail-test-refresh-token",
  });
  return vault;
}

test("/api/profiles reports the gmail profile configured from env and leaves the unconfigured home unchanged", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-gmail-profiles-"));
  const gmail = await startFakeGmailMcpServer();
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault-configured"), {
      GMAIL_CLIENT_ID: "test-google-client-id",
      GMAIL_CLIENT_SECRET: "test-google-client-secret",
      GMAIL_MCP_URL: `${gmail.baseUrl}/mcp`,
    });
    const configuredResponse = await fetch(`${web.baseUrl}/api/profiles`);
    assert.equal(configuredResponse.status, 200);
    const configured = (await configuredResponse.json()) as any;
    const configuredGmail = (configured.profiles as any[]).find((profile) => profile.id === "gmail");
    assert.ok(configuredGmail, "profiles should include a gmail entry");
    assert.equal(configuredGmail.label, "Gmail");
    assert.equal(configuredGmail.kind, "profile");
    assert.equal(configuredGmail.configured, true);
    await web.stop();
    web = null;

    web = await startWebSample(join(dir, "vault-unconfigured"));
    const unconfiguredResponse = await fetch(`${web.baseUrl}/api/profiles`);
    assert.equal(unconfiguredResponse.status, 200);
    const unconfigured = (await unconfiguredResponse.json()) as any;
    const unconfiguredGmail = (unconfigured.profiles as any[]).find((profile) => profile.id === "gmail");
    assert.ok(unconfiguredGmail, "profiles should include a gmail entry");
    assert.equal(unconfiguredGmail.configured, false);

    const home = await (await fetch(`${web.baseUrl}/`)).text();
    assert.doesNotMatch(home, /Sign in with Google/);
    assert.doesNotMatch(home, /gmail-section/);
    assert.match(home, /A blog without a backend/);
  } finally {
    if (web) await web.stop();
    await gmail.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("configured Gmail adds no box to the home page while keeping the local posts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-gmail-signedout-"));
  const gmail = await startFakeGmailMcpServer();
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"), {
      GMAIL_CLIENT_ID: "test-google-client-id",
      GMAIL_CLIENT_SECRET: "test-google-client-secret",
      GMAIL_MCP_URL: `${gmail.baseUrl}/mcp`,
    });
    const homeResponse = await fetch(`${web.baseUrl}/`);
    assert.equal(homeResponse.status, 200);
    const home = await homeResponse.text();
    assert.doesNotMatch(home, /Sign in with Google/);
    assert.doesNotMatch(home, /gmail-section/);
    assert.match(home, /A blog without a backend/);
    assert.equal(home.includes(GMAIL_TOKEN), false);
    assert.equal(gmail.seenTokens.length, 0);
  } finally {
    if (web) await web.stop();
    await gmail.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("connected Gmail keeps the home page and renders message pages, and disconnect clears tokens", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-gmail-inbox-"));
  const vaultDir = join(dir, "vault");
  const gmail = await startFakeGmailMcpServer();
  let web: WebSample | null = null;
  try {
    const vault = await seedGmailTokens(vaultDir);
    web = await startWebSample(vaultDir, {
      GMAIL_CLIENT_ID: "test-google-client-id",
      GMAIL_CLIENT_SECRET: "test-google-client-secret",
      GMAIL_MCP_URL: `${gmail.baseUrl}/mcp`,
    });

    const homeResponse = await fetch(`${web.baseUrl}/`);
    assert.equal(homeResponse.status, 200);
    const home = await homeResponse.text();
    assert.doesNotMatch(home, /Welcome to Gmail/);
    assert.doesNotMatch(home, /gmail-section/);
    assert.doesNotMatch(home, /Sign in with Google/);
    assert.match(home, /A blog without a backend/);
    assert.equal(home.includes(GMAIL_TOKEN), false);

    const messageResponse = await fetch(`${web.baseUrl}/mail/msg-1`);
    assert.equal(messageResponse.status, 200);
    const message = await messageResponse.text();
    assert.match(message, /Welcome to Gmail/);
    assert.match(message, /alice@example\.com/);
    assert.match(message, /Hello from the first email body\./);
    assert.equal(message.includes(GMAIL_TOKEN), false);

    const missingResponse = await fetch(`${web.baseUrl}/mail/does-not-exist`);
    assert.equal(missingResponse.status, 404);
    assert.equal((await missingResponse.text()).includes(GMAIL_TOKEN), false);

    const disconnected = await postJson(`${web.baseUrl}/api/disconnect`, {
      connection: "gmail",
      clearTokens: true,
    });
    assert.equal(disconnected.status, 200);
    assert.equal(await vault.getTokens("gmail"), null);

    const signedOutHome = await (await fetch(`${web.baseUrl}/`)).text();
    assert.doesNotMatch(signedOutHome, /Sign in with Google/);
    assert.doesNotMatch(signedOutHome, /Welcome to Gmail/);
  } finally {
    if (web) await web.stop();
    await gmail.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a rejected Gmail token is cleared when a message page fails to authenticate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-gmail-rejected-"));
  const vaultDir = join(dir, "vault");
  const gmail = await startFakeGmailMcpServer({ acceptedToken: "different-valid-token" });
  let web: WebSample | null = null;
  try {
    const vault = await seedGmailTokens(vaultDir);
    web = await startWebSample(vaultDir, {
      GMAIL_CLIENT_ID: "test-google-client-id",
      GMAIL_CLIENT_SECRET: "test-google-client-secret",
      GMAIL_MCP_URL: `${gmail.baseUrl}/mcp`,
    });

    const first = await fetch(`${web.baseUrl}/mail/msg-1`);
    const firstBody = await first.text();
    assert.equal(first.status, 404);
    assert.equal(firstBody.includes(GMAIL_TOKEN), false);
    assert.match(firstBody, /Gmail is not connected/);
    assert.equal(await vault.getTokens("gmail"), null);

    const second = await fetch(`${web.baseUrl}/mail/msg-1`);
    assert.equal(second.status, 404);
    const secondBody = await second.text();
    assert.equal(secondBody.includes(GMAIL_TOKEN), false);

    const home = await (await fetch(`${web.baseUrl}/`)).text();
    assert.doesNotMatch(home, /Sign in with Google/);
    assert.doesNotMatch(home, /Welcome to Gmail/);
    assert.equal(home.includes(GMAIL_TOKEN), false);
    assert.equal(gmail.seenTokens.length, 0);
  } finally {
    if (web) await web.stop();
    await gmail.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a Gmail tool failure renders a generic error page instead of crashing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-gmail-error-"));
  const vaultDir = join(dir, "vault");
  const gmail = await startFakeGmailMcpServer({ failTools: true });
  let web: WebSample | null = null;
  try {
    await seedGmailTokens(vaultDir);
    web = await startWebSample(vaultDir, {
      GMAIL_CLIENT_ID: "test-google-client-id",
      GMAIL_CLIENT_SECRET: "test-google-client-secret",
      GMAIL_MCP_URL: `${gmail.baseUrl}/mcp`,
    });
    const homeResponse = await fetch(`${web.baseUrl}/`);
    assert.equal(homeResponse.status, 200);
    const home = await homeResponse.text();
    assert.doesNotMatch(home, /gmail-section/);
    assert.doesNotMatch(home, /Welcome to Gmail/);
    assert.equal(home.includes(GMAIL_TOKEN), false);

    const failed = await fetch(`${web.baseUrl}/mail/msg-1`);
    assert.equal(failed.status, 502);
    const failedBody = await failed.text();
    assert.match(failedBody, /Gmail is unavailable/i);
    assert.doesNotMatch(failedBody, /Welcome to Gmail/);
    assert.equal(failedBody.includes(GMAIL_TOKEN), false);
  } finally {
    if (web) await web.stop();
    await gmail.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("Gmail error pages never reflect the request id or raw upstream error details", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-gmail-redact-"));
  const vaultDir = join(dir, "vault");
  const secretDetail = "refresh_token=super-secret-refresh-value client_secret=super-secret-client-value";
  const gmail = await startFakeGmailMcpServer({ failTools: true, toolError: `Gmail API unavailable: ${secretDetail}` });
  let web: WebSample | null = null;
  try {
    await seedGmailTokens(vaultDir);
    web = await startWebSample(vaultDir, {
      GMAIL_CLIENT_ID: "test-google-client-id",
      GMAIL_CLIENT_SECRET: "test-google-client-secret",
      GMAIL_MCP_URL: `${gmail.baseUrl}/mcp`,
    });

    const home = await (await fetch(`${web.baseUrl}/`)).text();
    assert.equal(home.includes("super-secret-refresh-value"), false);
    assert.equal(home.includes("refresh_token"), false);
    assert.equal(home.includes("super-secret-client-value"), false);
    assert.doesNotMatch(home, /gmail-section/);

    const injectedId = encodeURIComponent("<script>alert(1)</script>");
    const injected = await fetch(`${web.baseUrl}/mail/${injectedId}`);
    assert.equal(injected.status, 404);
    const injectedBody = await injected.text();
    assert.equal(injectedBody.includes("<script>alert(1)</script>"), false);
    assert.equal(injectedBody.includes("alert(1)"), false);
    assert.equal(injectedBody.includes("super-secret-refresh-value"), false);

    const failed = await fetch(`${web.baseUrl}/mail/msg-1`);
    assert.equal(failed.status, 502);
    const failedBody = await failed.text();
    assert.equal(failedBody.includes("super-secret-refresh-value"), false);
    assert.equal(failedBody.includes("refresh_token"), false);
    assert.match(failedBody, /Gmail is unavailable/i);
  } finally {
    if (web) await web.stop();
    await gmail.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
