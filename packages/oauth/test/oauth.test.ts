import test from "node:test";
import assert from "node:assert/strict";
import {
  OAuthError,
  buildAuthorizationUrl,
  computeS256Challenge,
  exchangeAuthorizationCode,
  generatePkce,
  generateState,
  refreshAccessToken,
  registerDynamicClient,
  startLoopbackCallbackServer,
  validateAuthorizationResponse,
} from "../src/index.ts";

test("PKCE S256 matches the RFC 7636 test vector", () => {
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  assert.equal(computeS256Challenge(verifier), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
});

test("generatePkce creates a valid verifier and matching challenge", () => {
  const pair = generatePkce();
  assert.match(pair.verifier, /^[A-Za-z0-9._~-]{43,128}$/);
  assert.equal(pair.method, "S256");
  assert.equal(pair.challenge, computeS256Challenge(pair.verifier));
  assert.notEqual(generateState(), generateState());
});

test("buildAuthorizationUrl includes PKCE, state, scope, and resource", () => {
  const url = new URL(
    buildAuthorizationUrl({
      authorizationEndpoint: "https://auth.example.com/authorize",
      clientId: "client-1",
      redirectUri: "http://127.0.0.1:43210/callback",
      scope: ["mcp:tools", "offline_access"],
      state: "state-abc",
      codeChallenge: "challenge-xyz",
      resource: "https://service.example.com/mcp",
    }),
  );
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("client_id"), "client-1");
  assert.equal(url.searchParams.get("redirect_uri"), "http://127.0.0.1:43210/callback");
  assert.equal(url.searchParams.get("code_challenge"), "challenge-xyz");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("state"), "state-abc");
  assert.equal(url.searchParams.get("scope"), "mcp:tools offline_access");
  assert.equal(url.searchParams.get("resource"), "https://service.example.com/mcp");
});

test("validateAuthorizationResponse validates state, errors, and iss", () => {
  const valid = validateAuthorizationResponse(
    { code: "code-1", state: "state-1", iss: "https://auth.example.com" },
    { expectedState: "state-1", expectedIssuer: "https://auth.example.com" },
  );
  assert.equal(valid.code, "code-1");

  assert.throws(
    () => validateAuthorizationResponse({ code: "code-1", state: "wrong" }, { expectedState: "state-1" }),
    /state/i,
  );
  assert.throws(
    () =>
      validateAuthorizationResponse(
        { error: "access_denied", error_description: "User denied" },
        { expectedState: "state-1" },
      ),
    (error: unknown) => error instanceof OAuthError && error.code === "access_denied",
  );
  assert.throws(
    () =>
      validateAuthorizationResponse(
        { code: "code-1", state: "state-1", iss: "https://evil.example.com" },
        { expectedState: "state-1", expectedIssuer: "https://auth.example.com" },
      ),
    /issuer/i,
  );
  assert.throws(
    () =>
      validateAuthorizationResponse(
        { code: "code-1", state: "state-1" },
        { expectedState: "state-1", expectedIssuer: "https://auth.example.com", requireIssuer: true },
      ),
    /issuer/i,
  );
});

test("exchangeAuthorizationCode sends PKCE verifier, client secret, and resource", async () => {
  let capturedBody = "";
  let capturedContentType = "";
  const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
    capturedBody = String(init?.body ?? "");
    capturedContentType = new Headers(init?.headers).get("content-type") ?? "";
    return new Response(
      JSON.stringify({
        access_token: "access-1",
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: "refresh-1",
        scope: "repo read:user",
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  const tokens = await exchangeAuthorizationCode({
    tokenEndpoint: "https://github.com/login/oauth/access_token",
    clientId: "client-1",
    clientSecret: "secret-1",
    code: "code-1",
    redirectUri: "http://127.0.0.1:43210/callback",
    codeVerifier: "verifier-1",
    resource: "https://api.githubcopilot.com/mcp/",
    fetchImpl,
  });
  assert.equal(tokens.access_token, "access-1");
  assert.equal(tokens.refresh_token, "refresh-1");
  assert.match(capturedContentType, /application\/x-www-form-urlencoded/);
  const body = new URLSearchParams(capturedBody);
  assert.equal(body.get("grant_type"), "authorization_code");
  assert.equal(body.get("code"), "code-1");
  assert.equal(body.get("code_verifier"), "verifier-1");
  assert.equal(body.get("client_id"), "client-1");
  assert.equal(body.get("client_secret"), "secret-1");
  assert.equal(body.get("redirect_uri"), "http://127.0.0.1:43210/callback");
  assert.equal(body.get("resource"), "https://api.githubcopilot.com/mcp/");
});

test("refreshAccessToken sends refresh_token and resource, and surfaces OAuth errors", async () => {
  let capturedBody = "";
  const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
    capturedBody = String(init?.body ?? "");
    return new Response(
      JSON.stringify({ access_token: "access-2", token_type: "Bearer", expires_in: 3600, refresh_token: "refresh-2" }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  const tokens = await refreshAccessToken({
    tokenEndpoint: "https://mcp.notion.com/token",
    clientId: "client-1",
    refreshToken: "refresh-1",
    resource: "https://mcp.notion.com/mcp",
    fetchImpl,
  });
  assert.equal(tokens.access_token, "access-2");
  const body = new URLSearchParams(capturedBody);
  assert.equal(body.get("grant_type"), "refresh_token");
  assert.equal(body.get("refresh_token"), "refresh-1");
  assert.equal(body.get("resource"), "https://mcp.notion.com/mcp");

  const failingFetch = (async () =>
    new Response(JSON.stringify({ error: "invalid_grant", error_description: "Token revoked" }), {
      status: 400,
      headers: { "content-type": "application/json" },
    })) as typeof fetch;
  await assert.rejects(
    () =>
      refreshAccessToken({
        tokenEndpoint: "https://mcp.notion.com/token",
        clientId: "client-1",
        refreshToken: "refresh-1",
        fetchImpl: failingFetch,
      }),
    (error: unknown) => error instanceof OAuthError && error.code === "invalid_grant",
  );
});

test("registerDynamicClient posts redirect URIs and returns client credentials", async () => {
  let captured: Record<string, unknown> = {};
  const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
    captured = JSON.parse(String(init?.body ?? "{}"));
    return new Response(JSON.stringify({ client_id: "dynamic-client", client_secret: "dynamic-secret" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const registration = await registerDynamicClient({
    registrationEndpoint: "https://mcp.notion.com/register",
    redirectUris: ["http://127.0.0.1:43210/callback"],
    clientName: "Test App",
    scope: "default",
    resource: "https://mcp.notion.com/mcp",
    fetchImpl,
  });
  assert.equal(registration.clientId, "dynamic-client");
  assert.equal(registration.clientSecret, "dynamic-secret");
  assert.deepEqual(captured.redirect_uris, ["http://127.0.0.1:43210/callback"]);
  assert.equal(captured.client_name, "Test App");
  assert.equal(captured.token_endpoint_auth_method, "none");
});

test("loopback callback server listens on 127.0.0.1 with fixed /callback path", async () => {
  const server = await startLoopbackCallbackServer();
  try {
    assert.match(server.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const waiting = server.waitForCallback(5000);
    const response = await fetch(`${server.redirectUri}?code=abc&state=xyz`);
    assert.equal(response.status, 200);
    const params = await waiting;
    assert.equal(params.code, "abc");
    assert.equal(params.state, "xyz");
  } finally {
    await server.close();
  }
});
