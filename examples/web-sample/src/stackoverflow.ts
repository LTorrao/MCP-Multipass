import type { StoredTokenSet } from "../../../packages/token-vault/src/index.ts";
import { findConnection, parseJson, resultText } from "./blog.ts";
import type { BlogHost, StackOverflowHomeState } from "./blog.ts";

export const STACKOVERFLOW_CONNECTION_ID = "stackoverflow";
/** Official Stack Overflow MCP server (MCP at the origin root); override with STACKOVERFLOW_MCP_URL for tests. */
export const STACKOVERFLOW_MCP_URL = "https://mcp.stackoverflow.com/";
export const STACKOVERFLOW_POSTS_LIMIT = 10;

export function resolveStackOverflowMcpUrl(env: Record<string, string | undefined>): string {
  const configured = env.STACKOVERFLOW_MCP_URL?.trim();
  return configured !== undefined && configured.length > 0 ? configured : STACKOVERFLOW_MCP_URL;
}

export interface StackOverflowPostSummary {
  title: string;
  url: string;
  activityAt: string | null;
  summary: string;
}

/** Thrown from the silent connect authorize hook so the home page never starts an interactive flow. */
class StackOverflowSignInRequiredError extends Error {
  constructor() {
    super("Stack Overflow sign-in required");
    this.name = "StackOverflowSignInRequiredError";
  }
}

export function isStackOverflowAuthFailure(error: unknown): boolean {
  if (error instanceof Error && error.name === "AuthRequiredError") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\b401\b|unauthori[sz]ed|invalid_grant|invalid_token|re-?authori[sz]/i.test(message);
}

async function clearStackOverflowSession(host: BlogHost, connectionId: string | null): Promise<void> {
  if (connectionId !== null) {
    try {
      await host.multipass.disconnect(connectionId);
    } catch {
      // Best effort: the connection is unusable either way.
    }
    host.metadata.delete(connectionId);
  }
  try {
    await host.vault.deleteTokens(STACKOVERFLOW_CONNECTION_ID);
  } catch {
    // Best effort cleanup; the page still returns to the sign-in state.
  }
}

interface StackOverflowConnectionState {
  connected: boolean;
  connectionId: string | null;
  error?: string;
}

export async function ensureStackOverflowConnection(host: BlogHost): Promise<StackOverflowConnectionState> {
  const existing = findConnection(host, STACKOVERFLOW_CONNECTION_ID);
  if (existing) return { connected: true, connectionId: existing };

  let stored: StoredTokenSet | null = null;
  try {
    stored = await host.vault.getTokens(STACKOVERFLOW_CONNECTION_ID);
  } catch {
    stored = null;
  }
  if (!stored?.access_token) return { connected: false, connectionId: null };

  try {
    const connectionId = await host.multipass.connect(resolveStackOverflowMcpUrl(host.env), {
      connectionId: STACKOVERFLOW_CONNECTION_ID,
      authorize: async () => {
        throw new StackOverflowSignInRequiredError();
      },
    });
    if (!host.metadata.has(connectionId)) {
      host.metadata.set(connectionId, {
        id: connectionId,
        label: STACKOVERFLOW_CONNECTION_ID,
        connectedAt: Date.now(),
      });
    }
    return { connected: true, connectionId };
  } catch (error) {
    await clearStackOverflowSession(host, null);
    return { connected: false, connectionId: null, error: publicStackOverflowError(error) };
  }
}

function publicStackOverflowError(error: unknown): string {
  return "Stack Overflow is unavailable right now. Try again in a moment.";
}

function normalizePost(item: Record<string, unknown>): StackOverflowPostSummary | null {
  const title =
    typeof item.title === "string" ? item.title : typeof item.title_html === "string" ? item.title_html : "";
  if (title.length === 0) return null;
  const url =
    typeof item.url === "string"
      ? item.url
      : typeof item.link === "string"
        ? item.link
        : typeof item.html_url === "string"
          ? item.html_url
          : typeof item.question_id === "number"
            ? `https://stackoverflow.com/questions/${item.question_id}`
            : "";
  const activityAt =
    typeof item.last_activity_date === "string"
      ? item.last_activity_date
      : typeof item.last_edit_date === "string"
        ? item.last_edit_date
        : typeof item.activity_date === "string"
          ? item.activity_date
          : null;
  const summary =
    typeof item.excerpt === "string"
      ? item.excerpt
      : typeof item.body_excerpt === "string"
        ? item.body_excerpt
        : typeof item.summary === "string"
          ? item.summary
          : "";
  return { title, url, activityAt, summary };
}

/**
 * The hosted server exposes only a lexical search tool (`so_search`) plus
 * content-by-id retrieval, so the box lists the most recently active posts a
 * search returns, bounded by the shared limit. Arguments follow the tool's
 * declared input schema instead of assuming a fixed parameter set.
 */
export async function loadStackOverflowPosts(
  host: BlogHost,
  connectionId: string,
): Promise<StackOverflowPostSummary[]> {
  const tools = await host.multipass.tools.list(connectionId);
  const searchTool =
    tools.find((tool) => tool.name === "so_search") ??
    tools.find((tool) => /search/i.test(tool.name) && /stack/i.test(tool.description ?? ""));
  if (!searchTool) throw new Error("Stack Overflow MCP server does not expose so_search");
  const properties =
    typeof searchTool.inputSchema === "object" && searchTool.inputSchema !== null
      ? ((searchTool.inputSchema.properties as Record<string, unknown> | undefined) ?? {})
      : {};
  const args: Record<string, unknown> = {};
  if ("query" in properties) args.query = "";
  if ("sort" in properties) args.sort = "activity";
  if ("order" in properties) args.order = "desc";
  for (const key of ["limit", "pageSize", "per_page"]) {
    if (key in properties) args[key] = STACKOVERFLOW_POSTS_LIMIT;
  }
  const result = await host.multipass.tools.call(connectionId, searchTool.name, args);
  const parsed = parseJson(resultText(result), searchTool.name) as Record<string, unknown> | unknown[] | null;
  const items = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>)?.items)
      ? ((parsed as Record<string, unknown>).items as unknown[])
      : Array.isArray((parsed as Record<string, unknown>)?.questions)
        ? ((parsed as Record<string, unknown>).questions as unknown[])
        : [];
  const posts: StackOverflowPostSummary[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const post = normalizePost(item as Record<string, unknown>);
    if (post) posts.push(post);
  }
  return posts.slice(0, STACKOVERFLOW_POSTS_LIMIT);
}

export async function loadStackOverflowHomeState(host: BlogHost): Promise<StackOverflowHomeState> {
  const connection = await ensureStackOverflowConnection(host);
  if (!connection.connected || connection.connectionId === null) {
    return {
      configured: true,
      connected: false,
      posts: [],
      ...(connection.error !== undefined ? { error: connection.error } : {}),
    };
  }
  try {
    const posts = await loadStackOverflowPosts(host, connection.connectionId);
    return { configured: true, connected: true, posts };
  } catch (error) {
    if (isStackOverflowAuthFailure(error)) {
      await clearStackOverflowSession(host, connection.connectionId);
    }
    return { configured: true, connected: false, posts: [], error: publicStackOverflowError(error) };
  }
}
