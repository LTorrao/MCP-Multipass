import type { StoredTokenSet } from "../../../packages/token-vault/src/index.ts";
import { findConnection, parseJson, resultText } from "./blog.ts";
import type { BlogHost, NotionHomeState } from "./blog.ts";

export const NOTION_CONNECTION_ID = "notion";
/** Official hosted Notion MCP server; override with NOTION_MCP_URL for tests and self-hosted proxies. */
export const NOTION_MCP_URL = "https://mcp.notion.com/mcp";
export const NOTION_PROJECTS_LIMIT = 10;

export function resolveNotionMcpUrl(env: Record<string, string | undefined>): string {
  const configured = env.NOTION_MCP_URL?.trim();
  return configured !== undefined && configured.length > 0 ? configured : NOTION_MCP_URL;
}

export interface NotionProjectSummary {
  title: string;
  url: string;
  type: string | null;
}

/** Thrown from the silent connect authorize hook so the home page never starts an interactive flow. */
class NotionSignInRequiredError extends Error {
  constructor() {
    super("Notion sign-in required");
    this.name = "NotionSignInRequiredError";
  }
}

export function isNotionAuthFailure(error: unknown): boolean {
  if (error instanceof Error && error.name === "AuthRequiredError") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\b401\b|unauthori[sz]ed|invalid_grant|invalid_token|re-?authori[sz]/i.test(message);
}

async function clearNotionSession(host: BlogHost, connectionId: string | null): Promise<void> {
  if (connectionId !== null) {
    try {
      await host.multipass.disconnect(connectionId);
    } catch {
      // Best effort: the connection is unusable either way.
    }
    host.metadata.delete(connectionId);
  }
  try {
    await host.vault.deleteTokens(NOTION_CONNECTION_ID);
  } catch {
    // Best effort cleanup; the page still returns to the sign-in state.
  }
}

interface NotionConnectionState {
  connected: boolean;
  connectionId: string | null;
  error?: string;
}

export async function ensureNotionConnection(host: BlogHost): Promise<NotionConnectionState> {
  const existing = findConnection(host, NOTION_CONNECTION_ID);
  if (existing) return { connected: true, connectionId: existing };

  let stored: StoredTokenSet | null = null;
  try {
    stored = await host.vault.getTokens(NOTION_CONNECTION_ID);
  } catch {
    stored = null;
  }
  if (!stored?.access_token) return { connected: false, connectionId: null };

  try {
    const connectionId = await host.multipass.connect(resolveNotionMcpUrl(host.env), {
      connectionId: NOTION_CONNECTION_ID,
      authorize: async () => {
        throw new NotionSignInRequiredError();
      },
    });
    if (!host.metadata.has(connectionId)) {
      host.metadata.set(connectionId, {
        id: connectionId,
        label: NOTION_CONNECTION_ID,
        connectedAt: Date.now(),
      });
    }
    return { connected: true, connectionId };
  } catch (error) {
    await clearNotionSession(host, null);
    return { connected: false, connectionId: null, error: publicNotionError(error) };
  }
}

function publicNotionError(error: unknown): string {
  return "Notion is unavailable right now. Try again in a moment.";
}

function normalizeProject(item: Record<string, unknown>): NotionProjectSummary | null {
  const title =
    typeof item.title === "string"
      ? item.title
      : typeof item.name === "string"
        ? item.name
        : "";
  if (title.length === 0) return null;
  const url =
    typeof item.url === "string"
      ? item.url
      : typeof item.link === "string"
        ? item.link
        : "";
  const type = typeof item.type === "string" ? item.type : null;
  return { title, url, type };
}

/**
 * The user's most recent projects as Notion itself ranks them: the sidebar's
 * recent list (recently viewed, weighted by visit frequency). Chosen over
 * date-sorted search because last-edited sorting and editor filters need a
 * Business or Enterprise plan; the recent list works on every plan.
 */
export async function loadNotionProjects(host: BlogHost, connectionId: string): Promise<NotionProjectSummary[]> {
  const result = await host.multipass.tools.call(connectionId, "notion-list-pages", {
    source: "recent",
    limit: NOTION_PROJECTS_LIMIT,
  });
  if (result.isError) throw new Error("notion-list-pages returned an error result");
  const structured = result.structuredContent as Record<string, unknown> | undefined;
  const items = Array.isArray(structured?.results)
    ? (structured.results as unknown[])
    : Array.isArray(structured?.pages)
      ? (structured.pages as unknown[])
      : (() => {
          const parsed = parseJson(resultText(result), "notion-list-pages") as
            | Record<string, unknown>
            | unknown[]
            | null;
          if (Array.isArray(parsed)) return parsed;
          if (Array.isArray((parsed as Record<string, unknown>)?.results)) {
            return (parsed as Record<string, unknown>).results as unknown[];
          }
          if (Array.isArray((parsed as Record<string, unknown>)?.pages)) {
            return (parsed as Record<string, unknown>).pages as unknown[];
          }
          return [];
        })();
  const projects: NotionProjectSummary[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const project = normalizeProject(item as Record<string, unknown>);
    if (project) projects.push(project);
  }
  return projects.slice(0, NOTION_PROJECTS_LIMIT);
}

export async function loadNotionHomeState(host: BlogHost): Promise<NotionHomeState> {
  const connection = await ensureNotionConnection(host);
  if (!connection.connected || connection.connectionId === null) {
    return {
      configured: true,
      connected: false,
      projects: [],
      ...(connection.error !== undefined ? { error: connection.error } : {}),
    };
  }
  try {
    const projects = await loadNotionProjects(host, connection.connectionId);
    return { configured: true, connected: true, projects };
  } catch (error) {
    if (isNotionAuthFailure(error)) {
      await clearNotionSession(host, connection.connectionId);
    }
    return { configured: true, connected: false, projects: [], error: publicNotionError(error) };
  }
}
