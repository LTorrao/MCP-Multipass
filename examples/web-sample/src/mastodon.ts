import type { StoredTokenSet } from "../../../packages/token-vault/src/index.ts";
import { findConnection, parseJson, resultText } from "./blog.ts";
import type { BlogHost, MastodonHomeState, MastodonPost, MastodonTagSummary } from "./blog.ts";
import { resolveMastodonMcpUrl } from "./mastodon-mcp.ts";

export const MASTODON_CONNECTION_ID = "mastodon";
export const MASTODON_SCOPES = ["read:statuses", "read:accounts"];
const MASTODON_TAGS_LIMIT = 20;

export function mastodonCallbackUrl(env: Record<string, string | undefined>): string {
  const configured = env.MASTODON_CALLBACK_URL?.trim();
  return configured && configured.length > 0 ? configured : "http://127.0.0.1:8765/callback";
}

export interface MastodonConnectionState {
  connected: boolean;
  connectionId: string | null;
  error?: string;
}

/** Thrown from the silent connect authorize hook so the home page never starts an interactive flow. */
class MastodonSignInRequiredError extends Error {
  constructor() {
    super("Mastodon sign-in required");
    this.name = "MastodonSignInRequiredError";
  }
}

export function isMastodonAuthFailure(error: unknown): boolean {
  if (error instanceof Error && error.name === "AuthRequiredError") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\b401\b|unauthori[sz]ed|invalid_grant|invalid_token|re-?authori[sz]/i.test(message);
}

async function clearMastodonSession(host: BlogHost, connectionId: string | null): Promise<void> {
  if (connectionId !== null) {
    try {
      await host.multipass.disconnect(connectionId);
    } catch {
      // Best effort: the connection is unusable either way.
    }
    host.metadata.delete(connectionId);
  }
  try {
    await host.vault.deleteTokens(MASTODON_CONNECTION_ID);
  } catch {
    // Best effort: a failed delete must not crash the page.
  }
}

/**
 * Classifies a Mastodon failure for the browser without echoing raw upstream
 * OAuth/MCP error text (which can include token, client-secret or endpoint details).
 */
export function publicMastodonError(error: unknown): string {
  if (isMastodonAuthFailure(error)) {
    return "Mastodon sign-in is required. Return home and sign in with Mastodon.";
  }
  return "Mastodon is unavailable right now. Try again in a moment.";
}

function stringField(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") return value;
  }
  return "";
}

function normalizeTagSummary(raw: unknown): MastodonTagSummary {
  const record =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const count = (value: unknown): number => {
    const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  };
  return {
    name: stringField(record, "name"),
    url: stringField(record, "url"),
    uses: count(record.uses),
    accounts: count(record.accounts),
  };
}

export interface MastodonOauthClient {
  clientId: string;
  clientSecret: string;
  scopes: string[];
}

/**
 * Fetches the pre-registered Mastodon OAuth client from the local MCP server
 * (`GET <origin>/oauth-client`). Failures surface as generic errors; raw
 * upstream text and secrets are never propagated.
 */
export async function fetchMastodonOauthClient(host: BlogHost): Promise<MastodonOauthClient> {
  const url = resolveMastodonMcpUrl(host.env);
  let origin: URL;
  try {
    origin = new URL(url);
  } catch {
    throw new Error("Invalid Mastodon MCP URL");
  }
  let payload: Record<string, unknown>;
  try {
    const response = await fetch(`${origin.origin}/oauth-client`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error("Mastodon oauth-client unavailable");
    payload = (await response.json()) as Record<string, unknown>;
  } catch {
    throw new Error("Mastodon oauth-client unavailable");
  }
  if (
    typeof payload.clientId !== "string" ||
    payload.clientId.length === 0 ||
    typeof payload.clientSecret !== "string" ||
    payload.clientSecret.length === 0
  ) {
    throw new Error("Mastodon oauth-client unavailable");
  }
  const scopes =
    Array.isArray(payload.scopes) &&
    payload.scopes.length > 0 &&
    payload.scopes.every((scope) => typeof scope === "string" && scope.length > 0)
      ? payload.scopes.map((scope) => String(scope))
      : [...MASTODON_SCOPES];
  return { clientId: payload.clientId, clientSecret: payload.clientSecret, scopes };
}

/** Builds the generic object connection target for the local Mastodon MCP server. */
export async function buildMastodonTarget(host: BlogHost): Promise<Record<string, unknown>> {
  const client = await fetchMastodonOauthClient(host);
  return {
    url: resolveMastodonMcpUrl(host.env),
    id: MASTODON_CONNECTION_ID,
    name: "Mastodon",
    scopes: client.scopes,
    registration: "pre-registered",
    client: { clientId: client.clientId, clientSecret: client.clientSecret },
  };
}

/**
 * Resolves the Mastodon connection for server-side rendering: reuses an existing
 * connection in this process, or silently reconnects from vault tokens. When no
 * tokens are stored the page shows the sign-in button without touching the MCP
 * server. Never starts an interactive authorization flow.
 */
export async function ensureMastodonConnection(host: BlogHost): Promise<MastodonConnectionState> {
  const existing = findConnection(host, MASTODON_CONNECTION_ID);
  if (existing) return { connected: true, connectionId: existing };

  let stored: StoredTokenSet | null = null;
  try {
    stored = await host.vault.getTokens(MASTODON_CONNECTION_ID);
  } catch {
    stored = null;
  }
  if (!stored?.access_token) return { connected: false, connectionId: null };

  let target: Record<string, unknown>;
  try {
    target = await buildMastodonTarget(host);
  } catch (error) {
    // The local MCP server is unreachable; keep the stored tokens and let the
    // user retry rather than clearing a possibly valid session.
    return { connected: false, connectionId: null, error: publicMastodonError(error) };
  }
  try {
    const connectionId = await host.multipass.connect(
      target as Parameters<BlogHost["multipass"]["connect"]>[0],
      {
        authorize: async () => {
          throw new MastodonSignInRequiredError();
        },
      },
    );
    if (!host.metadata.has(connectionId)) {
      host.metadata.set(connectionId, {
        id: connectionId,
        label: "Mastodon",
        connectedAt: Date.now(),
      });
    }
    return { connected: true, connectionId };
  } catch (error) {
    // The stored tokens could not reconnect silently; clear them so the page
    // returns to the sign-in state instead of retrying a dead session forever.
    await clearMastodonSession(host, null);
    return { connected: false, connectionId: null, error: publicMastodonError(error) };
  }
}

export async function loadMastodonTrendingTags(
  host: BlogHost,
  connectionId: string,
): Promise<MastodonTagSummary[]> {
  const result = await host.multipass.tools.call(connectionId, "mastodon_trending_tags", {
    limit: MASTODON_TAGS_LIMIT,
  });
  const parsed = parseJson(resultText(result), "mastodon_trending_tags");
  if (!Array.isArray(parsed)) {
    throw new Error("mastodon_trending_tags did not return a list of hashtags");
  }
  return parsed.map((item) => normalizeTagSummary(item));
}

export async function loadMastodonPost(
  host: BlogHost,
  connectionId: string,
  id: string,
): Promise<MastodonPost | null> {
  const result = await host.multipass.tools.call(connectionId, "mastodon_get_post", { id });
  if (result.isError) {
    const text = (result.content ?? [])
      .map((item) => (typeof item.text === "string" ? item.text : ""))
      .join("\n")
      .trim();
    if (/^Unknown post:/i.test(text)) return null;
    throw new Error(text || "mastodon_get_post failed");
  }
  const parsed = parseJson(resultText(result), "mastodon_get_post");
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("mastodon_get_post did not return a post object");
  }
  const record = parsed as Record<string, unknown>;
  return {
    id: stringField(record, "id") || id,
    author: stringField(record, "author"),
    createdAt: stringField(record, "createdAt", "created_at", "date"),
    url: stringField(record, "url"),
    text: stringField(record, "text"),
  };
}

/**
 * Always returns a Mastodon home state (the preset needs no env credentials);
 * signed-out when there is no usable connection, otherwise the instance's
 * trending hashtags.
 */
export async function loadMastodonHomeState(host: BlogHost): Promise<MastodonHomeState> {
  const connection = await ensureMastodonConnection(host);
  if (!connection.connected || connection.connectionId === null) {
    return {
      configured: true,
      connected: false,
      tags: [],
      ...(connection.error !== undefined ? { error: connection.error } : {}),
    };
  }
  try {
    const tags = await loadMastodonTrendingTags(host, connection.connectionId);
    return { configured: true, connected: true, tags };
  } catch (error) {
    if (isMastodonAuthFailure(error)) {
      await clearMastodonSession(host, connection.connectionId);
    }
    return { configured: true, connected: false, tags: [], error: publicMastodonError(error) };
  }
}
