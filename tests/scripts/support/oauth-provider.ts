import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

export interface PreRegisteredClient {
  clientId: string;
  clientSecret?: string;
}

export interface OAuthProviderOptions {
  issuerPath?: string;
  supportsDynamicRegistration?: boolean;
  preRegisteredClients?: PreRegisteredClient[];
  requireResource?: boolean;
  resourceUrl?: string;
  nonStandardMetadataPathOnly?: boolean;
}

export interface OAuthProvider {
  baseUrl: string;
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  resourceUrl?: string;
  metadataRequests: string[];
  authorizeRequests: Array<Record<string, string>>;
  tokenRequests: Array<Record<string, string>>;
  registrationRequests: Array<Record<string, unknown>>;
  stop: () => Promise<void>;
}

interface ClientRecord {
  clientId: string;
  clientSecret?: string;
}

interface CodeRecord {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  resource?: string;
  expiresAt: number;
  used: boolean;
}

interface RefreshRecord {
  clientId: string;
  scope: string;
  resource?: string;
  expiresAt: number;
  used: boolean;
}

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

function computeS256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

function isLoopbackCallback(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "http:" &&
    url.hostname === "127.0.0.1" &&
    url.pathname === "/callback" &&
    url.username === "" &&
    url.password === "" &&
    url.hash === "" &&
    url.search === "" &&
    Number.isInteger(Number(url.port)) &&
    Number(url.port) >= 1 &&
    Number(url.port) <= 65535
  );
}

function sendJson(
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
    ...extra,
  });
  res.end(body);
}

function parseFormBody(raw: string, contentType: string): Record<string, string> {
  if (contentType.split(";")[0]?.trim().toLowerCase() === "application/json") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
      const result: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof value === "string") result[key] = value;
      }
      return result;
    } catch {
      return {};
    }
  }
  const result: Record<string, string> = {};
  for (const [key, value] of new URLSearchParams(raw)) result[key] = value;
  return result;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

export async function startOAuthProvider(options: OAuthProviderOptions = {}): Promise<OAuthProvider> {
  const issuerPath = (options.issuerPath ?? "").replace(/\/+$/, "");
  const supportsDynamicRegistration = options.supportsDynamicRegistration ?? false;
  const requireResource = options.requireResource ?? false;
  const nonStandardMetadataPathOnly = options.nonStandardMetadataPathOnly ?? false;

  const clients = new Map<string, ClientRecord>();
  for (const client of options.preRegisteredClients ?? []) {
    clients.set(client.clientId, { clientId: client.clientId, clientSecret: client.clientSecret });
  }
  const codes = new Map<string, CodeRecord>();
  const refreshTokens = new Map<string, RefreshRecord>();

  const metadataRequests: string[] = [];
  const authorizeRequests: Array<Record<string, string>> = [];
  const tokenRequests: Array<Record<string, string>> = [];
  const registrationRequests: Array<Record<string, unknown>> = [];

  let baseUrl = "";
  let issuer = "";
  let provider: OAuthProvider;

  const metadataPaths = new Set<string>();
  if (issuerPath.length === 0) {
    metadataPaths.add("/.well-known/oauth-authorization-server");
  } else if (nonStandardMetadataPathOnly) {
    metadataPaths.add(`/.well-known/oauth-authorization-server${issuerPath}`);
  } else {
    metadataPaths.add(`${issuerPath}/.well-known/oauth-authorization-server`);
    metadataPaths.add(`/.well-known/oauth-authorization-server${issuerPath}`);
  }

  function issueTokens(clientId: string, scope: string, resource?: string): Record<string, unknown> {
    const accessToken = randomToken();
    const refreshToken = randomToken();
    refreshTokens.set(refreshToken, {
      clientId,
      scope,
      resource,
      expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
      used: false,
    });
    return {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token: refreshToken,
      scope,
    };
  }

  function checkClient(params: Record<string, string>): ClientRecord | null {
    const clientId = params.client_id;
    if (!clientId) return null;
    const client = clients.get(clientId);
    if (!client) return null;
    if (client.clientSecret !== undefined && params.client_secret !== client.clientSecret) return null;
    return client;
  }

  function resourceAllowed(params: Record<string, string>): boolean {
    if (!requireResource) return true;
    const expected = provider.resourceUrl ?? options.resourceUrl;
    if (!expected) return false;
    return params.resource === expected;
  }

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const method = req.method ?? "GET";
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
    const pathname = url.pathname;

    if (method === "OPTIONS") {
      res.writeHead(204, {
        "access-control-allow-origin": "*",
        "access-control-allow-methods": "GET, POST, OPTIONS",
        "access-control-allow-headers": "content-type, authorization",
      });
      res.end();
      return;
    }

    if (method === "GET" && pathname === "/health") {
      sendJson(res, 200, { status: "ok", service: "oauth-provider-standin" });
      return;
    }

    if (method === "GET" && pathname.includes(".well-known/oauth-authorization-server")) {
      metadataRequests.push(`${baseUrl}${pathname}`);
      if (!metadataPaths.has(pathname)) {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      const metadata: Record<string, unknown> = {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        response_types_supported: ["code"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_post"],
        scopes_supported: ["mcp:tools", "default", "repo", "read:user", "offline_access"],
      };
      if (supportsDynamicRegistration) {
        metadata.registration_endpoint = `${baseUrl}/register`;
      }
      sendJson(res, 200, metadata);
      return;
    }

    if (method === "POST" && pathname === "/register") {
      const raw = await readBody(req);
      let record: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          record = parsed as Record<string, unknown>;
        }
      } catch {
        sendJson(res, 400, { error: "invalid_client_metadata" });
        return;
      }
      registrationRequests.push(record);
      if (!supportsDynamicRegistration) {
        sendJson(res, 404, { error: "registration_not_supported" });
        return;
      }
      const redirectUris = Array.isArray(record.redirect_uris) ? record.redirect_uris : [];
      if (
        redirectUris.length === 0 ||
        redirectUris.some((uri) => typeof uri !== "string" || !isLoopbackCallback(uri))
      ) {
        sendJson(res, 400, { error: "invalid_redirect_uri" });
        return;
      }
      const clientId = `dcr-${randomToken().slice(0, 12)}`;
      clients.set(clientId, { clientId });
      sendJson(res, 201, {
        client_id: clientId,
        client_id_issued_at: Math.floor(Date.now() / 1000),
        redirect_uris: redirectUris,
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      });
      return;
    }

    if (method === "GET" && pathname === `${issuerPath}/authorize`) {
      const params: Record<string, string> = {};
      for (const [key, value] of url.searchParams) params[key] = value;
      authorizeRequests.push(params);
      if (params.response_type !== "code") {
        sendJson(res, 400, { error: "unsupported_response_type" });
        return;
      }
      const clientId = params.client_id;
      if (!clientId || !clients.has(clientId)) {
        sendJson(res, 400, { error: "invalid_client" });
        return;
      }
      const redirectUri = params.redirect_uri;
      if (!redirectUri || !isLoopbackCallback(redirectUri)) {
        sendJson(res, 400, { error: "invalid_request", error_description: "redirect_uri must be loopback" });
        return;
      }
      if (!resourceAllowed(params)) {
        sendJson(res, 400, {
          error: "invalid_request",
          error_description: "resource parameter is required and must match the target resource",
        });
        return;
      }
      const challenge = params.code_challenge;
      if (!challenge || params.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
        sendJson(res, 400, { error: "invalid_request", error_description: "PKCE S256 code_challenge required" });
        return;
      }
      const code = randomToken();
      codes.set(code, {
        clientId,
        redirectUri,
        codeChallenge: challenge,
        scope: params.scope ?? "mcp:tools",
        resource: params.resource,
        expiresAt: Date.now() + 5 * 60 * 1000,
        used: false,
      });
      const location = new URL(redirectUri);
      location.searchParams.set("code", code);
      if (params.state !== undefined) location.searchParams.set("state", params.state);
      location.searchParams.set("iss", issuer);
      res.writeHead(302, { location: location.toString(), "cache-control": "no-store" });
      res.end();
      return;
    }

    if (method === "POST" && pathname === `${issuerPath}/token`) {
      const raw = await readBody(req);
      const params = parseFormBody(raw, req.headers["content-type"] ?? "");
      tokenRequests.push(params);
      const client = checkClient(params);
      if (!client) {
        sendJson(res, 401, { error: "invalid_client" });
        return;
      }
      if (!resourceAllowed(params)) {
        sendJson(res, 400, {
          error: "invalid_target",
          error_description: "resource parameter is required and must match the target resource",
        });
        return;
      }
      if (params.grant_type === "authorization_code") {
        const record = codes.get(params.code ?? "");
        if (
          !record ||
          record.used ||
          record.expiresAt <= Date.now() ||
          record.clientId !== client.clientId ||
          record.redirectUri !== params.redirect_uri
        ) {
          sendJson(res, 400, { error: "invalid_grant" });
          return;
        }
        record.used = true;
        if (!params.code_verifier || computeS256(params.code_verifier) !== record.codeChallenge) {
          sendJson(res, 400, { error: "invalid_grant", error_description: "PKCE verification failed" });
          return;
        }
        codes.delete(params.code ?? "");
        sendJson(res, 200, issueTokens(client.clientId, record.scope, record.resource));
        return;
      }
      if (params.grant_type === "refresh_token") {
        const record = refreshTokens.get(params.refresh_token ?? "");
        if (
          !record ||
          record.used ||
          record.expiresAt <= Date.now() ||
          record.clientId !== client.clientId
        ) {
          sendJson(res, 400, { error: "invalid_grant" });
          return;
        }
        record.used = true;
        refreshTokens.delete(params.refresh_token ?? "");
        sendJson(res, 200, issueTokens(client.clientId, record.scope, record.resource));
        return;
      }
      sendJson(res, 400, { error: "unsupported_grant_type" });
      return;
    }

    sendJson(res, 404, { error: "not_found", message: `No route for ${method} ${pathname}` });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("No address");
  baseUrl = `http://127.0.0.1:${address.port}`;
  issuer = `${baseUrl}${issuerPath}`;

  provider = {
    baseUrl,
    issuer,
    authorizationEndpoint: `${issuer}/authorize`,
    tokenEndpoint: `${issuer}/token`,
    metadataRequests,
    authorizeRequests,
    tokenRequests,
    registrationRequests,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  if (supportsDynamicRegistration) provider.registrationEndpoint = `${baseUrl}/register`;
  if (options.resourceUrl !== undefined) provider.resourceUrl = options.resourceUrl;
  return provider;
}
