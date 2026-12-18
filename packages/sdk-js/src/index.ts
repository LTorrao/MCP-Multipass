import {
  detectRegistrationMethod,
  discoverAuthorizationServerMetadata,
  discoverProtectedResourceMetadata,
  DiscoveryError,
  type AuthorizationServerMetadata,
  type ProtectedResourceMetadata,
} from "../../discovery/src/index.ts";
import {
  buildAuthorizationUrl,
  exchangeAuthorizationCode,
  generatePkce,
  generateState,
  refreshAccessToken,
  registerDynamicClient,
  startLoopbackCallbackServer,
  validateAuthorizationResponse,
} from "../../oauth/src/index.ts";
import type { TokenSet } from "../../oauth/src/index.ts";
import { TokenVault } from "../../token-vault/src/index.ts";
import type { StoredTokenSet, TokenVaultOptions } from "../../token-vault/src/index.ts";
import { AuthRequiredError, McpClient } from "../../mcp-client/src/index.ts";
import type { McpCallResult, McpTool } from "../../mcp-client/src/index.ts";
import { resolveProfile } from "../../core/src/index.ts";
import type { ClientConfig, ConnectionProfile, ConnectionTarget, ProfileEnvironment } from "../../core/src/index.ts";

export interface MultipassOptions {
  appName: string;
  callbackUrl?: string;
  vault?: TokenVault;
  vaultOptions?: TokenVaultOptions;
  fetchImpl?: typeof fetch;
  env?: ProfileEnvironment;
  authorize?: (authorizationUrl: string) => Promise<void>;
  clientInfo?: { name: string; version: string };
  allowLoopback?: boolean;
}

export interface ConnectOptions {
  connectionId?: string;
  scopes?: string[];
  client?: ClientConfig;
  resource?: string;
  callbackUrl?: string;
  authorize?: (authorizationUrl: string) => Promise<void>;
}

export interface MultipassTools {
  list(connection: string): Promise<McpTool[]>;
  call(connection: string, toolName: string, args?: Record<string, unknown>): Promise<McpCallResult>;
}

/**
 * Discovery failures that a conventional metadata-less authorization server can recover from:
 * the metadata document is simply absent (HTTP 404/JSON parse failures are distinct codes and
 * stay fatal), so clients may fall back to the conventional endpoint paths on the origin.
 */
function isMetadatalessAuthorizationServerFallback(error: DiscoveryError): boolean {
  return (
    error.code === "protected_resource_metadata_unavailable" ||
    error.code === "authorization_server_metadata_unavailable"
  );
}

interface ConnectionAuthContext {
  issuer: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  resource?: string;
}

interface ConnectionState {
  id: string;
  profile: ConnectionProfile;
  client: McpClient;
  tokens?: StoredTokenSet;
  auth?: ConnectionAuthContext;
}

function withExpiry(tokens: TokenSet | StoredTokenSet): StoredTokenSet {
  const stored: StoredTokenSet = { ...(tokens as StoredTokenSet) };
  if (typeof stored.expires_in === "number" && stored.expires_at === undefined) {
    stored.expires_at = Date.now() + stored.expires_in * 1000;
  }
  return stored;
}

export class Multipass {
  readonly tools: MultipassTools;
  _appName: string;
  _callbackUrl: string | undefined;
  _vault: TokenVault;
  _fetchImpl: typeof fetch;
  _env: ProfileEnvironment;
  _authorize: ((authorizationUrl: string) => Promise<void>) | undefined;
  _clientInfo: { name: string; version: string };
  _allowLoopback: boolean;
  _connections: Map<string, ConnectionState>;
  _aliases: Map<string, string>;

  constructor(options: MultipassOptions) {
    if (!options || typeof options.appName !== "string" || options.appName.length === 0) {
      throw new Error("Multipass requires a non-empty appName");
    }
    this._appName = options.appName;
    this._callbackUrl = options.callbackUrl;
    this._vault = options.vault ?? new TokenVault(options.vaultOptions);
    this._fetchImpl = options.fetchImpl ?? fetch;
    this._env = options.env ?? process.env;
    this._authorize = options.authorize;
    this._clientInfo = options.clientInfo ?? { name: options.appName, version: "0.1.0" };
    this._allowLoopback = options.allowLoopback ?? true;
    this._connections = new Map();
    this._aliases = new Map();
    this.tools = {
      list: async (connection: string) => await this._listTools(connection),
      call: async (connection: string, toolName: string, args: Record<string, unknown> = {}) =>
        await this._callTool(connection, toolName, args),
    };
  }

  async connect(target: ConnectionTarget, options: ConnectOptions = {}): Promise<string> {
    const baseProfile = resolveProfile(target, this._env);
    const profile: ConnectionProfile = { ...baseProfile };
    if (options.scopes !== undefined) profile.scopes = options.scopes;
    if (options.client !== undefined) profile.client = options.client;
    if (options.resource !== undefined) profile.resource = options.resource;
    const id = options.connectionId ?? profile.id;

    const existing = this._connections.get(id);
    if (existing) {
      await existing.client.close();
      this._connections.delete(id);
    }

    let stored: StoredTokenSet | null = null;
    try {
      stored = await this._vault.getTokens(id);
    } catch {
      stored = null;
    }

    let authError: AuthRequiredError | null = null;
    if (stored && stored.access_token) {
      const client = new McpClient(profile.url, {
        fetchImpl: this._fetchImpl,
        clientInfo: this._clientInfo,
        accessToken: stored.access_token,
      });
      try {
        await client.initialize();
        this._storeState({ id, profile, client, tokens: stored });
        return id;
      } catch (error) {
        if (error instanceof AuthRequiredError) {
          authError = error;
        } else {
          throw error;
        }
      }
    } else {
      const client = new McpClient(profile.url, {
        fetchImpl: this._fetchImpl,
        clientInfo: this._clientInfo,
      });
      try {
        await client.initialize();
        this._storeState({ id, profile, client });
        return id;
      } catch (error) {
        if (error instanceof AuthRequiredError) {
          authError = error;
        } else {
          throw error;
        }
      }
    }

    if (!authError) {
      throw new Error("MCP server requested authorization but no 401 challenge was observed");
    }

    const authorizeHook =
      options.authorize ??
      this._authorize ??
      (async (authorizationUrl: string) => {
        console.log(`Open this URL to authorize ${this._appName}: ${authorizationUrl}`);
      });

    const authorized = await this._authorizeConnection(profile, id, authError, authorizeHook, options.callbackUrl);
    this._storeState(authorized);
    return id;
  }

  async _authorizeConnection(
    profile: ConnectionProfile,
    id: string,
    authError: AuthRequiredError,
    authorizeHook: (authorizationUrl: string) => Promise<void>,
    callbackUrlOverride?: string,
  ): Promise<ConnectionState> {
    let resourceMetadata: ProtectedResourceMetadata;
    try {
      resourceMetadata = await discoverProtectedResourceMetadata(profile.url, {
        fetchImpl: this._fetchImpl,
        wwwAuthenticate: authError.wwwAuthenticate,
        allowLoopback: this._allowLoopback,
      });
    } catch (error) {
      if (!(error instanceof DiscoveryError) || !isMetadatalessAuthorizationServerFallback(error)) throw error;
      // Some MCP authorization servers (for example Stack Overflow) run the full OAuth flow at
      // the resource origin but publish no RFC 9728/RFC 8414 metadata. Fall back to the
      // conventional endpoint paths on the resource origin so such servers stay connectable.
      const issuer = new URL(profile.url).origin;
      resourceMetadata = { resource: profile.url, authorization_servers: [issuer] };
    }
    const issuer = resourceMetadata.authorization_servers[0];
    if (!issuer) {
      throw new Error("Protected-resource metadata does not advertise an authorization server");
    }
    let serverMetadata: AuthorizationServerMetadata;
    try {
      serverMetadata = await discoverAuthorizationServerMetadata(issuer, {
        fetchImpl: this._fetchImpl,
        allowLoopback: this._allowLoopback,
      });
    } catch (error) {
      if (!(error instanceof DiscoveryError) || !isMetadatalessAuthorizationServerFallback(error)) throw error;
      serverMetadata = {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        registration_endpoint: `${issuer}/register`,
      };
    }

    const callbackPort = this._resolveCallbackPort(callbackUrlOverride);
    const callbackServer = await startLoopbackCallbackServer({ host: "127.0.0.1", port: callbackPort, path: "/callback" });
    try {
      const scopes = profile.scopes ?? resourceMetadata.scopes_supported;
      const scopeString = scopes && scopes.length > 0 ? scopes.join(" ") : undefined;
      const resource = profile.resource ?? resourceMetadata.resource ?? profile.url;

      const registrationMethod = detectRegistrationMethod(serverMetadata, profile.client);
      let clientConfig: ClientConfig;
      if (registrationMethod === "dynamic") {
        const registrationEndpoint = serverMetadata.registration_endpoint;
        if (!registrationEndpoint) {
          throw new Error("Authorization server metadata is missing registration_endpoint");
        }
        try {
          const registration = await registerDynamicClient({
            registrationEndpoint,
            redirectUris: [callbackServer.redirectUri],
            clientName: this._appName,
            scope: scopeString,
            resource,
            fetchImpl: this._fetchImpl,
          });
          clientConfig = { clientId: registration.clientId };
          if (registration.clientSecret !== undefined) clientConfig.clientSecret = registration.clientSecret;
        } catch (error) {
          if (profile.client) {
            clientConfig = profile.client;
          } else {
            throw error;
          }
        }
      } else if (registrationMethod === "pre-registered" && profile.client) {
        clientConfig = profile.client;
      } else if (profile.id === "github") {
        throw new Error(
          "Pre-registered OAuth client required for github. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET.",
        );
      } else {
        throw new Error(
          `No supported OAuth client registration method for ${profile.url}: dynamic registration is unavailable and no pre-registered client was supplied`,
        );
      }

      const pkce = generatePkce();
      const state = generateState();
      const authorizationUrl = buildAuthorizationUrl({
        authorizationEndpoint: serverMetadata.authorization_endpoint,
        clientId: clientConfig.clientId,
        redirectUri: callbackServer.redirectUri,
        scope: scopeString,
        state,
        codeChallenge: pkce.challenge,
        resource,
        ...(profile.authorizationParams ? { extraParams: profile.authorizationParams } : {}),
      });

      const callbackPromise = callbackServer.waitForCallback(600000);
      void callbackPromise.catch(() => undefined);
      await authorizeHook(authorizationUrl);
      const callbackParams = await callbackPromise;
      const validated = validateAuthorizationResponse(callbackParams, {
        expectedState: state,
        expectedIssuer: serverMetadata.issuer,
        requireIssuer: false,
      });
      const tokens = await exchangeAuthorizationCode({
        tokenEndpoint: serverMetadata.token_endpoint,
        clientId: clientConfig.clientId,
        clientSecret: clientConfig.clientSecret,
        code: validated.code,
        redirectUri: callbackServer.redirectUri,
        codeVerifier: pkce.verifier,
        resource,
        fetchImpl: this._fetchImpl,
      });
      const stored = withExpiry(tokens);
      await this._vault.setTokens(id, stored);

      const client = new McpClient(profile.url, {
        fetchImpl: this._fetchImpl,
        clientInfo: this._clientInfo,
        accessToken: stored.access_token,
      });
      await client.initialize();
      const auth: ConnectionAuthContext = {
        issuer: serverMetadata.issuer,
        tokenEndpoint: serverMetadata.token_endpoint,
        clientId: clientConfig.clientId,
        resource,
      };
      if (clientConfig.clientSecret !== undefined) auth.clientSecret = clientConfig.clientSecret;
      return { id, profile, client, tokens: stored, auth };
    } finally {
      await callbackServer.close();
    }
  }

  _resolveCallbackPort(callbackUrlOverride?: string): number {
    const callbackUrl = callbackUrlOverride ?? this._callbackUrl;
    if (callbackUrl === undefined) return 0;
    let url: URL;
    try {
      url = new URL(callbackUrl);
    } catch {
      throw new Error("callbackUrl is not a valid URL");
    }
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.pathname !== "/callback") {
      throw new Error("callbackUrl must be a loopback URL of the form http://127.0.0.1:<port>/callback");
    }
    return url.port.length > 0 ? Number(url.port) : 0;
  }

  _storeState(state: ConnectionState): void {
    this._connections.set(state.id, state);
    this._aliases.set(state.id, state.id);
    if (state.profile.id !== state.id) {
      this._aliases.set(state.profile.id, state.id);
    }
  }

  _resolveState(connection: string): ConnectionState {
    const id = this._aliases.get(connection) ?? connection;
    const state = this._connections.get(id);
    if (!state) {
      throw new Error(`Connection is not connected: ${connection}`);
    }
    return state;
  }

  async _refreshState(state: ConnectionState): Promise<StoredTokenSet> {
    if (!state.auth) {
      throw new Error(`Connection ${state.id} does not have a refreshable OAuth authorization context`);
    }
    const auth = state.auth;
    const updated = await this._vault.refresh(state.id, async (current) => {
      if (!current.refresh_token) {
        throw new Error(`No refresh token is stored for connection ${state.id}`);
      }
      const next = await refreshAccessToken({
        tokenEndpoint: auth.tokenEndpoint,
        clientId: auth.clientId,
        clientSecret: auth.clientSecret,
        refreshToken: current.refresh_token,
        resource: auth.resource,
        fetchImpl: this._fetchImpl,
      });
      return withExpiry(next);
    });
    state.tokens = updated;
    state.client.setAccessToken(updated.access_token);
    return updated;
  }

  async refresh(connection: string): Promise<void> {
    const state = this._resolveState(connection);
    await this._refreshState(state);
  }

  async _ensureFreshToken(state: ConnectionState): Promise<void> {
    const tokens = state.tokens;
    if (!tokens || !state.auth) return;
    if (typeof tokens.expires_at === "number" && tokens.expires_at - Date.now() <= 60000 && tokens.refresh_token) {
      try {
        await this._refreshState(state);
      } catch {
        // Let the request surface an auth-required error; caller may re-authorize.
      }
    }
  }

  async _withAuthRetry<T>(state: ConnectionState, operation: () => Promise<T>): Promise<T> {
    await this._ensureFreshToken(state);
    try {
      return await operation();
    } catch (error) {
      if (error instanceof AuthRequiredError && state.auth && state.tokens?.refresh_token) {
        await this._refreshState(state);
        try {
          return await operation();
        } catch (retryError) {
          if (retryError instanceof AuthRequiredError) {
            await this._vault.deleteTokens(state.id);
          }
          throw retryError;
        }
      }
      throw error;
    }
  }

  async _listTools(connection: string): Promise<McpTool[]> {
    const state = this._resolveState(connection);
    return await this._withAuthRetry(state, async () => await state.client.listTools());
  }

  async _callTool(connection: string, toolName: string, args: Record<string, unknown> = {}): Promise<McpCallResult> {
    const state = this._resolveState(connection);
    return await this._withAuthRetry(state, async () => await state.client.callTool(toolName, args));
  }

  async disconnect(connection: string): Promise<void> {
    const id = this._aliases.get(connection) ?? connection;
    const state = this._connections.get(id);
    if (!state) return;
    await state.client.close();
    this._connections.delete(id);
    for (const [alias, target] of this._aliases) {
      if (target === id) this._aliases.delete(alias);
    }
  }
}

export { TokenVault } from "../../token-vault/src/index.ts";
export type { McpCallResult, McpTool } from "../../mcp-client/src/index.ts";
