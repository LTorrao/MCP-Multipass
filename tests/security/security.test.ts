import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Multipass } from "../../packages/sdk-js/src/index.ts";
import {
  OAuthError,
  buildAuthorizationUrl,
  computeS256Challenge,
  exchangeAuthorizationCode,
  generatePkce,
  generateState,
  validateAuthorizationResponse,
} from "../../packages/oauth/src/index.ts";
import { TokenVault, TokenVaultError } from "../../packages/token-vault/src/index.ts";
import { isLoopbackRedirectUri } from "../fixtures/oauth-test-server/src/clients.ts";
import { startAuthGatedMcpServer } from "../scripts/support/mcp-auth-server.ts";
import { startOAuthProvider } from "../scripts/support/oauth-provider.ts";
import {
  oauthFixturePath,
  repoRoot,
  startSpawnedServer,
  webSampleServerPath,
} from "../scripts/support/servers.ts";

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
  assert.equal(authorizeResponse.status, 302, `authorize expected 302, got ${authorizeResponse.status}`);
  const location = authorizeResponse.headers.get("location");
  assert.ok(location, "authorize response missing location");
  const callbackResponse = await fetch(location);
  assert.equal(callbackResponse.status, 200, `callback expected 200, got ${callbackResponse.status}`);
}

async function waitForAttempt(baseUrl: string, attemptId: string): Promise<any> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const response = await fetch(`${baseUrl}/api/authorizations/${encodeURIComponent(attemptId)}`);
    assert.equal(response.status, 200);
    const body = (await response.json()) as any;
    if (body.status === "connected") return body;
    if (body.status === "failed") throw new Error(`Authorization attempt failed: ${String(body.error)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for authorization attempt");
}

test("security: vault files are encrypted and the key file has restrictive permissions", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-sec-vault-"));
  try {
    const keyFilePath = join(dir, "vault.key");
    const vaultFilePath = join(dir, "vault.json");
    const vault = new TokenVault({ keyFilePath, vaultFilePath });
    const accessToken = `access-marker-${Date.now()}-a`;
    const refreshToken = `refresh-marker-${Date.now()}-b`;
    await vault.setTokens("connection-a", {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: "Bearer",
    });
    assert.deepEqual(await vault.getTokens("connection-a"), {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: "Bearer",
    });

    const rawVault = await readFile(vaultFilePath, "utf8");
    assert.equal(rawVault.includes(accessToken), false, "vault file contains plaintext access token");
    assert.equal(rawVault.includes(refreshToken), false, "vault file contains plaintext refresh token");
    const parsed = JSON.parse(rawVault) as any;
    const entry = parsed.entries["connection-a"];
    assert.equal(typeof entry.iv, "string");
    assert.equal(typeof entry.tag, "string");
    assert.equal(typeof entry.data, "string");
    assert.equal(Buffer.from(entry.iv, "base64").length, 12);
    assert.equal(Buffer.from(entry.tag, "base64").length, 16);

    const keyFileContents = await readFile(keyFilePath, "utf8");
    assert.equal(Buffer.from(keyFileContents.trim(), "base64").length, 32);
    assert.equal(keyFileContents.includes(accessToken), false);
    if (process.platform !== "win32") {
      const keyInfo = await stat(keyFilePath);
      assert.equal(keyInfo.mode & 0o777, 0o600, "vault key file must be owner read/write only");
      const vaultInfo = await stat(vaultFilePath);
      assert.equal(vaultInfo.mode & 0o777, 0o600, "vault file must be owner read/write only");
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("security: vault enforces per-connection isolation and AAD binding", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-sec-aad-"));
  try {
    const keyFilePath = join(dir, "vault.key");
    const vaultFilePath = join(dir, "vault.json");
    const vault = new TokenVault({ keyFilePath, vaultFilePath });
    await vault.setTokens("connection-a", { access_token: "token-a", token_type: "Bearer" });
    await vault.setTokens("connection-b", { access_token: "token-b", token_type: "Bearer" });
    assert.equal((await vault.getTokens("connection-a"))?.access_token, "token-a");
    assert.equal((await vault.getTokens("connection-b"))?.access_token, "token-b");

    // Swap the ciphertext of connection-a into connection-b's slot. The AAD binds each
    // ciphertext to its connection id, so decryption under connection-b must fail.
    const parsed = JSON.parse(await readFile(vaultFilePath, "utf8")) as any;
    parsed.entries["connection-b"] = parsed.entries["connection-a"];
    await writeFile(vaultFilePath, `${JSON.stringify(parsed, null, 2)}\n`);

    const tampered = new TokenVault({ keyFilePath, vaultFilePath });
    await assert.rejects(
      () => tampered.getTokens("connection-b"),
      (error: unknown) => error instanceof TokenVaultError && /Failed to decrypt/.test(error.message),
    );
    assert.equal((await tampered.getTokens("connection-a"))?.access_token, "token-a");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("security: state and issuer validation reject tampered authorization callbacks", () => {
  const expectedIssuer = "https://auth.example.com";
  const valid = validateAuthorizationResponse(
    { code: "code-1", state: "state-1", iss: expectedIssuer },
    { expectedState: "state-1", expectedIssuer, requireIssuer: true },
  );
  assert.equal(valid.code, "code-1");

  assert.throws(
    () => validateAuthorizationResponse({ code: "code-1", state: "tampered-state" }, { expectedState: "state-1" }),
    (error: unknown) => error instanceof OAuthError && error.code === "invalid_state",
  );
  assert.throws(
    () => validateAuthorizationResponse({ code: "code-1" }, { expectedState: "state-1" }),
    (error: unknown) => error instanceof OAuthError && error.code === "invalid_state",
  );
  assert.throws(
    () =>
      validateAuthorizationResponse(
        { code: "code-1", state: "state-1", iss: "https://evil.example.com" },
        { expectedState: "state-1", expectedIssuer },
      ),
    (error: unknown) => error instanceof OAuthError && error.code === "invalid_issuer",
  );
  assert.throws(
    () =>
      validateAuthorizationResponse(
        { code: "code-1", state: "state-1" },
        { expectedState: "state-1", expectedIssuer, requireIssuer: true },
      ),
    (error: unknown) => error instanceof OAuthError && error.code === "missing_issuer",
  );
  assert.throws(
    () =>
      validateAuthorizationResponse(
        { error: "access_denied", error_description: "User denied", state: "state-1" },
        { expectedState: "state-1" },
      ),
    (error: unknown) => error instanceof OAuthError && error.code === "access_denied",
  );
  assert.throws(
    () => validateAuthorizationResponse({ state: "state-1" }, { expectedState: "state-1" }),
    (error: unknown) => error instanceof OAuthError && error.code === "missing_code",
  );
});

test("security: redirect_uri loopback validation rejects non-loopback callbacks", async () => {
  assert.equal(isLoopbackRedirectUri("http://127.0.0.1:54321/callback"), true);
  for (const invalid of [
    "https://evil.example/callback",
    "http://localhost:54321/callback",
    "http://127.0.0.1:54321/other",
    "http://127.0.0.1:54321/callback?next=https://evil.example",
    "https://127.0.0.1:54321/callback",
    "http://user@127.0.0.1:54321/callback",
    "http://127.0.0.1:0/callback",
  ]) {
    assert.equal(isLoopbackRedirectUri(invalid), false, `expected loopback validation to reject ${invalid}`);
  }

  const fixture = await startSpawnedServer(oauthFixturePath);
  try {
    const pkce = generatePkce();
    const url = new URL(`${fixture.baseUrl}/authorize`);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", "mcp-multipass-test-client");
    url.searchParams.set("redirect_uri", "https://evil.example/callback");
    url.searchParams.set("code_challenge", pkce.challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", "state-1");
    const response = await fetch(url, { redirect: "manual" });
    assert.equal(response.status, 400);
    const body = (await response.json()) as any;
    assert.equal(body.error, "invalid_request");
    assert.match(String(body.error_description), /loopback/i);
  } finally {
    await fixture.stop();
  }
});

test("security: Multipass rejects a non-loopback callbackUrl before starting an authorization flow", async () => {
  const provider = await startOAuthProvider({
    preRegisteredClients: [{ clientId: "client-1" }],
  });
  const mcpServer = await startAuthGatedMcpServer({ authorizationServerUrl: provider.issuer });
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-sec-callback-"));
  try {
    const vault = new TokenVault({
      keyFilePath: join(dir, "vault.key"),
      vaultFilePath: join(dir, "vault.json"),
    });
    const multipass = new Multipass({
      appName: "Security Callback Test",
      vault,
      env: {},
      callbackUrl: "https://evil.example/callback",
    });
    await assert.rejects(
      () =>
        multipass.connect(
          { url: mcpServer.resourceUrl, client: { clientId: "client-1" } },
          { authorize: async () => {} },
        ),
      /callbackUrl must be a loopback URL/i,
    );
    assert.equal(provider.authorizeRequests.length, 0);
  } finally {
    await mcpServer.stop();
    await provider.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("security: PKCE verifier/challenge correctness, wrong verifier rejection, and code replay rejection", async () => {
  const rfcVerifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  assert.equal(computeS256Challenge(rfcVerifier), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");

  const pkce = generatePkce();
  assert.match(pkce.verifier, /^[A-Za-z0-9._~-]{43,128}$/);
  assert.equal(pkce.method, "S256");
  assert.equal(pkce.challenge, computeS256Challenge(pkce.verifier));
  const authUrl = new URL(
    buildAuthorizationUrl({
      authorizationEndpoint: "https://auth.example.com/authorize",
      clientId: "client-1",
      redirectUri: "http://127.0.0.1:54321/callback",
      state: generateState(),
      codeChallenge: pkce.challenge,
    }),
  );
  assert.equal(authUrl.searchParams.get("code_challenge"), pkce.challenge);
  assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");

  const fixture = await startSpawnedServer(oauthFixturePath);
  const redirectUri = "http://127.0.0.1:54321/callback";
  const clientId = "mcp-multipass-test-client";
  async function authorize(challenge: string): Promise<string> {
    const url = new URL(`${fixture.baseUrl}/authorize`);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", generateState());
    const response = await fetch(url, { redirect: "manual" });
    assert.equal(response.status, 302);
    const location = response.headers.get("location");
    assert.ok(location);
    const code = new URL(location).searchParams.get("code");
    assert.ok(code);
    return code;
  }
  try {
    const first = generatePkce();
    const firstCode = await authorize(first.challenge);
    await assert.rejects(
      () =>
        exchangeAuthorizationCode({
          tokenEndpoint: `${fixture.baseUrl}/token`,
          clientId,
          code: firstCode,
          redirectUri,
          codeVerifier: generatePkce().verifier,
        }),
      (error: unknown) => error instanceof OAuthError && error.code === "invalid_grant",
    );

    const second = generatePkce();
    const secondCode = await authorize(second.challenge);
    const tokens = await exchangeAuthorizationCode({
      tokenEndpoint: `${fixture.baseUrl}/token`,
      clientId,
      code: secondCode,
      redirectUri,
      codeVerifier: second.verifier,
    });
    assert.ok(tokens.access_token);
    assert.ok(tokens.refresh_token);
    await assert.rejects(
      () =>
        exchangeAuthorizationCode({
          tokenEndpoint: `${fixture.baseUrl}/token`,
          clientId,
          code: secondCode,
          redirectUri,
          codeVerifier: second.verifier,
        }),
      (error: unknown) => error instanceof OAuthError && error.code === "invalid_grant",
    );
  } finally {
    await fixture.stop();
  }
});

test("security: tracked repository files contain no committed secrets or token-like patterns", async () => {
  const patterns: Array<{ name: string; regex: RegExp }> = [
    { name: "private key block", regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
    { name: "GitHub token", regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/ },
    { name: "GitHub fine-grained token", regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/ },
    { name: "AWS access key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
    { name: "Slack token", regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
    { name: "Google API key", regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
    { name: "OpenAI-style key", regex: /\bsk-[A-Za-z0-9]{32,}\b/ },
    { name: "Stripe live key", regex: /\bsk_live_[A-Za-z0-9]{16,}\b/ },
  ];
  const violations: string[] = [];

  // Scan only tracked files: gitignored local env files are allowed by repository policy
  // and must not be read by tests.
  const listed = execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8" });
  const trackedFiles = listed.split("\0").filter((file) => file.length > 0);
  for (const relative of trackedFiles) {
    const baseName = relative.split("/").pop() ?? relative;
    if (/^\.env(\..+)?$/.test(baseName) && baseName !== ".env.example") {
      violations.push(`${relative}: committed env file`);
      continue;
    }
    const absolute = join(repoRoot, relative);
    const info = await stat(absolute);
    if (!info.isFile() || info.size > 2 * 1024 * 1024) continue;
    const text = await readFile(absolute, "utf8");
    for (const pattern of patterns) {
      pattern.regex.lastIndex = 0;
      if (pattern.regex.test(text)) {
        violations.push(`${relative}: ${pattern.name}`);
      }
    }
  }

  assert.deepEqual(violations, [], `secret-like content found: ${violations.join(", ")}`);
});

test("security: web sample API responses never return token values", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-sec-web-"));
  const vaultDir = join(dir, "vault");
  const fixture = await startSpawnedServer(oauthFixturePath);
  const mcpServer = await startAuthGatedMcpServer({ authorizationServerUrl: fixture.baseUrl });
  const web = await startSpawnedServer(webSampleServerPath, {
    WEB_SAMPLE_DISABLE_DOTENV: "1",
    WEB_SAMPLE_VAULT_DIR: vaultDir,
    MASTODON_MCP_URL: "https://mastodon.invalid/mcp",
  });
  try {
    const vault = new TokenVault({
      keyFilePath: join(vaultDir, "vault.key"),
      vaultFilePath: join(vaultDir, "vault.json"),
    });
    const responseTexts: string[] = [];

    const profiles = await fetch(`${web.baseUrl}/api/profiles`);
    responseTexts.push(await profiles.text());

    const started = await postJson(`${web.baseUrl}/api/connections`, {
      connectionId: "security-conn",
      url: mcpServer.resourceUrl,
      scopes: ["mcp:tools"],
      clientId: "mcp-multipass-test-client",
    });
    responseTexts.push(started.text);
    assert.equal(started.status, 200);
    assert.equal(started.body.status, "authorization_required");
    const authUrl = new URL(started.body.authorizationUrl);
    assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
    assert.equal(authUrl.searchParams.get("resource"), mcpServer.resourceUrl);

    await completeAuthorization(started.body.authorizationUrl);
    const attempt = await waitForAttempt(web.baseUrl, started.body.attemptId);
    const attemptResponse = await fetch(`${web.baseUrl}/api/authorizations/${encodeURIComponent(started.body.attemptId)}`);
    responseTexts.push(await attemptResponse.text());
    assert.equal(attempt.connectionId, "security-conn");

    const oldTokens = await vault.getTokens("security-conn");
    assert.ok(oldTokens?.access_token);
    assert.ok(oldTokens?.refresh_token);

    const connectionsResponse = await fetch(`${web.baseUrl}/api/connections`);
    responseTexts.push(await connectionsResponse.text());

    const listed = await postJson(`${web.baseUrl}/api/tools/list`, { connection: "security-conn" });
    responseTexts.push(listed.text);
    assert.equal(listed.status, 200);

    const called = await postJson(`${web.baseUrl}/api/tools/call`, {
      connection: "security-conn",
      tool: "echo",
      arguments: { message: "security web hello" },
    });
    responseTexts.push(called.text);
    assert.equal(called.status, 200);
    assert.equal(called.body.result.content[0].text, "security web hello");

    const refreshed = await postJson(`${web.baseUrl}/api/connections/refresh`, { connection: "security-conn" });
    responseTexts.push(refreshed.text);
    assert.equal(refreshed.status, 200);
    const newTokens = await vault.getTokens("security-conn");
    assert.ok(newTokens?.access_token);
    assert.ok(newTokens?.refresh_token);
    assert.notEqual(newTokens.access_token, oldTokens.access_token);
    assert.notEqual(newTokens.refresh_token, oldTokens.refresh_token);

    const afterRefresh = await postJson(`${web.baseUrl}/api/tools/call`, {
      connection: "security-conn",
      tool: "echo",
      arguments: { message: "security web after refresh" },
    });
    responseTexts.push(afterRefresh.text);
    assert.equal(afterRefresh.status, 200);

    const secrets = [
      oldTokens.access_token,
      oldTokens.refresh_token,
      newTokens.access_token,
      newTokens.refresh_token,
    ].filter((value): value is string => typeof value === "string" && value.length > 0);
    for (const text of responseTexts) {
      for (const secret of secrets) {
        assert.equal(text.includes(secret), false, "web sample API response leaked a token value");
      }
    }
    const rawVault = await readFile(join(vaultDir, "vault.json"), "utf8");
    for (const secret of secrets) {
      assert.equal(rawVault.includes(secret), false, "vault file leaked a token value");
    }
  } finally {
    await web.stop();
    await mcpServer.stop();
    await fixture.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
