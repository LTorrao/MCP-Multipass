import {
  assertAllowedEndpoint,
  discoverAuthorizationServerMetadata,
  discoverProtectedResourceMetadata,
  DiscoveryError,
} from "../../../../packages/discovery/src/index.ts";
import {
  buildAuthorizationUrl,
  exchangeAuthorizationCode,
  generatePkce,
  generateState,
  OAuthError,
} from "../../../../packages/oauth/src/index.ts";
import type { TokenSet } from "../../../../packages/oauth/src/index.ts";
import { resolveStackOverflowMcpUrl } from "../stackoverflow.ts";

/** Standard OAuth error codes that mean the provider rejected the grant or client. */
const providerRejectionCodes = new Set([
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "invalid_scope",
  "unauthorized_client",
  "unsupported_grant_type",
  "access_denied",
  "invalid_code",
]);

export class StackOverflowSignInUnavailableError extends Error {
  constructor(message = "Stack Overflow sign-in is unavailable") {
    super(message);
    this.name = "StackOverflowSignInUnavailableError";
  }
}

export interface StackOverflowOAuthConfig {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  scopes?: string[];
}

export interface StackOverflowAuthorizationRequest {
  authorizationUrl: string;
  state: string;
  codeVerifier: string;
  redirectUri: string;
}

function trimmed(value: string | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseScopes(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
}

function allowedEndpoint(value: string): string {
  try {
    return assertAllowedEndpoint(value, { allowLoopback: true }).toString();
  } catch {
    throw new StackOverflowSignInUnavailableError("Stack Overflow OAuth endpoint is not an allowed URL");
  }
}

/**
 * Resolves the Stack Overflow OAuth authorization/token endpoints without keeping any state.
 * Explicit env overrides win; otherwise the endpoints are discovered from the MCP server
 * metadata. Missing metadata, endpoints or client id fail with a clear unavailable error.
 */
export async function resolveStackOverflowOAuthConfig(
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
): Promise<StackOverflowOAuthConfig> {
  const clientId = trimmed(env.STACKOVERFLOW_CLIENT_ID);
  const clientSecret = trimmed(env.STACKOVERFLOW_CLIENT_SECRET);
  const envScopes = trimmed(env.STACKOVERFLOW_SCOPES);
  const configuredAuthorization = trimmed(env.STACKOVERFLOW_AUTHORIZATION_URL);
  const configuredToken = trimmed(env.STACKOVERFLOW_TOKEN_URL);

  if (configuredAuthorization.length > 0 || configuredToken.length > 0) {
    if (configuredAuthorization.length === 0 || configuredToken.length === 0 || clientId.length === 0) {
      throw new StackOverflowSignInUnavailableError("Stack Overflow OAuth endpoints or client id are incomplete");
    }
    return {
      authorizationEndpoint: allowedEndpoint(configuredAuthorization),
      tokenEndpoint: allowedEndpoint(configuredToken),
      clientId,
      ...(clientSecret.length > 0 ? { clientSecret } : {}),
      ...(envScopes.length > 0 ? { scopes: parseScopes(envScopes) } : {}),
    };
  }

  if (clientId.length === 0) {
    throw new StackOverflowSignInUnavailableError("Stack Overflow OAuth client id is not configured");
  }

  let authorizationEndpoint: string;
  let tokenEndpoint: string;
  let discoveredScopes: string[] = [];
  try {
    const resourceMetadata = await discoverProtectedResourceMetadata(resolveStackOverflowMcpUrl(env), {
      fetchImpl: fetchFn,
      allowLoopback: true,
    });
    const issuer = resourceMetadata.authorization_servers[0];
    if (issuer === undefined || issuer.length === 0) {
      throw new StackOverflowSignInUnavailableError(
        "Stack Overflow metadata does not advertise an authorization server",
      );
    }
    const serverMetadata = await discoverAuthorizationServerMetadata(issuer, {
      fetchImpl: fetchFn,
      allowLoopback: true,
    });
    authorizationEndpoint = allowedEndpoint(serverMetadata.authorization_endpoint);
    tokenEndpoint = allowedEndpoint(serverMetadata.token_endpoint);
    if (Array.isArray(serverMetadata.scopes_supported)) {
      discoveredScopes = serverMetadata.scopes_supported.filter(
        (scope): scope is string => typeof scope === "string" && scope.length > 0,
      );
    }
  } catch (error) {
    if (error instanceof StackOverflowSignInUnavailableError) throw error;
    if (error instanceof DiscoveryError) {
      throw new StackOverflowSignInUnavailableError(`Stack Overflow OAuth metadata is unavailable: ${error.message}`);
    }
    throw new StackOverflowSignInUnavailableError("Stack Overflow OAuth metadata is unavailable");
  }

  const scopes = envScopes.length > 0 ? parseScopes(envScopes) : discoveredScopes;
  return {
    authorizationEndpoint,
    tokenEndpoint,
    clientId,
    ...(clientSecret.length > 0 ? { clientSecret } : {}),
    ...(scopes.length > 0 ? { scopes } : {}),
  };
}

/** Builds a fresh PKCE S256 + state authorization request; the browser holds the returned values. */
export function createStackOverflowAuthorizationRequest(
  config: StackOverflowOAuthConfig,
  redirectUri: string,
): StackOverflowAuthorizationRequest {
  const pkce = generatePkce();
  const state = generateState();
  const authorizationUrl = buildAuthorizationUrl({
    authorizationEndpoint: config.authorizationEndpoint,
    clientId: config.clientId,
    redirectUri,
    state,
    codeChallenge: pkce.challenge,
    ...(config.scopes !== undefined && config.scopes.length > 0 ? { scope: config.scopes } : {}),
  });
  return { authorizationUrl, state, codeVerifier: pkce.verifier, redirectUri };
}

export function isStackOverflowProviderRejection(error: unknown): boolean {
  if (!(error instanceof OAuthError)) return false;
  if (error.status === 400 || error.status === 401) return true;
  return providerRejectionCodes.has(error.code);
}

export async function exchangeStackOverflowCode(
  config: StackOverflowOAuthConfig,
  params: { code: string; redirectUri: string; codeVerifier: string },
  fetchFn: typeof fetch,
): Promise<TokenSet> {
  return await exchangeAuthorizationCode({
    tokenEndpoint: config.tokenEndpoint,
    clientId: config.clientId,
    ...(config.clientSecret !== undefined ? { clientSecret: config.clientSecret } : {}),
    code: params.code,
    redirectUri: params.redirectUri,
    codeVerifier: params.codeVerifier,
    fetchImpl: fetchFn,
  });
}
