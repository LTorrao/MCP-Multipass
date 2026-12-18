import type { StoredTokenSet } from "../../../packages/token-vault/src/index.ts";
import { findConnection, parseJson, resultText } from "./blog.ts";
import type { BlogHost, TelegramHomeState } from "./blog.ts";

export const TELEGRAM_CONNECTION_ID = "telegram";
/** Hosted Telegram MCP server (unofficial Chatroost); override with TELEGRAM_MCP_URL for tests and self-hosted proxies. */
export const TELEGRAM_MCP_URL = "https://mcp.mcp-telegram.com/mcp";
export const TELEGRAM_CHATS_LIMIT = 10;

export function resolveTelegramMcpUrl(env: Record<string, string | undefined>): string {
  const configured = env.TELEGRAM_MCP_URL?.trim();
  return configured !== undefined && configured.length > 0 ? configured : TELEGRAM_MCP_URL;
}

export interface TelegramChatSummary {
  title: string;
  lastMessage: string;
  lastMessageAt: string | null;
}

/** Thrown from the silent connect authorize hook so the home page never starts an interactive flow. */
class TelegramSignInRequiredError extends Error {
  constructor() {
    super("Telegram sign-in required");
    this.name = "TelegramSignInRequiredError";
  }
}

export function isTelegramAuthFailure(error: unknown): boolean {
  if (error instanceof Error && error.name === "AuthRequiredError") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\b401\b|unauthori[sz]ed|invalid_grant|invalid_token|re-?authori[sz]/i.test(message);
}

async function clearTelegramSession(host: BlogHost, connectionId: string | null): Promise<void> {
  if (connectionId !== null) {
    try {
      await host.multipass.disconnect(connectionId);
    } catch {
      // Best effort: the connection is unusable either way.
    }
    host.metadata.delete(connectionId);
  }
  try {
    await host.vault.deleteTokens(TELEGRAM_CONNECTION_ID);
  } catch {
    // Best effort cleanup; the page still returns to the sign-in state.
  }
}

interface TelegramConnectionState {
  connected: boolean;
  connectionId: string | null;
  error?: string;
}

export async function ensureTelegramConnection(host: BlogHost): Promise<TelegramConnectionState> {
  const existing = findConnection(host, TELEGRAM_CONNECTION_ID);
  if (existing) return { connected: true, connectionId: existing };

  let stored: StoredTokenSet | null = null;
  try {
    stored = await host.vault.getTokens(TELEGRAM_CONNECTION_ID);
  } catch {
    stored = null;
  }
  if (!stored?.access_token) return { connected: false, connectionId: null };

  try {
    const connectionId = await host.multipass.connect(resolveTelegramMcpUrl(host.env), {
      connectionId: TELEGRAM_CONNECTION_ID,
      authorize: async () => {
        throw new TelegramSignInRequiredError();
      },
    });
    if (!host.metadata.has(connectionId)) {
      host.metadata.set(connectionId, {
        id: connectionId,
        label: TELEGRAM_CONNECTION_ID,
        connectedAt: Date.now(),
      });
    }
    return { connected: true, connectionId };
  } catch (error) {
    // The stored tokens could not reconnect silently; clear them so the page
    // returns to the sign-in state instead of retrying a dead session forever.
    await clearTelegramSession(host, null);
    return { connected: false, connectionId: null, error: publicTelegramError(error) };
  }
}

function publicTelegramError(error: unknown): string {
  return "Telegram is unavailable right now. Try again in a moment.";
}

function normalizeChat(item: Record<string, unknown>): TelegramChatSummary | null {
  const title =
    typeof item.title === "string"
      ? item.title
      : typeof item.name === "string"
        ? item.name
        : typeof item.chatTitle === "string"
          ? item.chatTitle
          : "";
  if (title.length === 0) return null;
  const lastMessage =
    typeof item.lastMessage === "string"
      ? item.lastMessage
      : typeof item.lastMessagePreview === "string"
        ? item.lastMessagePreview
        : typeof item.preview === "string"
          ? item.preview
          : typeof item.text === "string"
            ? item.text
            : "";
  const lastMessageAt =
    typeof item.lastMessageAt === "string"
      ? item.lastMessageAt
      : typeof item.lastMessageDate === "string"
        ? item.lastMessageDate
        : typeof item.date === "string"
          ? item.date
          : null;
  return { title, lastMessage, lastMessageAt };
}

export async function loadTelegramChats(host: BlogHost, connectionId: string): Promise<TelegramChatSummary[]> {
  const result = await host.multipass.tools.call(connectionId, "telegram-list-chats", {
    limit: TELEGRAM_CHATS_LIMIT,
  });
  const parsed = parseJson(resultText(result), "telegram-list-chats") as Record<string, unknown> | unknown[] | null;
  const items = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>)?.chats)
      ? ((parsed as Record<string, unknown>).chats as unknown[])
      : [];
  const chats: TelegramChatSummary[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const chat = normalizeChat(item as Record<string, unknown>);
    if (chat) chats.push(chat);
  }
  return chats.slice(0, TELEGRAM_CHATS_LIMIT);
}

export async function loadTelegramHomeState(host: BlogHost): Promise<TelegramHomeState> {
  // The Telegram box only needs a URL override; the hosted server authenticates via OAuth sign-in.
  const configured = resolveTelegramMcpUrl(host.env) !== undefined;
  const connection = await ensureTelegramConnection(host);
  if (!connection.connected || connection.connectionId === null) {
    return {
      configured,
      connected: false,
      chats: [],
      ...(connection.error !== undefined ? { error: connection.error } : {}),
    };
  }
  try {
    const chats = await loadTelegramChats(host, connection.connectionId);
    return { configured, connected: true, chats };
  } catch (error) {
    if (isTelegramAuthFailure(error)) {
      await clearTelegramSession(host, connection.connectionId);
    }
    return { configured, connected: false, chats: [], error: publicTelegramError(error) };
  }
}
