import { randomUUID } from "node:crypto";
import type { StoredTokenSet } from "../../../packages/token-vault/src/index.ts";
import { findConnection, parseJson, resultText } from "./blog.ts";
import type { BlogHost, GithubHomeState } from "./blog.ts";

export const GITHUB_CONNECTION_ID = "github";
/** Hosted GitHub MCP server; override with GITHUB_MCP_URL (used by tests and self-hosted proxies). */
export const GITHUB_MCP_URL = "https://api.githubcopilot.com/mcp/";
export const GITHUB_REPOS_LIMIT = 10;
/** RFC 8628 device flow endpoints; overridable for tests and proxies. */
export const GITHUB_DEVICE_CODE_URL = "https://github.com/login/device/code";
export const GITHUB_DEVICE_TOKEN_URL = "https://github.com/login/oauth/access_token";
export const GITHUB_DEVICE_VERIFICATION_URI = "https://github.com/login/device";
/** Public OAuth App client id shared with the .NET and Unreal samples (not a secret). */
export const GITHUB_DEFAULT_CLIENT_ID = "Ov23li5CgFAjcmhmVZXf";
export const GITHUB_DEVICE_SCOPES = ["repo", "read:user", "offline_access"];

export interface GithubDeviceFlowState {
  id: string;
  clientId: string;
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  intervalSeconds: number;
  expiresAt: number;
  attemptId?: string;
}

export type GithubDevicePollResult =
  | { status: "pending"; intervalSeconds: number }
  | { status: "success" }
  | { status: "expired" }
  | { status: "denied" }
  | { status: "error" };

export function resolveGithubClientId(env: Record<string, string | undefined>): string {
  const configured = env.GITHUB_CLIENT_ID?.trim();
  return configured !== undefined && configured.length > 0 ? configured : GITHUB_DEFAULT_CLIENT_ID;
}

export function resolveGithubDeviceCodeUrl(env: Record<string, string | undefined>): string {
  const configured = env.GITHUB_DEVICE_CODE_URL?.trim();
  return configured !== undefined && configured.length > 0 ? configured : GITHUB_DEVICE_CODE_URL;
}

export function resolveGithubDeviceTokenUrl(env: Record<string, string | undefined>): string {
  const configured = env.GITHUB_DEVICE_TOKEN_URL?.trim();
  return configured !== undefined && configured.length > 0 ? configured : GITHUB_DEVICE_TOKEN_URL;
}

export function resolveGithubMcpUrl(env: Record<string, string | undefined>): string {
  const configured = env.GITHUB_MCP_URL?.trim();
  return configured !== undefined && configured.length > 0 ? configured : GITHUB_MCP_URL;
}

async function postDeviceForm(url: string, form: Record<string, string>): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(form).toString(),
  });
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("GitHub device flow returned a non-JSON response");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("GitHub device flow returned an unexpected response");
  }
  return parsed as Record<string, unknown>;
}

export async function startGithubDeviceFlow(host: BlogHost): Promise<GithubDeviceFlowState> {
  const clientId = resolveGithubClientId(host.env);
  const parsed = await postDeviceForm(resolveGithubDeviceCodeUrl(host.env), {
    client_id: clientId,
    scope: GITHUB_DEVICE_SCOPES.join(" "),
  });
  const deviceCode = typeof parsed.device_code === "string" ? parsed.device_code : "";
  const userCode = typeof parsed.user_code === "string" ? parsed.user_code : "";
  const verificationUri =
    typeof parsed.verification_uri === "string" && parsed.verification_uri.length > 0
      ? parsed.verification_uri
      : GITHUB_DEVICE_VERIFICATION_URI;
  if (deviceCode.length === 0 || userCode.length === 0) {
    throw new Error("GitHub device flow response is missing device_code or user_code");
  }
  const intervalSeconds =
    typeof parsed.interval === "number" && parsed.interval > 0 ? parsed.interval : 5;
  const expiresInSeconds =
    typeof parsed.expires_in === "number" && parsed.expires_in > 0 ? parsed.expires_in : 900;
  const now = Date.now();
  for (const [id, existing] of host.githubFlows) {
    if (existing.expiresAt <= now) host.githubFlows.delete(id);
  }
  const flow: GithubDeviceFlowState = {
    id: randomUUID(),
    clientId,
    deviceCode,
    userCode,
    verificationUri,
    intervalSeconds,
    expiresAt: now + expiresInSeconds * 1000,
  };
  host.githubFlows.set(flow.id, flow);
  return flow;
}

export async function pollGithubDeviceFlow(
  host: BlogHost,
  flow: GithubDeviceFlowState,
): Promise<GithubDevicePollResult> {
  if (Date.now() >= flow.expiresAt) {
    host.githubFlows.delete(flow.id);
    return { status: "expired" };
  }
  let parsed: Record<string, unknown>;
  try {
    parsed = await postDeviceForm(resolveGithubDeviceTokenUrl(host.env), {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: flow.deviceCode,
      client_id: flow.clientId,
    });
  } catch {
    return { status: "error" };
  }
  const errorCode = typeof parsed.error === "string" ? parsed.error : "";
  if (errorCode === "authorization_pending") {
    return { status: "pending", intervalSeconds: flow.intervalSeconds };
  }
  if (errorCode === "slow_down") {
    flow.intervalSeconds += 5;
    return { status: "pending", intervalSeconds: flow.intervalSeconds };
  }
  if (errorCode === "expired_token") {
    host.githubFlows.delete(flow.id);
    return { status: "expired" };
  }
  if (errorCode === "access_denied") {
    host.githubFlows.delete(flow.id);
    return { status: "denied" };
  }
  if (errorCode.length > 0) return { status: "error" };
  const accessToken = typeof parsed.access_token === "string" ? parsed.access_token : "";
  if (accessToken.length === 0) return { status: "error" };
  const tokens: StoredTokenSet = { access_token: accessToken };
  if (typeof parsed.token_type === "string") tokens.token_type = parsed.token_type;
  if (typeof parsed.refresh_token === "string") tokens.refresh_token = parsed.refresh_token;
  if (typeof parsed.scope === "string") tokens.scope = parsed.scope;
  if (typeof parsed.expires_in === "number") {
    tokens.expires_in = parsed.expires_in;
    tokens.expires_at = Date.now() + parsed.expires_in * 1000;
  }
  const existing = findConnection(host, GITHUB_CONNECTION_ID);
  if (existing !== null) {
    try {
      await host.multipass.disconnect(existing);
    } catch {
      // Best effort: reconnect with the fresh token either way.
    }
    host.metadata.delete(existing);
  }
  await host.vault.setTokens(GITHUB_CONNECTION_ID, tokens);
  host.githubFlows.delete(flow.id);
  return { status: "success" };
}

export interface RepositorySummary {
  name: string;
  url: string;
  description: string | null;
  pushedAt: string | null;
  stars: number | null;
}

/** Thrown from the silent connect authorize hook so the home page never starts an interactive flow. */
class GithubSignInRequiredError extends Error {
  constructor() {
    super("GitHub sign-in required");
    this.name = "GithubSignInRequiredError";
  }
}

export function isGithubAuthFailure(error: unknown): boolean {
  if (error instanceof Error && error.name === "AuthRequiredError") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\b401\b|unauthori[sz]ed|invalid_grant|invalid_token|re-?authori[sz]/i.test(message);
}

async function clearGithubSession(host: BlogHost, connectionId: string | null): Promise<void> {
  if (connectionId !== null) {
    try {
      await host.multipass.disconnect(connectionId);
    } catch {
      // Best effort: the connection is unusable either way.
    }
    host.metadata.delete(connectionId);
  }
  try {
    await host.vault.deleteTokens(GITHUB_CONNECTION_ID);
  } catch {
    // Best effort cleanup; the page still returns to the sign-in state.
  }
}

interface GithubConnectionState {
  connected: boolean;
  connectionId: string | null;
  error?: string;
}

export async function ensureGithubConnection(host: BlogHost): Promise<GithubConnectionState> {
  const existing = findConnection(host, GITHUB_CONNECTION_ID);
  if (existing) return { connected: true, connectionId: existing };

  let stored: StoredTokenSet | null = null;
  try {
    stored = await host.vault.getTokens(GITHUB_CONNECTION_ID);
  } catch {
    stored = null;
  }
  if (!stored?.access_token) return { connected: false, connectionId: null };

  try {
    const connectionId = await host.multipass.connect(resolveGithubMcpUrl(host.env), {
      connectionId: GITHUB_CONNECTION_ID,
      authorize: async () => {
        throw new GithubSignInRequiredError();
      },
    });
    if (!host.metadata.has(connectionId)) {
      host.metadata.set(connectionId, {
        id: connectionId,
        label: GITHUB_CONNECTION_ID,
        connectedAt: Date.now(),
      });
    }
    return { connected: true, connectionId };
  } catch (error) {
    // The stored tokens could not reconnect silently; clear them so the page
    // returns to the sign-in state instead of retrying a dead session forever.
    await clearGithubSession(host, null);
    return { connected: false, connectionId: null, error: publicGithubError(error) };
  }
}

export function publicGithubError(error: unknown): string {
  return "GitHub is unavailable right now. Try again in a moment.";
}

async function loadGithubLogin(host: BlogHost, connectionId: string): Promise<string> {
  const result = await host.multipass.tools.call(connectionId, "get_me", {});
  const parsed = parseJson(resultText(result), "get_me") as Record<string, unknown> | null;
  const login = typeof parsed?.login === "string" ? parsed.login : "";
  if (login.length === 0) throw new Error("get_me did not return a login");
  return login;
}

function normalizeRepository(item: Record<string, unknown>): RepositorySummary | null {
  const name = typeof item.full_name === "string" ? item.full_name : typeof item.name === "string" ? item.name : "";
  if (name.length === 0) return null;
  const url = typeof item.html_url === "string" ? item.html_url : "";
  const description = typeof item.description === "string" && item.description.length > 0 ? item.description : null;
  const pushedAt = typeof item.pushed_at === "string" ? item.pushed_at : null;
  const stars = typeof item.stargazers_count === "number" ? item.stargazers_count : null;
  return { name, url, description, pushedAt, stars };
}

export async function loadGithubRepositories(host: BlogHost, connectionId: string): Promise<RepositorySummary[]> {
  const login = await loadGithubLogin(host, connectionId);
  const result = await host.multipass.tools.call(connectionId, "search_repositories", {
    query: `user:${login}`,
    sort: "updated",
    order: "desc",
    per_page: GITHUB_REPOS_LIMIT,
  });
  const parsed = parseJson(resultText(result), "search_repositories") as Record<string, unknown> | unknown[] | null;
  const items = Array.isArray(parsed) ? parsed : Array.isArray((parsed as Record<string, unknown>)?.items)
    ? ((parsed as Record<string, unknown>).items as unknown[])
    : [];
  const repositories: RepositorySummary[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const repository = normalizeRepository(item as Record<string, unknown>);
    if (repository) repositories.push(repository);
  }
  return repositories.slice(0, GITHUB_REPOS_LIMIT);
}

export async function loadGithubHomeState(host: BlogHost): Promise<GithubHomeState> {
  const connection = await ensureGithubConnection(host);
  if (!connection.connected || connection.connectionId === null) {
    return {
      connected: false,
      repositories: [],
      ...(connection.error !== undefined ? { error: connection.error } : {}),
    };
  }
  try {
    const repositories = await loadGithubRepositories(host, connection.connectionId);
    return { connected: true, repositories };
  } catch (error) {
    if (isGithubAuthFailure(error)) {
      await clearGithubSession(host, connection.connectionId);
    }
    return { connected: false, repositories: [], error: publicGithubError(error) };
  }
}
