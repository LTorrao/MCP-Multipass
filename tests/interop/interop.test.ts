import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Multipass } from "../../packages/sdk-js/src/index.ts";
import { TokenVault } from "../../packages/token-vault/src/index.ts";
import { startAuthGatedMcpServer } from "../scripts/support/mcp-auth-server.ts";
import { startOAuthProvider } from "../scripts/support/oauth-provider.ts";

async function completeAuthorization(authorizationUrl: string): Promise<void> {
  const authorizeResponse = await fetch(authorizationUrl, { redirect: "manual" });
  assert.equal(authorizeResponse.status, 302, `authorize expected 302, got ${authorizeResponse.status}`);
  const location = authorizeResponse.headers.get("location");
  assert.ok(location, "authorize response missing location");
  const callbackResponse = await fetch(location);
  assert.equal(callbackResponse.status, 200, `callback expected 200, got ${callbackResponse.status}`);
}

test("interop: GitHub stand-in uses pre-registered client and non-standard AS metadata path without provider-specific SDK code", async () => {
  const provider = await startOAuthProvider({
    issuerPath: "/login/oauth",
    nonStandardMetadataPathOnly: true,
    supportsDynamicRegistration: false,
    preRegisteredClients: [{ clientId: "github-local-client", clientSecret: "github-local-secret" }],
  });
  const mcpServer = await startAuthGatedMcpServer({ authorizationServerUrl: provider.issuer });
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-interop-github-"));
  try {
    const vault = new TokenVault({
      keyFilePath: join(dir, "vault.key"),
      vaultFilePath: join(dir, "vault.json"),
    });
    const authorizationUrls: string[] = [];
    const multipass = new Multipass({
      appName: "GitHub Stand-in",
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
        scopes: ["repo", "read:user", "offline_access"],
        client: { clientId: "github-local-client", clientSecret: "github-local-secret" },
      },
      { connectionId: "github-standin" },
    );
    assert.equal(connectionId, "github-standin");

    // Discovery must try the standard nested well-known path first, get 404, then fall back
    // to the GitHub-style /.well-known/oauth-authorization-server/login/oauth path.
    assert.equal(provider.metadataRequests.length, 2, "expected standard path failure then non-standard fallback");
    assert.equal(provider.metadataRequests[0], `${provider.baseUrl}/login/oauth/.well-known/oauth-authorization-server`);
    assert.equal(provider.metadataRequests[1], `${provider.baseUrl}/.well-known/oauth-authorization-server/login/oauth`);

    assert.equal(provider.registrationRequests.length, 0, "GitHub stand-in must not use dynamic registration");
    assert.equal(provider.authorizeRequests.length, 1);
    const authorize = provider.authorizeRequests[0] ?? {};
    assert.equal(authorize.client_id, "github-local-client");
    assert.equal(authorize.code_challenge_method, "S256");
    assert.match(authorize.code_challenge ?? "", /^[A-Za-z0-9_-]{43}$/);
    assert.equal(authorize.redirect_uri?.startsWith("http://127.0.0.1:"), true);
    assert.match(authorize.redirect_uri ?? "", /\/callback$/);
    assert.match(authorize.scope ?? "", /offline_access/);

    assert.equal(provider.tokenRequests.length, 1);
    const tokenRequest = provider.tokenRequests[0] ?? {};
    assert.equal(tokenRequest.grant_type, "authorization_code");
    assert.equal(tokenRequest.client_id, "github-local-client");
    assert.equal(tokenRequest.client_secret, "github-local-secret");
    assert.match(tokenRequest.code_verifier ?? "", /^[A-Za-z0-9._~-]{43,128}$/);
    assert.equal(authorizationUrls.length, 1);

    const stored = await vault.getTokens("github-standin");
    assert.ok(stored?.access_token);
    assert.ok(stored?.refresh_token);
    const rawVault = await readFile(join(dir, "vault.json"), "utf8");
    assert.equal(rawVault.includes(stored.access_token), false);
    assert.equal(rawVault.includes(stored.refresh_token), false);

    const tools = await multipass.tools.list("github-standin");
    assert.ok(tools.some((tool) => tool.name === "echo"));
    const called = await multipass.tools.call("github-standin", "echo", { message: "github stand-in hello" });
    assert.equal(called.content?.[0]?.text, "github stand-in hello");
    assert.ok(mcpServer.seenTokens.includes(stored.access_token));
  } finally {
    await mcpServer.stop();
    await provider.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("interop: Notion stand-in uses DCR and sends the required resource parameter on authorize and token without provider-specific SDK code", async () => {
  const provider = await startOAuthProvider({
    supportsDynamicRegistration: true,
    requireResource: true,
  });
  const mcpServer = await startAuthGatedMcpServer({ authorizationServerUrl: provider.issuer });
  provider.resourceUrl = mcpServer.resourceUrl;
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-interop-notion-"));
  try {
    const vault = new TokenVault({
      keyFilePath: join(dir, "vault.key"),
      vaultFilePath: join(dir, "vault.json"),
    });
    const authorizationUrls: string[] = [];
    const multipass = new Multipass({
      appName: "Notion Stand-in",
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
        resource: mcpServer.resourceUrl,
        scopes: ["default"],
      },
      { connectionId: "notion-standin" },
    );
    assert.equal(connectionId, "notion-standin");

    assert.equal(provider.registrationRequests.length, 1, "Notion stand-in requires dynamic registration");
    const registration = provider.registrationRequests[0] ?? {};
    assert.equal(registration.token_endpoint_auth_method, "none");
    assert.equal(registration.resource, mcpServer.resourceUrl);
    assert.equal(Array.isArray(registration.redirect_uris), true);
    assert.match(String((registration.redirect_uris as string[])[0]), /^http:\/\/127\.0\.0\.1:\d+\/callback$/);

    assert.equal(provider.authorizeRequests.length, 1);
    const authorize = provider.authorizeRequests[0] ?? {};
    assert.match(authorize.client_id ?? "", /^dcr-/);
    assert.equal(authorize.resource, mcpServer.resourceUrl);
    assert.equal(authorize.code_challenge_method, "S256");
    assert.match(authorize.redirect_uri ?? "", /^http:\/\/127\.0\.0\.1:\d+\/callback$/);

    assert.equal(provider.tokenRequests.length, 1);
    const tokenRequest = provider.tokenRequests[0] ?? {};
    assert.equal(tokenRequest.grant_type, "authorization_code");
    assert.equal(tokenRequest.resource, mcpServer.resourceUrl);
    assert.match(tokenRequest.client_id ?? "", /^dcr-/);
    assert.match(tokenRequest.code_verifier ?? "", /^[A-Za-z0-9._~-]{43,128}$/);

    // Prove the stand-in really enforces the Notion-style resource requirement.
    const missingResourceUrl = new URL(provider.authorizationEndpoint);
    missingResourceUrl.searchParams.set("response_type", "code");
    missingResourceUrl.searchParams.set("client_id", authorize.client_id ?? "");
    missingResourceUrl.searchParams.set("redirect_uri", authorize.redirect_uri ?? "");
    missingResourceUrl.searchParams.set("code_challenge", authorize.code_challenge ?? "");
    missingResourceUrl.searchParams.set("code_challenge_method", "S256");
    missingResourceUrl.searchParams.set("state", "missing-resource-state");
    const missingResource = await fetch(missingResourceUrl, { redirect: "manual" });
    assert.equal(missingResource.status, 400);
    const missingResourceBody = (await missingResource.json()) as any;
    assert.equal(missingResourceBody.error, "invalid_request");
    assert.match(String(missingResourceBody.error_description), /resource parameter/i);

    const stored = await vault.getTokens("notion-standin");
    assert.ok(stored?.access_token);
    assert.ok(stored?.refresh_token);
    const rawVault = await readFile(join(dir, "vault.json"), "utf8");
    assert.equal(rawVault.includes(stored.access_token), false);
    assert.equal(rawVault.includes(stored.refresh_token), false);

    const tools = await multipass.tools.list("notion-standin");
    assert.ok(tools.some((tool) => tool.name === "echo"));
    const called = await multipass.tools.call("notion-standin", "echo", { message: "notion stand-in hello" });
    assert.equal(called.content?.[0]?.text, "notion stand-in hello");
    assert.ok(mcpServer.seenTokens.includes(stored.access_token));
  } finally {
    await mcpServer.stop();
    await provider.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
