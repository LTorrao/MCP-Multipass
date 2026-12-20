import type { BlogHost } from "./blog.ts";
import { findConnection } from "./blog.ts";

export const HUGGINGFACE_CONNECTION_ID = "huggingface";
export const HUGGINGFACE_MCP_URL = "https://huggingface.co/mcp";
export const HUGGINGFACE_PAPERS_LIMIT = 3;

export function resolveHuggingFaceMcpUrl(env: Record<string, string | undefined>): string {
  const configured = env.HF_MCP_URL?.trim();
  return configured && configured.length > 0 ? configured : HUGGINGFACE_MCP_URL;
}

export interface PaperSummary {
  id: string;
  title: string;
  upvotes: number;
  url: string;
  summary: string;
}

export interface HuggingFaceHomeState {
  configured: boolean;
  papers: PaperSummary[];
  source?: "trending";
  error?: string;
}

/** Thrown from the silent connect authorize hook so the home page never starts an interactive flow. */
class HuggingFaceSignInRequiredError extends Error {
  constructor() {
    super("Hugging Face MCP sign-in required");
    this.name = "HuggingFaceSignInRequiredError";
  }
}

function stringField(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") return value;
  }
  return "";
}

function numberField(record: Record<string, unknown>, ...keys: string[]): number {
  for (const key of keys) {
    const value = record[key];
    const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function normalizePaper(raw: unknown): PaperSummary {
  const record =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const id = stringField(record, "path", "name", "id");
  const title = stringField(record, "title");
  const url = stringField(record, "url", "web", "web_url");
  return {
    id,
    title,
    upvotes: numberField(record, "upvotes", "votes"),
    url: url.length > 0 ? url : id.length > 0 ? `https://huggingface.co/papers/${id}` : "",
    summary: stringField(record, "description", "summary"),
  };
}

function contentText(result: unknown): string {
  const record = typeof result === "object" && result !== null ? (result as Record<string, unknown>) : {};
  const content = Array.isArray(record.content) ? (record.content as Array<Record<string, unknown>>) : [];
  return content
    .map((item) => (typeof item.text === "string" ? item.text : ""))
    .join("\n")
    .trim();
}

/**
 * Extracts paper entries from the hf_fs tool result. Prefers the server's
 * structuredContent (results[].result.entries); falls back to parsing the
 * markdown table rows in the text content.
 */
function readPaperFeed(result: unknown): { papers: PaperSummary[]; explicitlyEmpty: boolean } {
  const record = typeof result === "object" && result !== null ? (result as Record<string, unknown>) : {};
  const structured = record.structuredContent as Record<string, unknown> | undefined;
  const results = Array.isArray(structured?.results) ? (structured.results as Array<Record<string, unknown>>) : [];
  for (const operation of results) {
    const opResult =
      typeof operation?.result === "object" && operation.result !== null
        ? (operation.result as Record<string, unknown>)
        : null;
    const entries = Array.isArray(opResult?.entries) ? opResult.entries : null;
    if (entries) {
      return {
        papers: entries.map((entry) => normalizePaper(entry)).filter((paper) => paper.title.length > 0),
        explicitlyEmpty: results.length === 1 && operation.status === "success" && entries.length === 0,
      };
    }
  }
  const papers: PaperSummary[] = [];
  for (const line of contentText(result).split(/\r?\n/)) {
    if (!line.startsWith("| paper |")) continue;
    const columns = line.split("|").map((column) => column.trim());
    const id = columns[2] ?? "";
    const details = columns[5] ?? "";
    const titleMatch = /title=(.*?)(?:, summary=|, upvotes=|, created=|, published=|, daily papers=|, web=|, arXiv=|$)/.exec(details);
    const upvotesMatch = /upvotes=(\d+)/.exec(details);
    const webMatch = /web=(\S+?)(?:,|$)/.exec(details);
    const title = titleMatch?.[1] ?? "";
    if (title.length === 0) continue;
    papers.push({
      id,
      title,
      upvotes: upvotesMatch ? Number.parseInt(upvotesMatch[1] ?? "0", 10) : 0,
      url: webMatch?.[1] ?? (id.length > 0 ? `https://huggingface.co/papers/${id}` : ""),
      summary: "",
    });
  }
  return { papers, explicitlyEmpty: false };
}

export function parseHuggingFaceEntries(result: unknown): PaperSummary[] {
  return readPaperFeed(result).papers;
}

/**
 * Reuses an existing Hugging Face connection in this process or connects
 * anonymously to the hosted remote MCP server. The hosted server allows
 * anonymous read-only access, so no interactive authorization flow is started.
 */
async function ensureHuggingFaceConnection(host: BlogHost): Promise<string> {
  const existing = findConnection(host, HUGGINGFACE_CONNECTION_ID);
  if (existing) return existing;
  const connectionId = await host.multipass.connect(
    {
      url: resolveHuggingFaceMcpUrl(host.env),
      id: HUGGINGFACE_CONNECTION_ID,
      name: "Hugging Face",
    } as Parameters<BlogHost["multipass"]["connect"]>[0],
    {
      authorize: async () => {
        throw new HuggingFaceSignInRequiredError();
      },
    },
  );
  if (!host.metadata.has(connectionId)) {
    host.metadata.set(connectionId, {
      id: connectionId,
      label: "Hugging Face",
      connectedAt: Date.now(),
    });
  }
  return connectionId;
}

async function listPapers(host: BlogHost, connectionId: string, uri: string) {
  const result = await host.multipass.tools.call(connectionId, "hf_fs", {
    operations: [{ cmd: "ls", args: [uri, "--limit", String(HUGGINGFACE_PAPERS_LIMIT)] }],
  });
  if (result.isError) {
    throw new Error("hf_fs returned an error result");
  }
  return readPaperFeed(result);
}

/** Loads up to three daily papers over MCP, using trending only for an explicitly empty daily feed. */
export async function loadHuggingFacePapers(host: BlogHost): Promise<HuggingFaceHomeState> {
  try {
    const connectionId = await ensureHuggingFaceConnection(host);
    const daily = await listPapers(host, connectionId, "hf://papers/daily/latest");
    if (daily.explicitlyEmpty) {
      const trending = await listPapers(host, connectionId, "hf://papers/trending");
      const papers = trending.papers.slice(0, HUGGINGFACE_PAPERS_LIMIT);
      if (papers.length > 0) return { configured: true, papers, source: "trending" };
    }
    return { configured: true, papers: daily.papers.slice(0, HUGGINGFACE_PAPERS_LIMIT) };
  } catch {
    return {
      configured: true,
      papers: [],
      error: "Hugging Face MCP is unavailable right now. Try again in a moment.",
    };
  }
}
