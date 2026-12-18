import type { StoredTokenSet } from "../../../packages/token-vault/src/index.ts";
import { findConnection, parseJson, resultText } from "./blog.ts";
import type { BlogHost, GithubHomeState } from "./blog.ts";

export const GITHUB_CONNECTION_ID = "github";
/** Hosted GitHub MCP server; override with GITHUB_MCP_URL (used by tests and self-hosted proxies). */
export const GITHUB_MCP_URL = "https://api.githubcopilot.com/mcp/";
export const GITHUB_REPOS_LIMIT = 10;

export function isGithubConfigured(env: Record<string, string | undefined>): boolean {
  return Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET);
}

export function resolveGithubMcpUrl(env: Record<string, string | undefined>): string {
  const configured = env.GITHUB_MCP_URL?.trim();
  return configured !== undefined && configured.length > 0 ? configured : GITHUB_MCP_URL;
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

function publicGithubError(error: unknown): string {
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
  if (!isGithubConfigured(host.env)) {
    return { configured: false, connected: false, repositories: [] };
  }
  const connection = await ensureGithubConnection(host);
  if (!connection.connected || connection.connectionId === null) {
    return {
      configured: true,
      connected: false,
      repositories: [],
      ...(connection.error !== undefined ? { error: connection.error } : {}),
    };
  }
  try {
    const repositories = await loadGithubRepositories(host, connection.connectionId);
    return { configured: true, connected: true, repositories };
  } catch (error) {
    if (isGithubAuthFailure(error)) {
      await clearGithubSession(host, connection.connectionId);
    }
    return { configured: true, connected: false, repositories: [], error: publicGithubError(error) };
  }
}
