import { spawn } from "node:child_process";
import { isSea } from "node:sea";
import { fileURLToPath } from "node:url";
import { isListening, killChild, waitForHealthWithExit } from "./local-mcp.ts";
import type { ManagedLocalMcpServer } from "./local-mcp.ts";

export const DEFAULT_MASTODON_MCP_PORT = 8788;
export const DEFAULT_MASTODON_MCP_URL = `http://127.0.0.1:${DEFAULT_MASTODON_MCP_PORT}/mcp`;

function validPort(value: string | undefined): number | null {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.length === 0) return null;
  const port = Number(trimmed);
  return Number.isInteger(port) && port > 0 ? port : null;
}

export function resolveMastodonMcpUrl(env: Record<string, string | undefined>): string {
  const configured = env.MASTODON_MCP_URL?.trim();
  if (configured && configured.length > 0) return configured;
  const port = validPort(env.MASTODON_MCP_PORT) ?? DEFAULT_MASTODON_MCP_PORT;
  return `http://127.0.0.1:${port}/mcp`;
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
}

function resolveMastodonMcpPort(env: Record<string, string | undefined>, url: URL): number {
  const explicit = validPort(env.MASTODON_MCP_PORT);
  if (explicit !== null) return explicit;
  if (url.port.length > 0) {
    const port = Number(url.port);
    if (Number.isInteger(port) && port > 0) return port;
  }
  return DEFAULT_MASTODON_MCP_PORT;
}

function resolveMastodonServerLaunch(): { command: string; args: string[] } {
  const mastodonServerPath = fileURLToPath(
    new URL("../../custom-mcp-server/src/mastodon-server.ts", import.meta.url),
  );
  return { command: process.execPath, args: [mastodonServerPath] };
}

/**
 * Auto-starts the Mastodon MCP server when the resolved URL is loopback and
 * nothing is already listening there (the server registers the Mastodon app
 * lazily, so no env credentials are required). Reuses an existing server and
 * never spawns inside the standalone executable or for non-loopback URLs.
 */
export async function ensureMastodonMcpServer(
  env: Record<string, string | undefined>,
): Promise<ManagedLocalMcpServer | null> {
  // The Mastodon server is only bundled as TypeScript source for the local workflow.
  if (isSea()) return null;

  const url = resolveMastodonMcpUrl(env);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" || !isLoopbackHost(parsed.hostname)) return null;

  const host = parsed.hostname === "localhost" ? "127.0.0.1" : parsed.hostname;
  const port = resolveMastodonMcpPort(env, parsed);
  if (await isListening(host, port)) return null;

  const launch = resolveMastodonServerLaunch();
  const child = spawn(launch.command, launch.args, {
    env: {
      ...process.env,
      ...env,
      MASTODON_MCP_PORT: String(port),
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
    await waitForHealthWithExit(baseUrl, child, () => stderrText, "Mastodon MCP server");
  } catch (error) {
    await killChild(child);
    throw error;
  }

  console.log(`Auto-started Mastodon MCP server at ${baseUrl} (pid ${child.pid ?? "unknown"})`);

  return {
    url,
    stop: async () => {
      await killChild(child);
    },
  };
}
