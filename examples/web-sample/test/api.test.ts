import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import { TokenVault } from "../../../packages/token-vault/src/index.ts";
import {
  customServerPath,
  freePort,
  oauthFixturePath,
  startAuthGatedMcpServer,
  startSpawnedServer,
  startToolMcpServer,
  webSampleServerPath,
} from "../scripts/fixtures.ts";

interface WebSample {
  baseUrl: string;
  stop: () => Promise<void>;
  stdout: () => string;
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

async function startWebSample(vaultDir: string, env: Record<string, string> = {}): Promise<WebSample> {
  return await startSpawnedServer(webSampleServerPath, {
    WEB_SAMPLE_DISABLE_DOTENV: "1",
    WEB_SAMPLE_VAULT_DIR: vaultDir,
    // Nothing may auto-spawn the real Mastodon MCP server on the default port
    // during these tests; Mastodon has its own test file.
    MASTODON_MCP_URL: "https://mastodon.invalid/mcp",
    HF_MCP_URL: "http://127.0.0.1:9/mcp",
    BLUESKY_MCP_URL: "http://127.0.0.1:9/mcp",
    ...env,
  });
}

async function postForm(url: string, fields: Record<string, string>): Promise<{ status: number; text: string }> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });
  return { status: response.status, text: await response.text() };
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

async function completeAuthorization(authorizationUrl: string): Promise<void> {
  const authorizeResponse = await fetch(authorizationUrl, { redirect: "manual" });
  assert.equal(authorizeResponse.status, 302, "authorize endpoint should redirect");
  const location = authorizeResponse.headers.get("location");
  assert.ok(location, "authorize response missing location");
  const callbackResponse = await fetch(location);
  assert.equal(callbackResponse.status, 200, "loopback callback should succeed");
}

async function waitForAttempt(baseUrl: string, attemptId: string): Promise<any> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const response = await fetch(`${baseUrl}/api/authorizations/${encodeURIComponent(attemptId)}`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as any;
    if (body.status === "connected") return body;
    if (body.status === "failed") {
      throw new Error(`Authorization attempt failed: ${String(body.error)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for authorization attempt");
}

test("web sample auto-starts the bundled local MCP server for the default URL and stops it on exit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-autostart-"));
  const port = await freePort();
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"), {
      WEB_SAMPLE_START_LOCAL_SERVERS: "1",
      LOCAL_MCP_PORT: String(port),
      LOCAL_MCP_URL: "",
    });

    const homeResponse = await fetch(`${web.baseUrl}/`);
    assert.equal(homeResponse.status, 200);
    const home = await homeResponse.text();
    assert.match(home, /Connect anything, authorize anywhere/);
    assert.match(home, /A blog without a backend/);
    assert.match(web.stdout(), /Auto-started local custom MCP server/);

    const postsResponse = await fetch(`${web.baseUrl}/api/posts`);
    assert.equal(postsResponse.status, 200);
    const listing = (await postsResponse.json()) as any;
    assert.equal(listing.source, "local");
    assert.ok((listing.posts as any[]).length > 0);

    await web.stop();
    web = null;
    await waitForPortClosed(port);
  } finally {
    if (web) await web.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("web sample reuses an already-running local MCP server instead of spawning another", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-reuse-"));
  const port = await freePort();
  const existing = await startSpawnedServer(customServerPath, {
    PORT: String(port),
    MCP_PORT: String(port),
  });
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"), {
      WEB_SAMPLE_START_LOCAL_SERVERS: "1",
      LOCAL_MCP_PORT: String(port),
      LOCAL_MCP_URL: "",
    });

    const homeResponse = await fetch(`${web.baseUrl}/`);
    assert.equal(homeResponse.status, 200);
    const home = await homeResponse.text();
    assert.match(home, /Connect anything, authorize anywhere/);
    assert.doesNotMatch(web.stdout(), /Auto-started local custom MCP server/);

    await web.stop();
    web = null;

    const healthResponse = await fetch(`${existing.baseUrl}/health`);
    assert.equal(healthResponse.status, 200);
    const health = (await healthResponse.json()) as any;
    assert.equal(health.service, "custom-mcp-server");
  } finally {
    if (web) await web.stop();
    await existing.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("web sample connects to a generic no-auth MCP server by URL, lists tools, and calls a tool", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-noauth-"));
  const custom = await startSpawnedServer(customServerPath);
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"), { LOCAL_MCP_URL: `${custom.baseUrl}/mcp` });

    const healthResponse = await fetch(`${web.baseUrl}/health`);
    assert.equal(healthResponse.status, 200);
    const health = (await healthResponse.json()) as any;
    assert.equal(health.status, "ok");
    assert.equal(health.service, "mcp-multipass-web-sample");
    assert.equal(health.aiInvolved, false);

    const pageResponse = await fetch(`${web.baseUrl}/`);
    assert.equal(pageResponse.status, 200);
    const page = await pageResponse.text();
    assert.match(page, /MCP Multipass/);
    assert.match(page, /No AI/i);

    const serverUrl = `${custom.baseUrl}/mcp`;
    const connect = await postJson(`${web.baseUrl}/api/connections`, { url: serverUrl });
    assert.equal(connect.status, 200);
    assert.equal(connect.body.status, "connected");
    assert.equal(connect.body.connectionId, serverUrl);

    const connectionsResponse = await fetch(`${web.baseUrl}/api/connections`);
    assert.equal(connectionsResponse.status, 200);
    const connections = (await connectionsResponse.json()) as any;
    assert.equal(connections.connections.length, 1);
    assert.equal(connections.connections[0].id, serverUrl);
    assert.equal(connections.connections[0].tokenStatus.stored, false);
    assert.equal(connections.connections[0].tokenStatus.refreshable, false);

    const listed = await postJson(`${web.baseUrl}/api/tools/list`, { connection: serverUrl });
    assert.equal(listed.status, 200);
    const toolNames = (listed.body.tools as any[]).map((tool) => tool.name).sort();
    assert.deepEqual(toolNames, ["echo", "list_files", "posts_get", "posts_list", "tasks_create", "tasks_delete", "tasks_list", "tasks_update", "time"]);
    for (const tool of listed.body.tools as any[]) {
      assert.equal(tool.inputSchema?.type, "object");
    }

    const echoed = await postJson(`${web.baseUrl}/api/tools/call`, {
      connection: serverUrl,
      tool: "echo",
      arguments: { message: "hello from web sample test" },
    });
    assert.equal(echoed.status, 200);
    assert.equal(echoed.body.result.content[0].text, "hello from web sample test");

    const files = await postJson(`${web.baseUrl}/api/tools/call`, {
      connection: serverUrl,
      tool: "list_files",
      arguments: { path: "." },
    });
    assert.equal(files.status, 200);
    assert.match(files.body.result.content[0].text, /hello\.txt/);

    const invalid = await postJson(`${web.baseUrl}/api/connections`, { url: "ftp://not-allowed.example/mcp" });
    assert.equal(invalid.status, 400);
    assert.match(String(invalid.body.error), /Invalid endpoint URL|Unsupported endpoint protocol/i);

    const disconnected = await postJson(`${web.baseUrl}/api/disconnect`, { connection: serverUrl });
    assert.equal(disconnected.status, 200);
    const afterDisconnect = (await (await fetch(`${web.baseUrl}/api/connections`)).json()) as any;
    assert.equal(afterDisconnect.connections.length, 0);
  } finally {
    if (web) await web.stop();
    await custom.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("web sample runs OAuth discovery/PKCE, stores encrypted isolated tokens, refreshes, and invokes tools", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-oauth-"));
  const vaultDir = join(dir, "vault");
  const fixture = await startSpawnedServer(oauthFixturePath);
  const authA = await startAuthGatedMcpServer(fixture.baseUrl);
  const authB = await startAuthGatedMcpServer(fixture.baseUrl);
  let web: WebSample | null = null;
  try {
    web = await startWebSample(vaultDir);
    const vault = new TokenVault({
      keyFilePath: join(vaultDir, "vault.key"),
      vaultFilePath: join(vaultDir, "vault.json"),
    });

    async function connectAuthorized(connectionId: string, serverUrl: string): Promise<void> {
      const started = await postJson(`${web!.baseUrl}/api/connections`, {
        connectionId,
        url: serverUrl,
        scopes: ["mcp:tools"],
        clientId: "mcp-multipass-test-client",
      });
      assert.equal(started.status, 200);
      assert.equal(started.body.status, "authorization_required");
      const authorizationUrl = new URL(started.body.authorizationUrl);
      assert.equal(authorizationUrl.searchParams.get("code_challenge_method"), "S256");
      assert.equal(authorizationUrl.searchParams.get("resource"), serverUrl);
      assert.equal(authorizationUrl.searchParams.get("scope"), "mcp:tools");
      await completeAuthorization(started.body.authorizationUrl);
      const attempt = await waitForAttempt(web!.baseUrl, started.body.attemptId);
      assert.equal(attempt.connectionId, connectionId);
    }

    await connectAuthorized("auth-a", `${authA.baseUrl}/mcp`);
    await connectAuthorized("auth-b", `${authB.baseUrl}/mcp`);

    const connectionsResponse = await fetch(`${web.baseUrl}/api/connections`);
    assert.equal(connectionsResponse.status, 200);
    const connectionsText = await connectionsResponse.text();
    const connections = JSON.parse(connectionsText) as any;
    assert.equal(connections.connections.length, 2);
    for (const connection of connections.connections) {
      assert.equal(connection.tokenStatus.stored, true);
      assert.equal(connection.tokenStatus.refreshable, true);
    }

    const tokensA = await vault.getTokens("auth-a");
    const tokensB = await vault.getTokens("auth-b");
    assert.ok(tokensA?.access_token);
    assert.ok(tokensA?.refresh_token);
    assert.ok(tokensB?.access_token);
    assert.ok(tokensB?.refresh_token);
    assert.notEqual(tokensA.access_token, tokensB.access_token);
    assert.notEqual(tokensA.refresh_token, tokensB.refresh_token);

    const rawVault = await readFile(join(vaultDir, "vault.json"), "utf8");
    for (const secret of [
      tokensA.access_token,
      tokensA.refresh_token,
      tokensB.access_token,
      tokensB.refresh_token,
    ]) {
      assert.equal(rawVault.includes(String(secret)), false, "vault file must not contain plaintext tokens");
      assert.equal(connectionsText.includes(String(secret)), false, "API must not expose tokens");
    }

    for (const [connectionId, baseUrl] of [
      ["auth-a", authA.baseUrl],
      ["auth-b", authB.baseUrl],
    ] as const) {
      const listed = await postJson(`${web.baseUrl}/api/tools/list`, { connection: connectionId });
      assert.equal(listed.status, 200);
      assert.ok((listed.body.tools as any[]).some((tool) => tool.name === "echo"));
      const called = await postJson(`${web.baseUrl}/api/tools/call`, {
        connection: connectionId,
        tool: "echo",
        arguments: { message: `authorized ${connectionId}` },
      });
      assert.equal(called.status, 200);
      assert.equal(called.body.result.content[0].text, `authorized ${connectionId}`);
      assert.ok(baseUrl.startsWith("http://127.0.0.1:"));
    }

    assert.ok(authA.seenTokens.includes(tokensA.access_token));
    assert.ok(authB.seenTokens.includes(tokensB.access_token));

    const refreshed = await postJson(`${web.baseUrl}/api/connections/refresh`, { connection: "auth-a" });
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.body.tokenStatus.refreshable, true);
    const refreshedText = refreshed.text;
    const nextA = await vault.getTokens("auth-a");
    const unchangedB = await vault.getTokens("auth-b");
    assert.ok(nextA?.access_token);
    assert.notEqual(nextA.access_token, tokensA.access_token);
    assert.notEqual(nextA.refresh_token, tokensA.refresh_token);
    assert.equal(unchangedB?.access_token, tokensB.access_token);
    assert.equal(unchangedB?.refresh_token, tokensB.refresh_token);
    assert.equal(refreshedText.includes(nextA.access_token), false);
    assert.equal(refreshedText.includes(String(nextA.refresh_token)), false);

    const afterRefreshCall = await postJson(`${web.baseUrl}/api/tools/call`, {
      connection: "auth-a",
      tool: "echo",
      arguments: { message: "after refresh" },
    });
    assert.equal(afterRefreshCall.status, 200);
    assert.equal(afterRefreshCall.body.result.content[0].text, "after refresh");
    assert.ok(authA.seenTokens.includes(nextA.access_token));

    const disconnected = await postJson(`${web.baseUrl}/api/disconnect`, {
      connection: "auth-a",
      clearTokens: true,
    });
    assert.equal(disconnected.status, 200);
    assert.equal(await vault.getTokens("auth-a"), null);
    assert.equal((await vault.getTokens("auth-b"))?.access_token, tokensB.access_token);
    const remaining = (await (await fetch(`${web.baseUrl}/api/connections`)).json()) as any;
    assert.deepEqual(
      remaining.connections.map((connection: any) => connection.id),
      ["auth-b"],
    );
  } finally {
    if (web) await web.stop();
    await authA.stop();
    await authB.stop();
    await fixture.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("blog renders posts over MCP from the local custom server, renders post pages, and keeps the Integrations page", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-blog-"));
  const custom = await startSpawnedServer(customServerPath);
  let web: WebSample | null = null;
  try {
    const localUrl = `${custom.baseUrl}/mcp`;
    web = await startWebSample(join(dir, "vault"), { LOCAL_MCP_URL: localUrl });

    const homeResponse = await fetch(`${web.baseUrl}/`);
    assert.equal(homeResponse.status, 200);
    assert.match(homeResponse.headers.get("content-type") ?? "", /text\/html/);
    const home = await homeResponse.text();
    assert.match(home, /MCP Multipass/);
    assert.match(home, /No AI/i);
    assert.match(home, /Connect anything, authorize anywhere/);
    assert.match(home, /A blog without a backend/);
    assert.match(home, /MCP is more than AI plumbing/);
    assert.match(home, /href="\/posts\/connect-anything"/);
    assert.ok(
      home.indexOf("Connect anything, authorize anywhere") < home.indexOf("MCP is more than AI plumbing"),
      "posts should render newest first",
    );
    assert.match(home, /2026-12-15/);
    assert.match(home, /local custom server/i);

    const postResponse = await fetch(`${web.baseUrl}/posts/connect-anything`);
    assert.equal(postResponse.status, 200);
    const post = await postResponse.text();
    assert.match(post, /Connect anything, authorize anywhere/);
    assert.match(post, /Service integration is usually rebuilt in every app/);
    assert.match(post, /<p>/);

    const missingResponse = await fetch(`${web.baseUrl}/posts/does-not-exist`);
    assert.equal(missingResponse.status, 404);
    assert.match(await missingResponse.text(), /Post not found/);

    const integrationsResponse = await fetch(`${web.baseUrl}/integrations`);
    assert.equal(integrationsResponse.status, 200);
    const integrations = await integrationsResponse.text();
    assert.match(integrations, /Connect MCP servers/);
    assert.match(integrations, /Connect by URL/);
    assert.match(integrations, /Call tool/);
    assert.match(integrations, /No AI/i);
  } finally {
    if (web) await web.stop();
    await custom.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("blog syncs Notion pages through a discovered query tool, renders safe markdown, and falls back to local posts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-notion-"));
  const custom = await startSpawnedServer(customServerPath);
  const notion = await startToolMcpServer([
    {
      name: "query_database",
      description: "Query a Notion database and return its pages.",
      inputSchema: { type: "object", properties: {} },
      handler: () => [
        {
          id: "notion-post-1",
          properties: {
            Title: { title: [{ plain_text: "Notion post title" }] },
            Date: { date: { start: "2027-01-05" } },
            Summary: { rich_text: [{ plain_text: "A summary from Notion." }] },
            Body: {
              rich_text: [
                {
                  plain_text:
                    "# Notion heading\n\nSome **bold** and *italic* text with a [safe link](https://example.com) and <script>alert(1)</script>.",
                },
              ],
            },
          },
        },
      ],
    },
  ]);
  let web: WebSample | null = null;
  try {
    const localUrl = `${custom.baseUrl}/mcp`;
    web = await startWebSample(join(dir, "vault"), { LOCAL_MCP_URL: localUrl });

    // No Notion connection yet: local custom server is the default source.
    const localHome = await (await fetch(`${web.baseUrl}/`)).text();
    assert.match(localHome, /Connect anything, authorize anywhere/);
    assert.doesNotMatch(localHome, /Notion post title/);

    const connect = await postJson(`${web.baseUrl}/api/connections`, {
      connectionId: "notion",
      url: `${notion.baseUrl}/mcp`,
    });
    assert.equal(connect.status, 200);
    assert.equal(connect.body.status, "connected");

    const notionHome = await (await fetch(`${web.baseUrl}/`)).text();
    assert.match(notionHome, /Notion post title/);
    assert.match(notionHome, /A summary from Notion/);
    assert.match(notionHome, /Notion/i);
    assert.equal(notion.calls.some((call) => call.name === "query_database"), true);

    const post = await (await fetch(`${web.baseUrl}/posts/notion-post-1`)).text();
    assert.match(post, /<h1>Notion heading<\/h1>/);
    assert.match(post, /<strong>bold<\/strong>/);
    assert.match(post, /<em>italic<\/em>/);
    assert.match(post, /<a href="https:\/\/example\.com"/);
    assert.doesNotMatch(post, /<script>alert\(1\)<\/script>/);
    assert.match(post, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  } finally {
    if (web) await web.stop();
    await notion.stop();
    await custom.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("feedback explains how to connect GitHub when absent and files an issue through the connected GitHub tool", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-feedback-"));
  const github = await startToolMcpServer([
    {
      name: "create_issue",
      description: "Create a GitHub issue with a title and body.",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string" },
          body: { type: "string" },
        },
        required: ["title", "body"],
      },
      handler: (args) => ({
        number: 42,
        html_url: "https://github.com/example/blog/issues/42",
        title: args.title,
      }),
    },
  ]);
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"));

    const page = await (await fetch(`${web.baseUrl}/feedback`)).text();
    assert.match(page, /<form/);
    assert.match(page, /name="title"/);
    assert.match(page, /name="body"/);
    assert.match(page, /Integrations/);

    const notConnected = await postForm(`${web.baseUrl}/feedback`, {
      title: "Reader feedback",
      body: "Please add an RSS feed.",
    });
    assert.equal(notConnected.status, 400);
    assert.match(notConnected.text, /GitHub/);
    assert.match(notConnected.text, /Integrations/);

    const apiNotConnected = await postJson(`${web.baseUrl}/api/feedback`, {
      title: "Reader feedback",
      body: "Please add an RSS feed.",
    });
    assert.equal(apiNotConnected.status, 400);
    assert.match(String(apiNotConnected.body.error), /GitHub/i);
    assert.equal(github.calls.length, 0);

    const connect = await postJson(`${web.baseUrl}/api/connections`, {
      connectionId: "github",
      url: `${github.baseUrl}/mcp`,
    });
    assert.equal(connect.status, 200);
    assert.equal(connect.body.status, "connected");

    const missing = await postForm(`${web.baseUrl}/feedback`, { title: "", body: "No title" });
    assert.equal(missing.status, 400);
    assert.equal(github.calls.length, 0);

    const filed = await postForm(`${web.baseUrl}/feedback`, {
      title: "Reader feedback",
      body: "Please add an RSS feed.",
    });
    assert.equal(filed.status, 200);
    assert.match(filed.text, /issues\/42/);
    assert.equal(github.calls.length, 1);
    assert.equal(github.calls[0]!.name, "create_issue");
    assert.equal(github.calls[0]!.arguments.title, "Reader feedback");
    assert.equal(github.calls[0]!.arguments.body, "Please add an RSS feed.");

    const apiFiled = await postJson(`${web.baseUrl}/api/feedback`, {
      title: "API feedback",
      body: "Second issue.",
    });
    assert.equal(apiFiled.status, 200);
    assert.equal(apiFiled.body.status, "created");
    assert.equal(apiFiled.body.issue.number, 42);
    assert.equal(github.calls.length, 2);
  } finally {
    if (web) await web.stop();
    await github.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
