import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenVault } from "../../../packages/token-vault/src/index.ts";
import {
  customServerPath,
  oauthFixturePath,
  startAuthGatedMcpServer,
  startSpawnedServer,
  webSampleServerPath,
} from "../scripts/fixtures.ts";

interface WebSample {
  baseUrl: string;
  stop: () => Promise<void>;
}

async function startWebSample(vaultDir: string): Promise<WebSample> {
  return await startSpawnedServer(webSampleServerPath, {
    WEB_SAMPLE_DISABLE_DOTENV: "1",
    WEB_SAMPLE_VAULT_DIR: vaultDir,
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

test("web sample connects to a generic no-auth MCP server by URL, lists tools, and calls a tool", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-noauth-"));
  const custom = await startSpawnedServer(customServerPath);
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"));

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
