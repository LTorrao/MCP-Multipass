import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

export interface PkcePair {
  verifier: string;
  challenge: string;
  method: "S256";
}

export interface TokenSet {
  access_token: string;
  token_type: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  id_token?: string;
  [key: string]: unknown;
}

export class OAuthError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly description?: string;

  constructor(message: string, code = "oauth_error", options: { status?: number; description?: string } = {}) {
    super(message);
    this.name = "OAuthError";
    this.code = code;
    this.status = options.status;
    this.description = options.description;
  }
}

export function computeS256Challenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export function generatePkce(verifier?: string): PkcePair {
  const value = verifier ?? randomBytes(32).toString("base64url");
  return { verifier: value, challenge: computeS256Challenge(value), method: "S256" };
}

export function generateState(byteLength = 32): string {
  return randomBytes(byteLength).toString("base64url");
}

export interface AuthorizationUrlParams {
  authorizationEndpoint: string;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  scope?: string | string[];
  resource?: string;
  extraParams?: Record<string, string>;
}

export function buildAuthorizationUrl(params: AuthorizationUrlParams): string {
  const url = new URL(params.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (params.scope !== undefined) {
    const scopeValue = Array.isArray(params.scope) ? params.scope.join(" ") : params.scope;
    if (scopeValue.length > 0) url.searchParams.set("scope", scopeValue);
  }
  if (params.resource !== undefined && params.resource.length > 0) {
    url.searchParams.set("resource", params.resource);
  }
  if (params.extraParams) {
    for (const [key, value] of Object.entries(params.extraParams)) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

export interface ValidateCallbackOptions {
  expectedState: string;
  expectedIssuer?: string;
  requireIssuer?: boolean;
}

export interface ValidatedCallback {
  code: string;
  state: string;
  issuer?: string;
}

function readParam(
  params: URLSearchParams | Record<string, string | undefined | null>,
  key: string,
): string | undefined {
  if (params instanceof URLSearchParams) {
    const value = params.get(key);
    return value === null ? undefined : value;
  }
  const value = params[key];
  return value === null ? undefined : value;
}

export function validateAuthorizationResponse(
  params: URLSearchParams | Record<string, string | undefined | null>,
  options: ValidateCallbackOptions,
): ValidatedCallback {
  const error = readParam(params, "error");
  if (error) {
    const description = readParam(params, "error_description");
    throw new OAuthError(
      description ? `Authorization failed: ${error} (${description})` : `Authorization failed: ${error}`,
      error,
      { description },
    );
  }
  const state = readParam(params, "state");
  if (!state || state !== options.expectedState) {
    throw new OAuthError("Authorization response state mismatch", "invalid_state");
  }
  const issuer = readParam(params, "iss");
  if (options.expectedIssuer !== undefined) {
    if (issuer !== undefined) {
      if (issuer !== options.expectedIssuer) {
        throw new OAuthError(
          `Authorization response issuer mismatch: expected ${options.expectedIssuer}, got ${issuer}`,
          "invalid_issuer",
        );
      }
    } else if (options.requireIssuer) {
      throw new OAuthError("Authorization response is missing the required issuer (iss) parameter", "missing_issuer");
    }
  }
  const code = readParam(params, "code");
  if (!code) {
    throw new OAuthError("Authorization response is missing the code parameter", "missing_code");
  }
  return { code, state, issuer };
}

async function parseTokenResponse(response: Response): Promise<TokenSet> {
  let body: unknown;
  const text = await response.text();
  try {
    body = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    throw new OAuthError(`Token endpoint returned non-JSON response (HTTP ${response.status})`, "invalid_token_response", {
      status: response.status,
    });
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new OAuthError("Token endpoint returned an invalid JSON payload", "invalid_token_response", {
      status: response.status,
    });
  }
  const record = body as Record<string, unknown>;
  if (!response.ok || typeof record.error === "string") {
    const errorCode = typeof record.error === "string" ? record.error : "token_request_failed";
    const description = typeof record.error_description === "string" ? record.error_description : undefined;
    throw new OAuthError(
      description ? `Token request failed: ${errorCode} (${description})` : `Token request failed: ${errorCode}`,
      errorCode,
      { status: response.status, description },
    );
  }
  if (typeof record.access_token !== "string" || record.access_token.length === 0) {
    throw new OAuthError("Token response is missing access_token", "invalid_token_response", {
      status: response.status,
    });
  }
  const tokenType = typeof record.token_type === "string" && record.token_type.length > 0 ? record.token_type : "Bearer";
  return { ...(record as TokenSet), access_token: record.access_token, token_type: tokenType };
}

export interface ExchangeCodeParams {
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  resource?: string;
  fetchImpl?: typeof fetch;
}

export async function exchangeAuthorizationCode(params: ExchangeCodeParams): Promise<TokenSet> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const body = new URLSearchParams();
  body.set("grant_type", "authorization_code");
  body.set("code", params.code);
  body.set("redirect_uri", params.redirectUri);
  body.set("client_id", params.clientId);
  body.set("code_verifier", params.codeVerifier);
  if (params.clientSecret !== undefined) body.set("client_secret", params.clientSecret);
  if (params.resource !== undefined) body.set("resource", params.resource);
  const response = await fetchImpl(params.tokenEndpoint, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: body.toString(),
    signal: AbortSignal.timeout(15000),
  });
  return await parseTokenResponse(response);
}

export interface RefreshTokenParams {
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  refreshToken: string;
  resource?: string;
  scope?: string | string[];
  fetchImpl?: typeof fetch;
}

export async function refreshAccessToken(params: RefreshTokenParams): Promise<TokenSet> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const body = new URLSearchParams();
  body.set("grant_type", "refresh_token");
  body.set("refresh_token", params.refreshToken);
  body.set("client_id", params.clientId);
  if (params.clientSecret !== undefined) body.set("client_secret", params.clientSecret);
  if (params.resource !== undefined) body.set("resource", params.resource);
  if (params.scope !== undefined) {
    const scopeValue = Array.isArray(params.scope) ? params.scope.join(" ") : params.scope;
    if (scopeValue.length > 0) body.set("scope", scopeValue);
  }
  const response = await fetchImpl(params.tokenEndpoint, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: body.toString(),
    signal: AbortSignal.timeout(15000),
  });
  return await parseTokenResponse(response);
}

export interface DynamicClientRegistrationParams {
  registrationEndpoint: string;
  redirectUris: string[];
  clientName: string;
  scope?: string;
  resource?: string;
  fetchImpl?: typeof fetch;
}

export interface DynamicClientRegistrationResult {
  clientId: string;
  clientSecret?: string;
  registrationResponse: Record<string, unknown>;
}

export async function registerDynamicClient(
  params: DynamicClientRegistrationParams,
): Promise<DynamicClientRegistrationResult> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const payload: Record<string, unknown> = {
    client_name: params.clientName,
    redirect_uris: params.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  };
  if (params.scope !== undefined) payload.scope = params.scope;
  if (params.resource !== undefined) payload.resource = params.resource;
  const response = await fetchImpl(params.registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    throw new OAuthError(`Registration endpoint returned non-JSON response (HTTP ${response.status})`, "invalid_registration_response", {
      status: response.status,
    });
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new OAuthError("Registration endpoint returned an invalid JSON payload", "invalid_registration_response", {
      status: response.status,
    });
  }
  const record = body as Record<string, unknown>;
  if (!response.ok) {
    const errorCode = typeof record.error === "string" ? record.error : "registration_failed";
    throw new OAuthError(`Dynamic client registration failed: ${errorCode}`, errorCode, { status: response.status });
  }
  if (typeof record.client_id !== "string" || record.client_id.length === 0) {
    throw new OAuthError("Registration response is missing client_id", "invalid_registration_response", {
      status: response.status,
    });
  }
  return {
    clientId: record.client_id,
    clientSecret: typeof record.client_secret === "string" ? record.client_secret : undefined,
    registrationResponse: record,
  };
}

export interface LoopbackCallbackOptions {
  host?: string;
  port?: number;
  path?: string;
}

export interface LoopbackCallback {
  redirectUri: string;
  waitForCallback(timeoutMs?: number): Promise<Record<string, string>>;
  close(): Promise<void>;
}

export async function startLoopbackCallbackServer(options: LoopbackCallbackOptions = {}): Promise<LoopbackCallback> {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;
  const path = options.path ?? "/callback";
  let callbackResult: Record<string, string> | null = null;
  let waiter:
    | {
        resolve: (params: Record<string, string>) => void;
        reject: (error: Error) => void;
        timer: NodeJS.Timeout;
      }
    | null = null;

  const settle = (params: Record<string, string>): void => {
    callbackResult = params;
    if (waiter) {
      const current = waiter;
      waiter = null;
      clearTimeout(current.timer);
      current.resolve(params);
    }
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? `${host}:${port}`}`);
    if (req.method !== "GET" || url.pathname !== path) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const params: Record<string, string> = {};
    for (const [key, value] of url.searchParams) params[key] = value;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end("<!doctype html><html><body><p>Authorization complete. You may close this window.</p></body></html>");
    settle(params);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) {
    server.close();
    throw new OAuthError("Loopback callback server did not bind to a port", "loopback_bind_failed");
  }
  const redirectUri = `http://${host}:${address.port}${path}`;

  return {
    redirectUri,
    waitForCallback(timeoutMs = 600000): Promise<Record<string, string>> {
      if (callbackResult) return Promise.resolve(callbackResult);
      if (waiter) {
        return new Promise<Record<string, string>>((resolve, reject) => {
          const existing = waiter;
          const combined = {
            resolve: (params: Record<string, string>) => {
              existing.resolve(params);
              resolve(params);
            },
            reject: (error: Error) => {
              existing.reject(error);
              reject(error);
            },
            timer: existing.timer,
          };
          waiter = combined;
        });
      }
      return new Promise<Record<string, string>>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiter = null;
          reject(new OAuthError("Timed out waiting for the authorization callback", "callback_timeout"));
        }, timeoutMs);
        timer.unref();
        waiter = { resolve, reject, timer };
      });
    },
    async close(): Promise<void> {
      if (waiter) {
        const current = waiter;
        waiter = null;
        clearTimeout(current.timer);
        current.reject(new OAuthError("Loopback callback server closed before receiving a callback", "callback_closed"));
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
