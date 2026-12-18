import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Multipass } from "../../packages/sdk-js/src/index.ts";
import { TokenVault } from "../../packages/token-vault/src/index.ts";
import { startAuthGatedMcpServer } from "../scripts/support/mcp-auth-server.ts";
import { startOAuthProvider } from "../scripts/support/oauth-provider.ts";
import {
  customServerPath,
  oauthFixturePath,
  startSpawnedServer,
} from "../scripts/support/servers.ts";

function assertAuthorizationUrl(authorizationUrl: string, resourceUrl: string, expectedScope: string): URL {
  const parsed = new URL(authorizationUrl);
  assert.equal(parsed.searchParams.get("response_type"), "code");
  assert.equal(parsed.searchParams.get("code_challenge_method"), "S256");
  assert.match(parsed.searchParams.get("code_challenge") ?? "", /^[A-Za-z0-9_-]{43}$/);
  assert.ok((parsed.searchParams.get("state") ?? "").length >= 16, "authorization URL missing state");
  assert.equal(parsed.searchParams.get("resource"), resourceUrl);
  assert.equal(parsed.searchParams.get("scope"), expectedScope);
  const redirectUri = new URL(parsed.searchParams.get("redirect_uri") ?? "");
  assert.equal(redirectUri.protocol, "http:");
  assert.equal(redirectUri.hostname, "127.0.0.1");
  assert.equal(redirectUri.pathname, "/callback");
  return parsed;
}

async function completeAuthorization(authorizationUrl: string): Promise<void> {
  const authorizeResponse = await fetch(authorizationUrl, { redirect: "manual" });
  assert.equal(authorizeResponse.status, 302, `authorize expected 302, got ${authorizeResponse.status}`);
  const location = authorizeResponse.headers.get("location");
  assert.ok(location, "authorize response missing location");
  const callbackResponse = await fetch(location);
  assert.equal(callbackResponse.status, 200, `callback expected 200, got ${callbackResponse.status}`);
}

test("SDK connects to the local custom MCP server by URL and invokes tools", async () => {
  const custom = await startSpawnedServer(customServerPath);
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-integration-noauth-"));
  try {
    const vault = new TokenVault({
      keyFilePath: join(dir, "vault.key"),
      vaultFilePath: join(dir, "vault.json"),
    });
    const multipass = new Multipass({ appName: "Integration NoAuth", vault, env: {} });
    const connectionId = await multipass.connect({ url: `${custom.baseUrl}/mcp` });
    assert.equal(connectionId, `${custom.baseUrl}/mcp`);

    const tools = await multipass.tools.list(connectionId);
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      ["echo", "list_files", "posts_get", "posts_list", "tasks_create", "tasks_delete", "tasks_list", "tasks_update", "time"],
    );
    const echoed = await multipass.tools.call(connectionId, "echo", { message: "integration hello" });
    assert.equal(echoed.isError, undefined);
    assert.equal(echoed.content?.[0]?.text, "integration hello");
    const files = await multipass.tools.call(connectionId, "list_files", { path: "." });
    assert.match(String(files.content?.[0]?.text), /hello\.txt/);
    await assert.rejects(() => multipass.tools.list("missing-connection"), /not connected/i);
  } finally {
    await custom.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("SDK runs pre-registered OAuth against the local OAuth fixture with PKCE, vault isolation, refresh rotation, and tools", async () => {
  const fixture = await startSpawnedServer(oauthFixturePath);
  const mcpServer = await startAuthGatedMcpServer({ authorizationServerUrl: fixture.baseUrl });
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-integration-oauth-"));
  try {
    const vaultOptions = {
      keyFilePath: join(dir, "vault.key"),
      vaultFilePath: join(dir, "vault.json"),
    };
    const vault = new TokenVault(vaultOptions);
    const authorizationUrls: string[] = [];
    const multipass = new Multipass({
      appName: "Integration PreRegistered",
      vault,
      env: {},
      authorize: async (authorizationUrl) => {
        authorizationUrls.push(authorizationUrl);
        await completeAuthorization(authorizationUrl);
      },
    });
    const connectionId = await multipass.connect(
      {
        url: mcpServer.resourceUrl,
        scopes: ["mcp:tools"],
        client: { clientId: "mcp-multipass-test-client" },
      },
      { connectionId: "fixture-connection" },
    );
    assert.equal(connectionId, "fixture-connection");
    assert.equal(authorizationUrls.length, 1);
    assertAuthorizationUrl(authorizationUrls[0] ?? "", mcpServer.resourceUrl, "mcp:tools");

    const stored = await vault.getTokens("fixture-connection");
    assert.ok(stored?.access_token);
    assert.ok(stored?.refresh_token);
    assert.equal(typeof stored?.expires_at, "number");
    const rawVault = await readFile(vaultOptions.vaultFilePath, "utf8");
    assert.equal(rawVault.includes(stored.access_token), false, "vault file leaked access token");
    assert.equal(rawVault.includes(stored.refresh_token), false, "vault file leaked refresh token");

    // Per-connection isolation: a second connection keeps its own tokens.
    await vault.setTokens("other-connection", { access_token: "other-token-marker", token_type: "Bearer" });
    assert.equal((await vault.getTokens("fixture-connection"))?.access_token, stored.access_token);
    assert.equal((await vault.getTokens("other-connection"))?.access_token, "other-token-marker");

    const tools = await multipass.tools.list("fixture-connection");
    assert.ok(tools.some((tool) => tool.name === "echo"));
    const called = await multipass.tools.call("fixture-connection", "echo", { message: "authorized integration" });
    assert.equal(called.content?.[0]?.text, "authorized integration");
    assert.ok(mcpServer.seenTokens.includes(stored.access_token));

    // Refresh rotates tokens, persists them, leaves other connections untouched, and updates the client.
    await multipass.refresh("fixture-connection");
    const rotated = await vault.getTokens("fixture-connection");
    assert.ok(rotated?.access_token);
    assert.ok(rotated?.refresh_token);
    assert.notEqual(rotated.access_token, stored.access_token);
    assert.notEqual(rotated.refresh_token, stored.refresh_token);
    assert.equal((await vault.getTokens("other-connection"))?.access_token, "other-token-marker");
    const rawVaultAfterRefresh = await readFile(vaultOptions.vaultFilePath, "utf8");
    assert.equal(rawVaultAfterRefresh.includes(rotated.access_token), false, "rotated access token leaked to vault file");
    assert.equal(rawVaultAfterRefresh.includes(rotated.refresh_token), false, "rotated refresh token leaked to vault file");
    const reloadedVault = new TokenVault(vaultOptions);
    assert.equal((await reloadedVault.getTokens("fixture-connection"))?.access_token, rotated.access_token);
    assert.equal((await reloadedVault.getTokens("fixture-connection"))?.refresh_token, rotated.refresh_token);

    const afterRefresh = await multipass.tools.call("fixture-connection", "echo", { message: "after refresh" });
    assert.equal(afterRefresh.content?.[0]?.text, "after refresh");
    assert.ok(mcpServer.seenTokens.includes(rotated.access_token));
  } finally {
    await mcpServer.stop();
    await fixture.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("SDK runs dynamic client registration against a local OAuth provider", async () => {
  const provider = await startOAuthProvider({ supportsDynamicRegistration: true });
  const mcpServer = await startAuthGatedMcpServer({ authorizationServerUrl: provider.issuer });
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-integration-dcr-"));
  try {
    const vault = new TokenVault({
      keyFilePath: join(dir, "vault.key"),
      vaultFilePath: join(dir, "vault.json"),
    });
    const authorizationUrls: string[] = [];
    const multipass = new Multipass({
      appName: "Integration DCR",
      vault,
      env: {},
      authorize: async (authorizationUrl) => {
        authorizationUrls.push(authorizationUrl);
        await completeAuthorization(authorizationUrl);
      },
    });
    const connectionId = await multipass.connect(
      { url: mcpServer.resourceUrl, scopes: ["mcp:tools"] },
      { connectionId: "dcr-connection" },
    );
    assert.equal(connectionId, "dcr-connection");
    assert.equal(provider.registrationRequests.length, 1, "SDK did not perform dynamic client registration");
    const registration = provider.registrationRequests[0] ?? {};
    assert.equal(registration.client_name, "Integration DCR");
    assert.equal(registration.token_endpoint_auth_method, "none");
    assert.equal(Array.isArray(registration.redirect_uris), true);
    assert.equal((registration.redirect_uris as unknown[]).length, 1);
    assert.match(String((registration.redirect_uris as string[])[0]), /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    assert.equal(provider.authorizeRequests.length, 1);
    assert.match(provider.authorizeRequests[0]?.client_id ?? "", /^dcr-/);
    assert.equal(provider.tokenRequests.length, 1);
    assert.equal(provider.tokenRequests[0]?.grant_type, "authorization_code");
    assert.ok((provider.tokenRequests[0]?.code_verifier ?? "").length >= 43);

    assert.equal(authorizationUrls.length, 1);
    const parsed = assertAuthorizationUrl(authorizationUrls[0] ?? "", mcpServer.resourceUrl, "mcp:tools");
    assert.ok(parsed.searchParams.get("client_id"), "DCR authorization URL missing client_id");

    const stored = await vault.getTokens("dcr-connection");
    assert.ok(stored?.access_token);
    assert.ok(stored?.refresh_token);
    const rawVault = await readFile(join(dir, "vault.json"), "utf8");
    assert.equal(rawVault.includes(stored.access_token), false, "vault file leaked access token");
    const tools = await multipass.tools.list("dcr-connection");
    assert.ok(tools.some((tool) => tool.name === "echo"));
    const called = await multipass.tools.call("dcr-connection", "echo", { message: "dcr hello" });
    assert.equal(called.content?.[0]?.text, "dcr hello");
  } finally {
    await mcpServer.stop();
    await provider.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
