import { spawn } from "node:child_process";
import { isSea } from "node:sea";
import { fileURLToPath } from "node:url";
import { isListening, killChild, waitForHealthWithExit } from "./local-mcp.ts";
import type { ManagedLocalMcpServer } from "./local-mcp.ts";

export const DEFAULT_GMAIL_MCP_PORT = 8787;
export const DEFAULT_GMAIL_MCP_URL = `http://127.0.0.1:${DEFAULT_GMAIL_MCP_PORT}/mcp`;

export function resolveGmailMcpUrl(env: Record<string, string | undefined>): string {
  const configured = env.GMAIL_MCP_URL?.trim();
  return configured && configured.length > 0 ? configured : DEFAULT_GMAIL_MCP_URL;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

function resolveGmailMcpPort(env: Record<string, string | undefined>, url: URL): number {
  const explicit = env.GMAIL_MCP_PORT?.trim();
  if (explicit && explicit.length > 0) {
    const port = Number(explicit);
    if (Number.isInteger(port) && port > 0) return port;
  }
  if (url.port.length > 0) {
    const port = Number(url.port);
    if (Number.isInteger(port) && port > 0) return port;
  }
  return DEFAULT_GMAIL_MCP_PORT;
}

function resolveGmailServerLaunch(): { command: string; args: string[] } {
  const gmailServerPath = fileURLToPath(
    new URL("../../custom-mcp-server/src/gmail-server.ts", import.meta.url),
  );
  return { command: process.execPath, args: [gmailServerPath] };
}

/**
 * Auto-starts the Gmail MCP server for the presenter flow only when Gmail OAuth
 * credentials are configured, the configured URL is loopback, and nothing is
 * already listening on the Gmail MCP port. Reuses an existing server and never
 * spawns when Gmail is not configured.
 */
export async function ensureGmailMcpServer(
  env: Record<string, string | undefined>,
): Promise<ManagedLocalMcpServer | null> {
  if (!env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET) return null;
  // The Gmail server is only bundled as TypeScript source for the local workflow.
  if (isSea()) return null;

  const url = resolveGmailMcpUrl(env);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" || !isLoopbackHost(parsed.hostname)) return null;

  const host = parsed.hostname === "localhost" ? "127.0.0.1" : parsed.hostname;
  const port = resolveGmailMcpPort(env, parsed);
  if (await isListening(host, port)) return null;

  const launch = resolveGmailServerLaunch();
  const child = spawn(launch.command, launch.args, {
    env: {
      ...process.env,
      ...env,
      GMAIL_MCP_PORT: String(port),
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderrText = "";
  child.stderr?.on("data", (chunk) => {
    stderrText += String(chunk);
  });
  child.on("error", (error) => {
    stderrText += `${String(error)}\n`;
  });

  const baseUrl = `${parsed.protocol}//${host}:${port}`;
  try {
    await waitForHealthWithExit(baseUrl, child, () => stderrText, "Gmail MCP server");
  } catch (error) {
    await killChild(child);
    throw error;
  }

  console.log(`Auto-started Gmail MCP server at ${baseUrl} (pid ${child.pid ?? "unknown"})`);

  return {
    url,
    stop: async () => {
      await killChild(child);
    },
  };
}
