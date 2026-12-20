import { findConnection, parseJson, resultText } from "../blog.ts";
import type { BlogHost } from "../blog.ts";

export const HACKERNEWS_CONNECTION_ID = "hackernews";
/** Public hosted hn-mcp-server (cyanheads); override with HN_MCP_URL for tests and self-hosted proxies. */
export const HACKERNEWS_MCP_URL = "https://hn.caseyjhand.com/mcp";
export const HACKERNEWS_STORIES_LIMIT = 10;

export function resolveHackerNewsMcpUrl(env: Record<string, string | undefined>): string {
  const configured = env.HN_MCP_URL?.trim();
  return configured !== undefined && configured.length > 0 ? configured : HACKERNEWS_MCP_URL;
}

export interface HackerNewsStorySummary {
  title: string;
  url: string;
  points: number | null;
  comments: number | null;
  author: string | null;
}

export interface HackerNewsHomeState {
  configured: boolean;
  stories: HackerNewsStorySummary[];
  error?: string;
}

/**
 * Reuses an existing Hacker News connection in this process or connects
 * anonymously to the hosted remote MCP server. The hosted server allows
 * anonymous read-only access, so no interactive authorization flow is started.
 */
async function ensureHackerNewsConnection(host: BlogHost): Promise<string> {
  const existing = findConnection(host, HACKERNEWS_CONNECTION_ID);
  if (existing) return existing;
  const connectionId = await host.multipass.connect(
    {
      url: resolveHackerNewsMcpUrl(host.env),
      id: HACKERNEWS_CONNECTION_ID,
      name: "Hacker News",
    } as Parameters<BlogHost["multipass"]["connect"]>[0],
    {
      authorize: async () => {
        throw new Error("The hosted Hacker News MCP server allows anonymous read access; no sign-in is needed.");
      },
    },
  );
  if (!host.metadata.has(connectionId)) {
    host.metadata.set(connectionId, {
      id: connectionId,
      label: HACKERNEWS_CONNECTION_ID,
      connectedAt: Date.now(),
    });
  }
  return connectionId;
}

function normalizeStory(item: Record<string, unknown>): HackerNewsStorySummary | null {
  const title = typeof item.title === "string" ? item.title : "";
  if (title.length === 0) return null;
  const id =
    typeof item.id === "number" || (typeof item.id === "string" && item.id.length > 0) ? String(item.id) : "";
  const explicitUrl = typeof item.url === "string" ? item.url : "";
  const url =
    explicitUrl.length > 0 ? explicitUrl : id.length > 0 ? `https://news.ycombinator.com/item?id=${id}` : "";
  const points = typeof item.score === "number" ? item.score : typeof item.points === "number" ? item.points : null;
  const comments =
    typeof item.descendants === "number"
      ? item.descendants
      : typeof item.comments === "number"
        ? item.comments
        : null;
  const author =
    typeof item.by === "string" && item.by.length > 0
      ? item.by
      : typeof item.author === "string" && item.author.length > 0
        ? item.author
        : null;
  return { title, url, points, comments, author };
}

export async function loadHackerNewsStories(
  host: BlogHost,
  connectionId: string,
): Promise<HackerNewsStorySummary[]> {
  const result = await host.multipass.tools.call(connectionId, "hn_get_stories", {
    feed: "top",
    count: HACKERNEWS_STORIES_LIMIT,
  });
  if (result.isError) throw new Error("hn_get_stories returned an error result");
  const structured = result.structuredContent as Record<string, unknown> | undefined;
  const items = Array.isArray(structured?.stories)
    ? (structured.stories as unknown[])
    : (() => {
        const parsed = parseJson(resultText(result), "hn_get_stories") as Record<string, unknown> | unknown[] | null;
        if (Array.isArray(parsed)) return parsed;
        if (Array.isArray((parsed as Record<string, unknown>)?.stories)) {
          return (parsed as Record<string, unknown>).stories as unknown[];
        }
        return [];
      })();
  const stories: HackerNewsStorySummary[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const story = normalizeStory(item as Record<string, unknown>);
    if (story) stories.push(story);
  }
  return stories.slice(0, HACKERNEWS_STORIES_LIMIT);
}

export async function loadHackerNewsHomeState(host: BlogHost): Promise<HackerNewsHomeState> {
  try {
    const connectionId = await ensureHackerNewsConnection(host);
    const stories = await loadHackerNewsStories(host, connectionId);
    return { configured: true, stories };
  } catch {
    return {
      configured: true,
      stories: [],
      error: "Hacker News is unavailable right now. Try again in a moment.",
    };
  }
}
