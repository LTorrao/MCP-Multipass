import type { StoredTokenSet } from "../../../packages/token-vault/src/index.ts";
import { findConnection, parseJson, resultText } from "./blog.ts";
import type { BlogHost, GmailHomeState, MailMessage, MailSummary } from "./blog.ts";

export const GMAIL_CONNECTION_ID = "gmail";

export function isGmailConfigured(env: Record<string, string | undefined>): boolean {
  return Boolean(env.GMAIL_CLIENT_ID && env.GMAIL_CLIENT_SECRET);
}

export interface GmailConnectionState {
  connected: boolean;
  connectionId: string | null;
  error?: string;
}

/** Thrown from the silent connect authorize hook so the home page never starts an interactive flow. */
class GmailSignInRequiredError extends Error {
  constructor() {
    super("Gmail sign-in required");
    this.name = "GmailSignInRequiredError";
  }
}

export function isGmailAuthFailure(error: unknown): boolean {
  if (error instanceof Error && error.name === "AuthRequiredError") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\b401\b|unauthori[sz]ed|invalid_grant|invalid_token|re-?authori[sz]/i.test(message);
}

async function clearGmailSession(host: BlogHost, connectionId: string | null): Promise<void> {
  if (connectionId !== null) {
    try {
      await host.multipass.disconnect(connectionId);
    } catch {
      // Best effort: the connection is unusable either way.
    }
    host.metadata.delete(connectionId);
  }
  try {
    await host.vault.deleteTokens(GMAIL_CONNECTION_ID);
  } catch {
    // Best effort: a failed delete must not crash the page.
  }
}

/**
 * Classifies a Gmail failure for the browser without echoing raw upstream
 * OAuth/MCP error text (which can include token or endpoint details).
 */
export function publicGmailError(error: unknown): string {
  if (isGmailAuthFailure(error)) {
    return "Gmail sign-in is required. Return home and sign in with Google.";
  }
  return "Gmail is unavailable right now. Try again in a moment.";
}

function stringField(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") return value;
  }
  return "";
}

function normalizeMailSummary(raw: unknown, index: number): MailSummary {
  const record =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    id: stringField(record, "id") || `message-${index + 1}`,
    from: stringField(record, "from"),
    subject: stringField(record, "subject") || "(no subject)",
    date: stringField(record, "date"),
    snippet: stringField(record, "snippet"),
  };
}

/**
 * Resolves the Gmail connection for server-side rendering: reuses an existing
 * connection in this process, or silently reconnects from vault tokens. When no
 * tokens are stored the page shows the sign-in button without touching the MCP
 * server. Never starts an interactive authorization flow.
 */
export async function ensureGmailConnection(host: BlogHost): Promise<GmailConnectionState> {
  const existing = findConnection(host, GMAIL_CONNECTION_ID);
  if (existing) return { connected: true, connectionId: existing };

  let stored: StoredTokenSet | null = null;
  try {
    stored = await host.vault.getTokens(GMAIL_CONNECTION_ID);
  } catch {
    stored = null;
  }
  if (!stored?.access_token) return { connected: false, connectionId: null };

  try {
    const connectionId = await host.multipass.connect("gmail", {
      authorize: async () => {
        throw new GmailSignInRequiredError();
      },
    });
    if (!host.metadata.has(connectionId)) {
      host.metadata.set(connectionId, {
        id: connectionId,
        label: GMAIL_CONNECTION_ID,
        connectedAt: Date.now(),
      });
    }
    return { connected: true, connectionId };
  } catch (error) {
    // The stored tokens could not reconnect silently; clear them so the page
    // returns to the sign-in state instead of retrying a dead session forever.
    await clearGmailSession(host, null);
    return { connected: false, connectionId: null, error: publicGmailError(error) };
  }
}

export async function loadGmailMessages(host: BlogHost, connectionId: string): Promise<MailSummary[]> {
  const result = await host.multipass.tools.call(connectionId, "gmail_list_messages", {});
  const parsed = parseJson(resultText(result), "gmail_list_messages");
  if (!Array.isArray(parsed)) {
    throw new Error("gmail_list_messages did not return a list of messages");
  }
  return parsed.map((item, index) => normalizeMailSummary(item, index));
}

export async function loadGmailMessage(
  host: BlogHost,
  connectionId: string,
  id: string,
): Promise<MailMessage | null> {
  const result = await host.multipass.tools.call(connectionId, "gmail_get_message", { id });
  if (result.isError) {
    const text = (result.content ?? [])
      .map((item) => (typeof item.text === "string" ? item.text : ""))
      .join("\n")
      .trim();
    if (/^Unknown message:/i.test(text)) return null;
    throw new Error(text || "gmail_get_message failed");
  }
  const parsed = parseJson(resultText(result), "gmail_get_message");
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("gmail_get_message did not return a message object");
  }
  const record = parsed as Record<string, unknown>;
  const summary = normalizeMailSummary(parsed, 0);
  return {
    ...summary,
    id: stringField(record, "id") || id,
    body: stringField(record, "body"),
  };
}

/**
 * Returns null when Gmail is not configured (judges' default home page stays
 * unchanged). Otherwise returns the signed-in inbox or the signed-out state,
 * including a short error when a connection or tool call fails.
 */
export async function loadGmailHomeState(host: BlogHost): Promise<GmailHomeState | null> {
  if (!isGmailConfigured(host.env)) return null;
  const connection = await ensureGmailConnection(host);
  if (!connection.connected || connection.connectionId === null) {
    return {
      configured: true,
      connected: false,
      messages: [],
      ...(connection.error !== undefined ? { error: connection.error } : {}),
    };
  }
  try {
    const messages = await loadGmailMessages(host, connection.connectionId);
    return { configured: true, connected: true, messages };
  } catch (error) {
    if (isGmailAuthFailure(error)) {
      await clearGmailSession(host, connection.connectionId);
    }
    return { configured: true, connected: false, messages: [], error: publicGmailError(error) };
  }
}
