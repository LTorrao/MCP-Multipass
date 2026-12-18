import { findConnection, parseJson, resultText } from "./blog.ts";
import type { BlogHost, BlueskyHomeState } from "./blog.ts";

export const BLUESKY_CONNECTION_ID = "bluesky";
/** Public hosted bluesky-mcp-server (cyanheads); override with BLUESKY_MCP_URL for tests and self-hosted proxies. */
export const BLUESKY_MCP_URL = "https://bluesky.caseyjhand.com/mcp";
export const BLUESKY_TRENDS_LIMIT = 10;

export function resolveBlueskyMcpUrl(env: Record<string, string | undefined>): string {
  const configured = env.BLUESKY_MCP_URL?.trim();
  return configured !== undefined && configured.length > 0 ? configured : BLUESKY_MCP_URL;
}

export interface BlueskyTrendSummary {
  title: string;
  link: string;
  postCount: number | null;
}

export interface BlueskyHomeState {
  configured: boolean;
  trends: BlueskyTrendSummary[];
  error?: string;
}

/**
 * Reuses an existing Bluesky connection in this process or connects
 * anonymously to the hosted remote MCP server. The hosted server allows
 * anonymous read-only access, so no interactive authorization flow is started.
 */
async function ensureBlueskyConnection(host: BlogHost): Promise<string> {
  const existing = findConnection(host, BLUESKY_CONNECTION_ID);
  if (existing) return existing;
  const connectionId = await host.multipass.connect(
    {
      url: resolveBlueskyMcpUrl(host.env),
      id: BLUESKY_CONNECTION_ID,
      name: "Bluesky",
    } as Parameters<BlogHost["multipass"]["connect"]>[0],
    {
      authorize: async () => {
        throw new Error("The hosted Bluesky MCP server allows anonymous read access; no sign-in is needed.");
      },
    },
  );
  if (!host.metadata.has(connectionId)) {
    host.metadata.set(connectionId, {
      id: connectionId,
      label: BLUESKY_CONNECTION_ID,
      connectedAt: Date.now(),
    });
  }
  return connectionId;
}

function normalizeTrend(item: Record<string, unknown>): BlueskyTrendSummary | null {
  const title =
    typeof item.displayName === "string"
      ? item.displayName
      : typeof item.display_name === "string"
        ? item.display_name
        : typeof item.title === "string"
          ? item.title
          : typeof item.topic === "string"
            ? `#${item.topic}`
            : "";
  if (title.length === 0) return null;
  const link =
    typeof item.link === "string"
      ? item.link
      : typeof item.url === "string"
        ? item.url
        : typeof item.feedUri === "string"
          ? item.feedUri
          : "";
  const postCount =
    typeof item.postCount === "number"
      ? item.postCount
      : typeof item.post_count === "number"
        ? item.post_count
        : null;
  return { title, link, postCount };
}

export async function loadBlueskyTrends(host: BlogHost, connectionId: string): Promise<BlueskyTrendSummary[]> {
  const result = await host.multipass.tools.call(connectionId, "bsky_get_trending", {
    limit: BLUESKY_TRENDS_LIMIT,
  });
  if (result.isError) throw new Error("bsky_get_trending returned an error result");
  const structured = result.structuredContent as Record<string, unknown> | undefined;
  const items = Array.isArray(structured?.trends)
    ? (structured.trends as unknown[])
    : (() => {
        const parsed = parseJson(resultText(result), "bsky_get_trending") as Record<string, unknown> | unknown[] | null;
        if (Array.isArray(parsed)) return parsed;
        if (Array.isArray((parsed as Record<string, unknown>)?.trends)) {
          return (parsed as Record<string, unknown>).trends as unknown[];
        }
        return [];
      })();
  const trends: BlueskyTrendSummary[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const trend = normalizeTrend(item as Record<string, unknown>);
    if (trend) trends.push(trend);
  }
  return trends.slice(0, BLUESKY_TRENDS_LIMIT);
}

export async function loadBlueskyHomeState(host: BlogHost): Promise<BlueskyHomeState> {
  try {
    const connectionId = await ensureBlueskyConnection(host);
    const trends = await loadBlueskyTrends(host, connectionId);
    return { configured: true, trends };
  } catch {
    return {
      configured: true,
      trends: [],
      error: "Bluesky is unavailable right now. Try again in a moment.",
    };
  }
}
