import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHostedStatelessUserHandler } from "../src/hosted/stateless.ts";

const origin = "https://users.example.test";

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

interface RequestOptions {
  browserOrigin?: string | null;
  url?: string;
  contentType?: string | null;
  body?: string;
}

function request(method: string, path: string, options: RequestOptions = {}): Request {
  const headers = new Headers();
  const browserOrigin = options.browserOrigin === undefined ? origin : options.browserOrigin;
  if (method !== "GET" && browserOrigin !== null) headers.set("origin", browserOrigin);
  const contentType = options.contentType === undefined ? "application/json" : options.contentType;
  if (contentType !== null) headers.set("content-type", contentType);
  return new Request(options.url ?? `${origin}${path}`, {
    method,
    headers,
    body: options.body,
  });
}

async function jsonBody(response: Response): Promise<Record<string, any>> {
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  return JSON.parse(await response.text()) as Record<string, any>;
}

interface FakeStackOverflowOAuth {
  baseUrl: string;
  authorizationRequests: URLSearchParams[];
  tokenRequests: URLSearchParams[];
  reject: boolean;
  stop(): Promise<void>;
}

async function startFakeStackOverflowOAuth(
  options: { requireClientSecret?: string } = {},
): Promise<FakeStackOverflowOAuth> {
  const authorizationRequests: URLSearchParams[] = [];
  const tokenRequests: URLSearchParams[] = [];
  const pending = new Map<string, { challenge: string; redirectUri: string; clientId: string }>();
  let codeCounter = 0;
  let baseUrl = "";
  const fake: FakeStackOverflowOAuth = {
    baseUrl: "",
    authorizationRequests,
    tokenRequests,
    reject: false,
    stop: async () => undefined,
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/authorize") {
      const params = url.searchParams;
      authorizationRequests.push(new URLSearchParams(params));
      const redirectUri = params.get("redirect_uri") ?? "";
      const state = params.get("state") ?? "";
      if (
        params.get("response_type") !== "code" ||
        (params.get("client_id") ?? "").length === 0 ||
        redirectUri.length === 0 ||
        state.length === 0 ||
        params.get("code_challenge_method") !== "S256" ||
        (params.get("code_challenge") ?? "").length === 0
      ) {
        jsonResponse(res, 400, { error: "invalid_request" });
        return;
      }
      const code = `so-code-${++codeCounter}`;
      pending.set(code, {
        challenge: params.get("code_challenge") ?? "",
        redirectUri,
        clientId: params.get("client_id") ?? "",
      });
      const location = new URL(redirectUri);
      location.searchParams.set("code", code);
      location.searchParams.set("state", state);
      res.writeHead(302, { location: location.toString() });
      res.end();
      return;
    }
    if (req.method === "POST" && url.pathname === "/token") {
      const form = new URLSearchParams((await readBody(req)).toString("utf8"));
      tokenRequests.push(form);
      if (fake.reject) {
        jsonResponse(res, 400, { error: "invalid_grant", error_description: "authorization code is invalid" });
        return;
      }
      if (options.requireClientSecret !== undefined && form.get("client_secret") !== options.requireClientSecret) {
        jsonResponse(res, 401, { error: "invalid_client" });
        return;
      }
      const code = form.get("code") ?? "";
      const entry = pending.get(code);
      const verifier = form.get("code_verifier") ?? "";
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      if (
        form.get("grant_type") !== "authorization_code" ||
        entry === undefined ||
        form.get("redirect_uri") !== entry.redirectUri ||
        form.get("client_id") !== entry.clientId ||
        challenge !== entry.challenge
      ) {
        jsonResponse(res, 400, { error: "invalid_grant" });
        return;
      }
      pending.delete(code);
      jsonResponse(res, 200, {
        access_token: `so-access-token-${code}`,
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: `so-refresh-token-${code}`,
        scope: "mcp:tools",
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/.well-known/oauth-authorization-server") {
      jsonResponse(res, 200, {
        issuer: baseUrl,
        authorization_endpoint: `${baseUrl}/authorize`,
        token_endpoint: `${baseUrl}/token`,
        scopes_supported: ["mcp:tools"],
        code_challenge_methods_supported: ["S256"],
      });
      return;
    }
    jsonResponse(res, 404, { error: "not_found" });
  });
  baseUrl = await listen(server);
  fake.baseUrl = baseUrl;
  fake.stop = async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return fake;
}

interface FakeStackOverflowMcp {
  baseUrl: string;
  metadataRequests: string[];
  stop(): Promise<void>;
}

async function startFakeStackOverflowMcp(options: {
  serveMetadata: boolean;
  oauthBaseUrl?: string;
}): Promise<FakeStackOverflowMcp> {
  const metadataRequests: string[] = [];
  let baseUrl = "";
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
    metadataRequests.push(url.pathname);
    if (
      options.serveMetadata &&
      options.oauthBaseUrl !== undefined &&
      req.method === "GET" &&
      url.pathname === "/.well-known/oauth-protected-resource/mcp"
    ) {
      jsonResponse(res, 200, {
        resource: `${baseUrl}/mcp`,
        authorization_servers: [options.oauthBaseUrl],
        scopes_supported: ["mcp:tools"],
      });
      return;
    }
    jsonResponse(res, 404, { error: "not_found" });
  });
  baseUrl = await listen(server);
  return {
    baseUrl,
    metadataRequests,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function authorizeAndExchange(
  handler: (request: Request) => Promise<Response>,
  options: { includeState?: boolean } = {},
): Promise<{ started: Record<string, any>; code: string; tokenResponse: Response }> {
  const start = await handler(request("POST", "/api/user/stackoverflow/signin/start", { contentType: null }));
  assert.equal(start.status, 200);
  const started = await jsonBody(start);
  const authorize = await fetch(String(started.authorizationUrl), { redirect: "manual" });
  assert.equal(authorize.status, 302);
  const callback = new URL(authorize.headers.get("location") ?? "");
  const code = callback.searchParams.get("code") ?? "";
  assert.ok(code.length > 0);
  assert.equal(callback.searchParams.get("state"), started.state);
  const tokenBody: Record<string, unknown> = {
    code,
    code_verifier: started.codeVerifier,
    redirect_uri: started.redirectUri,
  };
  if (options.includeState !== false) tokenBody.state = started.state;
  const tokenResponse = await handler(
    request("POST", "/api/user/stackoverflow/token", { body: JSON.stringify(tokenBody) }),
  );
  return { started, code, tokenResponse };
}

test("stateless Stack Overflow sign-in starts PKCE and exchanges the code without server state", async () => {
  const oauth = await startFakeStackOverflowOAuth();
  const vaultRoot = await mkdtemp(join(tmpdir(), "web-sample-so-signin-"));
  const vaultDir = join(vaultRoot, "vault");
  const handler = createHostedStatelessUserHandler({
    origin,
    env: {
      STACKOVERFLOW_AUTHORIZATION_URL: `${oauth.baseUrl}/authorize`,
      STACKOVERFLOW_TOKEN_URL: `${oauth.baseUrl}/token`,
      STACKOVERFLOW_CLIENT_ID: "so-client-1",
      STACKOVERFLOW_SCOPES: "mcp:tools search",
      HOSTED_USER_VAULT_DIR: vaultDir,
    },
  });
  try {
    const { started, code, tokenResponse } = await authorizeAndExchange(handler);

    assert.equal(typeof started.authorizationUrl, "string");
    assert.equal(typeof started.state, "string");
    assert.ok(started.state.length >= 16);
    assert.equal(typeof started.codeVerifier, "string");
    assert.ok(started.codeVerifier.length >= 32);
    assert.equal(started.redirectUri, `${origin}/user.html`);

    const authUrl = new URL(started.authorizationUrl);
    assert.equal(authUrl.origin + authUrl.pathname, `${oauth.baseUrl}/authorize`);
    assert.equal(authUrl.searchParams.get("response_type"), "code");
    assert.equal(authUrl.searchParams.get("client_id"), "so-client-1");
    assert.equal(authUrl.searchParams.get("redirect_uri"), `${origin}/user.html`);
    assert.equal(authUrl.searchParams.get("state"), started.state);
    assert.equal(authUrl.searchParams.get("code_challenge_method"), "S256");
    assert.equal(
      authUrl.searchParams.get("code_challenge"),
      createHash("sha256").update(started.codeVerifier).digest("base64url"),
    );
    assert.equal(authUrl.searchParams.get("scope"), "mcp:tools search");

    assert.equal(tokenResponse.status, 200);
    const token = await jsonBody(tokenResponse);
    assert.equal(token.access_token, `so-access-token-${code}`);
    assert.equal(token.token_type, "Bearer");
    assert.equal(token.expires_in, 3600);
    assert.equal(token.refresh_token, `so-refresh-token-${code}`);

    const sent = oauth.tokenRequests[0];
    assert.ok(sent !== undefined);
    assert.equal(sent.get("grant_type"), "authorization_code");
    assert.equal(sent.get("code"), code);
    assert.equal(sent.get("code_verifier"), started.codeVerifier);
    assert.equal(sent.get("client_id"), "so-client-1");
    assert.equal(sent.get("redirect_uri"), `${origin}/user.html`);
    assert.equal(sent.get("client_secret"), null);

    // Each request generates fresh PKCE/state and nothing is stored server-side.
    const start2 = await handler(request("POST", "/api/user/stackoverflow/signin/start", { contentType: null }));
    assert.equal(start2.status, 200);
    const started2 = await jsonBody(start2);
    assert.notEqual(started2.state, started.state);
    assert.notEqual(started2.codeVerifier, started.codeVerifier);
    assert.equal(existsSync(vaultDir), false);
    assert.deepEqual(await readdir(vaultRoot), []);
  } finally {
    await oauth.stop();
    await rm(vaultRoot, { recursive: true, force: true });
  }
});

test("stateless Stack Overflow sign-in discovers endpoints and scopes from the MCP metadata", async () => {
  const oauth = await startFakeStackOverflowOAuth();
  const mcp = await startFakeStackOverflowMcp({ serveMetadata: true, oauthBaseUrl: oauth.baseUrl });
  const handler = createHostedStatelessUserHandler({
    origin,
    env: {
      STACKOVERFLOW_MCP_URL: `${mcp.baseUrl}/mcp`,
      STACKOVERFLOW_CLIENT_ID: "discovered-client",
    },
  });
  try {
    const { started, code, tokenResponse } = await authorizeAndExchange(handler);
    const authUrl = new URL(started.authorizationUrl);
    assert.equal(authUrl.origin + authUrl.pathname, `${oauth.baseUrl}/authorize`);
    assert.equal(authUrl.searchParams.get("client_id"), "discovered-client");
    assert.equal(authUrl.searchParams.get("scope"), "mcp:tools");
    assert.ok(mcp.metadataRequests.includes("/.well-known/oauth-protected-resource/mcp"));

    assert.equal(tokenResponse.status, 200);
    const token = await jsonBody(tokenResponse);
    assert.equal(token.access_token, `so-access-token-${code}`);
    assert.equal(oauth.tokenRequests[0]?.get("client_id"), "discovered-client");
  } finally {
    await oauth.stop();
    await mcp.stop();
  }
});

test("stateless Stack Overflow token exchange maps provider rejection to 401 without echoing tokens", async () => {
  const oauth = await startFakeStackOverflowOAuth();
  oauth.reject = true;
  const handler = createHostedStatelessUserHandler({
    origin,
    env: {
      STACKOVERFLOW_AUTHORIZATION_URL: `${oauth.baseUrl}/authorize`,
      STACKOVERFLOW_TOKEN_URL: `${oauth.baseUrl}/token`,
      STACKOVERFLOW_CLIENT_ID: "so-client-1",
    },
  });
  try {
    const { started, code, tokenResponse } = await authorizeAndExchange(handler);
    assert.equal(tokenResponse.status, 401);
    const text = await tokenResponse.text();
    assert.deepEqual(JSON.parse(text), { error: "provider_unauthorized" });
    assert.equal(text.includes(code), false);
    assert.equal(text.includes(String(started.codeVerifier)), false);
    assert.equal(text.includes("invalid_grant"), false);
  } finally {
    await oauth.stop();
  }
});

test("stateless Stack Overflow token exchange forwards an optional client secret without echoing it", async () => {
  const secret = "so-client-secret-value";
  const oauth = await startFakeStackOverflowOAuth({ requireClientSecret: secret });
  const envBase = {
    STACKOVERFLOW_AUTHORIZATION_URL: `${oauth.baseUrl}/authorize`,
    STACKOVERFLOW_TOKEN_URL: `${oauth.baseUrl}/token`,
    STACKOVERFLOW_CLIENT_ID: "so-client-1",
  };
  const withoutSecret = createHostedStatelessUserHandler({ origin, env: envBase });
  const withSecret = createHostedStatelessUserHandler({
    origin,
    env: { ...envBase, STACKOVERFLOW_CLIENT_SECRET: secret },
  });
  try {
    // The provider rejects a confidential client request that has no secret.
    const rejected = await authorizeAndExchange(withoutSecret);
    assert.equal(rejected.tokenResponse.status, 401);
    assert.deepEqual(await rejected.tokenResponse.json(), { error: "provider_unauthorized" });

    // With the secret configured the exchange succeeds and never returns the secret.
    const accepted = await authorizeAndExchange(withSecret, { includeState: false });
    assert.equal(accepted.tokenResponse.status, 200);
    const text = await accepted.tokenResponse.text();
    assert.equal(text.includes(secret), false);
    const token = JSON.parse(text) as Record<string, unknown>;
    assert.equal(token.access_token, `so-access-token-${accepted.code}`);
    assert.equal(oauth.tokenRequests.at(-1)?.get("client_secret"), secret);
  } finally {
    await oauth.stop();
  }
});

test("stateless Stack Overflow sign-in fails clearly when authorization metadata or client id is unavailable", async () => {
  const mcp = await startFakeStackOverflowMcp({ serveMetadata: false });
  const noMetadata = createHostedStatelessUserHandler({
    origin,
    env: { STACKOVERFLOW_MCP_URL: `${mcp.baseUrl}/mcp`, STACKOVERFLOW_CLIENT_ID: "so-client-1" },
  });
  const noClientId = createHostedStatelessUserHandler({
    origin,
    env: {
      STACKOVERFLOW_AUTHORIZATION_URL: "https://auth.stackoverflow.example/authorize",
      STACKOVERFLOW_TOKEN_URL: "https://auth.stackoverflow.example/token",
    },
  });
  try {
    const start = await noMetadata(request("POST", "/api/user/stackoverflow/signin/start", { contentType: null }));
    assert.equal(start.status, 503);
    assert.deepEqual(await jsonBody(start), { error: "stackoverflow_signin_unavailable" });
    assert.ok(mcp.metadataRequests.includes("/.well-known/oauth-protected-resource/mcp"));

    const token = await noMetadata(
      request("POST", "/api/user/stackoverflow/token", {
        body: JSON.stringify({
          code: "so-code-1",
          code_verifier: "verifier",
          redirect_uri: `${origin}/user.html`,
        }),
      }),
    );
    assert.equal(token.status, 503);
    assert.deepEqual(await jsonBody(token), { error: "stackoverflow_signin_unavailable" });

    const missingClient = await noClientId(
      request("POST", "/api/user/stackoverflow/signin/start", { contentType: null }),
    );
    assert.equal(missingClient.status, 503);
    assert.deepEqual(await jsonBody(missingClient), { error: "stackoverflow_signin_unavailable" });
  } finally {
    await mcp.stop();
  }
});

test("stateless Stack Overflow sign-in enforces origin, method, JSON and field guards", async () => {
  const handler = createHostedStatelessUserHandler({
    origin,
    env: {
      STACKOVERFLOW_AUTHORIZATION_URL: "https://auth.stackoverflow.example/authorize",
      STACKOVERFLOW_TOKEN_URL: "https://auth.stackoverflow.example/token",
      STACKOVERFLOW_CLIENT_ID: "so-client-1",
    },
  });

  // Requests outside the configured HTTPS origin are forbidden.
  for (const url of [
    "http://users.example.test/api/user/stackoverflow/signin/start",
    "https://other.example.test/api/user/stackoverflow/signin/start",
    "https://users.example.test.evil.test/api/user/stackoverflow/signin/start",
  ]) {
    const forbidden = await handler(
      request("POST", "/api/user/stackoverflow/signin/start", { url, contentType: null }),
    );
    assert.equal(forbidden.status, 403);
    assert.deepEqual(await jsonBody(forbidden), { error: "forbidden" });
  }

  // State-changing requests require the exact browser origin.
  for (const path of ["/api/user/stackoverflow/signin/start", "/api/user/stackoverflow/token"]) {
    for (const browserOrigin of [null, "null", "https://other.example.test"] as Array<string | null>) {
      const forbidden = await handler(
        request("POST", path, {
          browserOrigin,
          contentType: null,
          body: JSON.stringify({ code: "c", code_verifier: "v", redirect_uri: `${origin}/user.html` }),
        }),
      );
      assert.equal(forbidden.status, 403);
      assert.deepEqual(await jsonBody(forbidden), { error: "forbidden" });
    }
  }

  // Only POST is allowed.
  for (const path of ["/api/user/stackoverflow/signin/start", "/api/user/stackoverflow/token"]) {
    const wrongMethod = await handler(request("GET", path));
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get("allow"), "POST");
    assert.deepEqual(await jsonBody(wrongMethod), { error: "method_not_allowed" });
  }

  // Token exchange rejects missing/wrong content type, malformed JSON and missing fields.
  const validBody = JSON.stringify({
    code: "c",
    code_verifier: "v",
    redirect_uri: `${origin}/user.html`,
  });
  for (const contentType of [null, "text/plain"]) {
    const badType = await handler(
      request("POST", "/api/user/stackoverflow/token", { contentType, body: validBody }),
    );
    assert.equal(badType.status, 400);
  }
  const malformed = await handler(request("POST", "/api/user/stackoverflow/token", { body: "{not json" }));
  assert.equal(malformed.status, 400);
  const arrayBody = await handler(request("POST", "/api/user/stackoverflow/token", { body: "[]" }));
  assert.equal(arrayBody.status, 400);

  const missingCases: Array<Record<string, unknown>> = [
    {},
    { code_verifier: "v", redirect_uri: `${origin}/user.html` },
    { code: "c", redirect_uri: `${origin}/user.html` },
    { code: "c", code_verifier: "v" },
    { code: "c", code_verifier: "v", redirect_uri: `${origin}/user.html`, state: 7 },
    { code: "c", code_verifier: "v", redirect_uri: `${origin}/user.html`, state: "" },
  ];
  for (const payload of missingCases) {
    const response = await handler(
      request("POST", "/api/user/stackoverflow/token", { body: JSON.stringify(payload) }),
    );
    assert.equal(response.status, 400);
    assert.deepEqual(await jsonBody(response), { error: "invalid_request" });
  }
});

test("hosted user page is static, neutral, session-scoped and leaves the local app unchanged", async () => {
  const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
  const webSampleDir = fileURLToPath(new URL("../", import.meta.url));

  const userHtml = await readFile(join(publicDir, "user.html"), "utf8");
  const userJs = await readFile(join(publicDir, "user.js"), "utf8");
  const userCss = await readFile(join(publicDir, "user.css"), "utf8");
  const indexHtml = await readFile(join(publicDir, "index.html"), "utf8");
  const appJs = await readFile(join(publicDir, "app.js"), "utf8");
  const stylesCss = await readFile(join(publicDir, "styles.css"), "utf8");

  // The page is served from public/ and loads the shared home stylesheet first,
  // then its own hosted additions.
  assert.ok(userHtml.includes('src="/user.js"'));
  const stylesLink = userHtml.indexOf('href="/styles.css"');
  const userCssLink = userHtml.indexOf('href="/user.css"');
  assert.ok(stylesLink !== -1, "user.html must link /styles.css");
  assert.ok(userCssLink !== -1, "user.html must link /user.css");
  assert.ok(stylesLink < userCssLink, "styles.css must be linked before user.css");

  // The hosted page restores the local home structure: site header with logo and
  // nav, wide main, and the four service cards in the home grid.
  assert.ok(userHtml.includes('<link rel="icon" href="/icon.png" type="image/png" />'));
  assert.ok(userHtml.includes('<body class="blog-body">'));
  assert.ok(userHtml.includes('class="site-header"'));
  assert.ok(userHtml.includes('class="site-logo" src="/icon.png"'));
  assert.ok(userHtml.includes('class="site-nav"'));
  assert.ok(userHtml.includes('<main class="blog-main blog-main-wide">'));
  assert.ok(userHtml.includes('class="service-grid"'));
  for (const sectionClass of ["papers-section", "github-section", "bluesky-section", "stackoverflow-section"]) {
    assert.ok(userHtml.includes(`section class="${sectionClass}"`), `missing ${sectionClass}`);
  }

  // Every hosted id the user script wires keeps working.
  const hostedIds = [
    "sign-out",
    "github-sign-in",
    "github-device",
    "github-verification-link",
    "github-user-code",
    "github-device-status",
    "github-message",
    "github-profile",
    "github-login",
    "github-repos",
    "stackoverflow-sign-in",
    "stackoverflow-message",
    "stackoverflow-search",
    "stackoverflow-search-form",
    "stackoverflow-query",
    "stackoverflow-search-status",
    "stackoverflow-results",
    "papers-status",
    "papers-list",
    "bluesky-status",
    "bluesky-list",
  ];
  for (const id of hostedIds) {
    assert.ok(userHtml.includes(`id="${id}"`), `missing id: ${id}`);
  }

  // Papers and Bluesky load public feeds over hosted endpoints and render into
  // their own status + list elements, without interactive controls.
  const papersSection = userHtml.slice(
    userHtml.indexOf('class="papers-section"'),
    userHtml.indexOf('class="github-section"'),
  );
  const blueskySection = userHtml.slice(
    userHtml.indexOf('class="bluesky-section"'),
    userHtml.indexOf('class="stackoverflow-section"'),
  );
  for (const [feedSection, listId] of [
    [papersSection, "papers-list"],
    [blueskySection, "bluesky-list"],
  ] as const) {
    assert.ok(feedSection.includes('class="hint"'), "feed card must carry a status hint");
    assert.ok(feedSection.includes(`id="${listId}"`), `feed card must carry ${listId}`);
    assert.equal(feedSection.includes("<button"), false, "feed card must not add controls");
    assert.equal(/local demo/.test(feedSection), false, "feed card must not keep the placeholder copy");
  }

  // The hosted script fetches both public feeds from same-origin endpoints and
  // renders them through the safe href helper without innerHTML.
  assert.ok(userJs.includes('"/api/user/papers"'));
  assert.ok(userJs.includes('"/api/user/bluesky"'));
  assert.ok(userJs.includes("safeHref"));
  assert.ok(userJs.includes('parsed.protocol === "https:" || parsed.protocol === "http:"'));
  assert.ok(userJs.includes("papers-list") || userJs.includes("papersList"));
  assert.ok(userJs.includes("blueskyList"));

  // The shared home skin (Satin Console grid skin) is untouched and still drives
  // the hosted page through the shared classes.
  assert.ok(stylesCss.includes(".blog-main-wide"));
  assert.ok(stylesCss.includes(".service-grid"));
  assert.ok(stylesCss.includes("body:has(.blog-main-wide > .service-grid)"));
  // Hosted additions must not shrink the wide home layout again.
  assert.equal(userCss.includes("max-width: 60rem"), false);

  // Tokens stay in browser sessionStorage; every API call targets same-origin /api/user/*.
  assert.ok(userJs.includes("sessionStorage"));
  assert.ok(userJs.includes("hosted-user:github-token"));
  assert.ok(userJs.includes("hosted-user:stackoverflow-token"));
  assert.ok(userJs.includes("removeItem"));
  assert.ok(userJs.includes("Bearer"));
  const apiPaths = [...userJs.matchAll(/["'`](\/api\/[^"'`]*)["'`]/g)].map((match) => match[1] ?? "");
  assert.ok(apiPaths.length >= 4);
  for (const path of apiPaths) assert.ok(path.startsWith("/api/user/"), `unexpected API path: ${path}`);
  assert.equal(/https?:\/\/[^"'`\s]*\/api\//.test(userJs), false);

  // Provider data is rendered as text, never as markup.
  assert.equal(userJs.includes("innerHTML"), false);

  // The user script must be valid standalone JavaScript.
  const syntax = spawnSync(process.execPath, ["--check", join(publicDir, "user.js")], { encoding: "utf8" });
  assert.equal(syntax.status, 0, syntax.stderr);

  // The local app page and script keep their original behavior expectations.
  assert.ok(indexHtml.includes('<script type="module" src="/app.js"></script>'));
  assert.ok(indexHtml.includes('href="/styles.css"'));
  assert.ok(indexHtml.includes("Integrations"));
  assert.equal(indexHtml.includes("user.js"), false);
  assert.ok(appJs.includes("/api/connections"));
  assert.ok(appJs.includes("/api/tools/call"));
  assert.equal(appJs.includes("/api/user/"), false);

  // Vercel serves the hosted page at the deployment root and keeps the API rewrite.
  const vercel = JSON.parse(await readFile(join(webSampleDir, "vercel.json"), "utf8")) as {
    routes?: Array<{ src: string; dest: string }>;
  };
  const routes = vercel.routes ?? [];
  assert.ok(routes.some((route) => route.src === "^/$" && route.dest === "/user.html"));
  assert.ok(
    routes.some((route) => route.src === "^/api/user/(.*)$" && route.dest === "/api/user/[...path]"),
  );

  // Neutral naming: the hosted user surface never mentions the excluded role label.
  const forbidden = new RegExp(["ju", "dge"].join(""), "i");
  const hostedSources = await readdir(join(webSampleDir, "src", "hosted"));
  const hostedTests = (await readdir(join(webSampleDir, "test"))).filter(
    (name) => name.startsWith("hosted-") && name.endsWith(".test.ts"),
  );
  const neutralFiles = [
    join(publicDir, "user.html"),
    join(publicDir, "user.js"),
    join(publicDir, "user.css"),
    join(webSampleDir, "src", "vercel", "entry.ts"),
    ...hostedSources.map((name) => join(webSampleDir, "src", "hosted", name)),
    ...hostedTests.map((name) => join(webSampleDir, "test", name)),
  ];
  for (const file of neutralFiles) {
    const content = await readFile(file, "utf8");
    assert.equal(forbidden.test(content), false, `${file} contains the excluded role label`);
  }
});
