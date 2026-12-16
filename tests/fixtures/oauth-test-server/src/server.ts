import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { findClient, isLoopbackRedirectUri } from "./clients.ts";
import { isValidCodeChallenge, verifyPkce } from "./pkce.ts";

const PORT = Number(process.env.OAUTH_TEST_PORT ?? process.env.PORT ?? "8787");
const HOST = process.env.OAUTH_TEST_HOST ?? "127.0.0.1";
const SERVICE_NAME = "oauth-test-server";
const AUTHORIZATION_CODE_TTL_MS = 5 * 60 * 1000;
const ACCESS_TOKEN_TTL_SECONDS = 3600;
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_SCOPE = "mcp:tools";
const MAX_BODY_BYTES = 64 * 1024;

interface AuthorizationCodeRecord {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  expiresAt: number;
  used: boolean;
}

interface AccessTokenRecord {
  clientId: string;
  scope: string;
  expiresAt: number;
}

interface RefreshTokenRecord {
  clientId: string;
  scope: string;
  expiresAt: number;
  used: boolean;
}

const authorizationCodes = new Map<string, AuthorizationCodeRecord>();
const accessTokens = new Map<string, AccessTokenRecord>();
const refreshTokens = new Map<string, RefreshTokenRecord>();

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

function corsHeaders(req: IncomingMessage): Record<string, string> {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : "*";
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, authorization",
    vary: "Origin",
  };
}

function sendJson(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  payload: unknown,
  extra?: Record<string, string>,
): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    pragma: "no-cache",
    ...corsHeaders(req),
    ...extra,
  });
  res.end(body);
}

function sendEmpty(req: IncomingMessage, res: ServerResponse, status: number): void {
  res.writeHead(status, corsHeaders(req));
  res.end();
}

function sendOAuthError(
  req: IncomingMessage,
  res: ServerResponse,
  status: number,
  error: string,
  description: string,
): void {
  sendJson(req, res, status, { error, error_description: description });
}

class BodyTooLargeError extends Error {}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_BODY_BYTES) {
      throw new BodyTooLargeError("Request body too large");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function issuerFor(req: IncomingMessage): string {
  return `http://${req.headers.host ?? `${HOST}:${PORT}`}`;
}

function redirectWithError(
  req: IncomingMessage,
  res: ServerResponse,
  redirectUri: string,
  error: string,
  description: string,
  state: string | null,
): void {
  const location = new URL(redirectUri);
  location.searchParams.set("error", error);
  location.searchParams.set("error_description", description);
  if (state !== null) {
    location.searchParams.set("state", state);
  }
  res.writeHead(302, { location: location.toString(), "cache-control": "no-store", ...corsHeaders(req) });
  res.end();
}

function handleAuthorize(req: IncomingMessage, res: ServerResponse, url: URL): void {
  const params = url.searchParams;
  const responseType = params.get("response_type");
  const clientId = params.get("client_id");
  const redirectUri = params.get("redirect_uri");
  const codeChallenge = params.get("code_challenge");
  const codeChallengeMethod = params.get("code_challenge_method");
  const state = params.get("state");
  const requestedScope = params.get("scope");
  const scope = requestedScope && requestedScope.trim().length > 0 ? requestedScope.trim() : DEFAULT_SCOPE;

  if (responseType !== "code") {
    sendOAuthError(req, res, 400, "unsupported_response_type", "Only response_type=code is supported.");
    return;
  }
  if (clientId === null || findClient(clientId) === undefined) {
    sendOAuthError(req, res, 400, "invalid_client", "Unknown client_id.");
    return;
  }
  if (redirectUri === null || !isLoopbackRedirectUri(redirectUri)) {
    sendOAuthError(
      req,
      res,
      400,
      "invalid_request",
      "redirect_uri must be a loopback URI of the form http://127.0.0.1:<port>/callback.",
    );
    return;
  }
  if (codeChallenge === null || codeChallenge.length === 0) {
    redirectWithError(req, res, redirectUri, "invalid_request", "Missing PKCE code_challenge.", state);
    return;
  }
  if (codeChallengeMethod !== "S256") {
    redirectWithError(req, res, redirectUri, "invalid_request", "code_challenge_method must be S256.", state);
    return;
  }
  if (!isValidCodeChallenge(codeChallenge)) {
    redirectWithError(req, res, redirectUri, "invalid_request", "Malformed PKCE code_challenge.", state);
    return;
  }

  const code = randomToken();
  authorizationCodes.set(code, {
    clientId,
    redirectUri,
    codeChallenge,
    scope,
    expiresAt: Date.now() + AUTHORIZATION_CODE_TTL_MS,
    used: false,
  });

  const location = new URL(redirectUri);
  location.searchParams.set("code", code);
  if (state !== null) {
    location.searchParams.set("state", state);
  }
  res.writeHead(302, { location: location.toString(), "cache-control": "no-store", ...corsHeaders(req) });
  res.end();
}

async function parseTokenParams(req: IncomingMessage): Promise<Record<string, string> | null> {
  const contentType = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  let raw: string;
  try {
    raw = await readBody(req);
  } catch (error) {
    if (error instanceof BodyTooLargeError) {
      return null;
    }
    throw error;
  }
  if (contentType === "application/json") {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return null;
      }
      const result: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string") {
          result[key] = value;
        }
      }
      return result;
    } catch {
      return null;
    }
  }
  if (contentType === "application/x-www-form-urlencoded" || contentType === "") {
    const result: Record<string, string> = {};
    for (const [key, value] of new URLSearchParams(raw)) {
      result[key] = value;
    }
    return result;
  }
  return null;
}

function issueTokens(clientId: string, scope: string): Record<string, unknown> {
  const accessToken = randomToken();
  const refreshToken = randomToken();
  accessTokens.set(accessToken, {
    clientId,
    scope,
    expiresAt: Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1000,
  });
  refreshTokens.set(refreshToken, {
    clientId,
    scope,
    expiresAt: Date.now() + REFRESH_TOKEN_TTL_MS,
    used: false,
  });
  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: ACCESS_TOKEN_TTL_SECONDS,
    refresh_token: refreshToken,
    scope,
  };
}

async function handleToken(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const params = await parseTokenParams(req);
  if (params === null) {
    sendOAuthError(req, res, 400, "invalid_request", "Expected form-encoded or JSON token request body.");
    return;
  }

  const grantType = params.grant_type;
  const clientId = params.client_id;
  if (clientId === undefined || findClient(clientId) === undefined) {
    sendOAuthError(req, res, 401, "invalid_client", "Unknown client_id.");
    return;
  }

  if (grantType === "authorization_code") {
    const code = params.code;
    const redirectUri = params.redirect_uri;
    const verifier = params.code_verifier;
    if (!code || !redirectUri || !verifier) {
      sendOAuthError(req, res, 400, "invalid_request", "code, redirect_uri and code_verifier are required.");
      return;
    }
    const record = authorizationCodes.get(code);
    if (!record || record.used || record.expiresAt <= Date.now()) {
      sendOAuthError(req, res, 400, "invalid_grant", "Authorization code is invalid, expired, or already used.");
      return;
    }
    if (record.clientId !== clientId) {
      sendOAuthError(req, res, 400, "invalid_grant", "Authorization code was issued to a different client.");
      return;
    }
    if (record.redirectUri !== redirectUri) {
      sendOAuthError(req, res, 400, "invalid_grant", "redirect_uri does not match the authorization request.");
      return;
    }
    // Burn the code on the first exchange attempt to prevent replay or verifier brute force.
    record.used = true;
    if (!verifyPkce(verifier, record.codeChallenge)) {
      sendOAuthError(req, res, 400, "invalid_grant", "PKCE code_verifier does not match code_challenge.");
      return;
    }
    authorizationCodes.delete(code);
    sendJson(req, res, 200, issueTokens(clientId, record.scope));
    return;
  }

  if (grantType === "refresh_token") {
    const refreshToken = params.refresh_token;
    if (!refreshToken) {
      sendOAuthError(req, res, 400, "invalid_request", "refresh_token is required.");
      return;
    }
    const record = refreshTokens.get(refreshToken);
    if (!record || record.used || record.expiresAt <= Date.now()) {
      sendOAuthError(req, res, 400, "invalid_grant", "Refresh token is invalid, expired, or already used.");
      return;
    }
    if (record.clientId !== clientId) {
      sendOAuthError(req, res, 400, "invalid_grant", "Refresh token was issued to a different client.");
      return;
    }
    record.used = true;
    refreshTokens.delete(refreshToken);
    sendJson(req, res, 200, issueTokens(clientId, record.scope));
    return;
  }

  sendOAuthError(req, res, 400, "unsupported_grant_type", `Unsupported grant_type: ${grantType ?? "(missing)"}`);
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? `${HOST}:${PORT}`}`);
  const pathname = url.pathname;

  if (method === "OPTIONS") {
    sendEmpty(req, res, 204);
    return;
  }

  if (pathname === "/health" && method === "GET") {
    sendJson(req, res, 200, { status: "ok", service: SERVICE_NAME });
    return;
  }

  if (pathname === "/.well-known/oauth-authorization-server" && method === "GET") {
    const issuer = issuerFor(req);
    sendJson(req, res, 200, {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      scopes_supported: [DEFAULT_SCOPE],
    });
    return;
  }

  if (pathname === "/authorize") {
    if (method !== "GET") {
      sendOAuthError(req, res, 405, "invalid_request", "Use GET for /authorize.");
      return;
    }
    handleAuthorize(req, res, url);
    return;
  }

  if (pathname === "/token") {
    if (method !== "POST") {
      sendOAuthError(req, res, 405, "invalid_request", "Use POST for /token.");
      return;
    }
    await handleToken(req, res);
    return;
  }

  sendJson(req, res, 404, { error: "not_found", message: `No route for ${method} ${pathname}` });
}

const server = createServer((req, res) => {
  handleRequest(req, res).catch((error) => {
    console.error("Unhandled request error:", error);
    if (!res.headersSent) {
      sendJson(req, res, 500, { error: "server_error", error_description: "Internal error" });
    } else {
      res.end();
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`${SERVICE_NAME} listening on http://${HOST}:${PORT}`);
});

function shutdown(): void {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
