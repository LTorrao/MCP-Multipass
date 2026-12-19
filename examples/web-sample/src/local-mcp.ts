import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { isSea } from "node:sea";
import { fileURLToPath } from "node:url";

export const DEFAULT_LOCAL_MCP_PORT = 8786;
export const DEFAULT_LOCAL_MCP_URL = `http://127.0.0.1:${DEFAULT_LOCAL_MCP_PORT}/mcp`;

/**
 * Local example servers are off by default: the web sample runs with zero local
 * processes and uses remote MCP servers (GitHub, Notion, Hugging Face, or any
 * URL). Set WEB_SAMPLE_START_LOCAL_SERVERS=1 to auto-start the local example
 * servers (offline blog feed, Gmail, Mastodon) again.
 */
export function isLocalServersEnabled(env: Record<string, string | undefined>): boolean {
  const value = env.WEB_SAMPLE_START_LOCAL_SERVERS?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

/** True when the user explicitly pointed LOCAL_MCP_URL at an MCP server. */
export function hasExplicitLocalMcpUrl(env: Record<string, string | undefined>): boolean {
  const configured = env.LOCAL_MCP_URL?.trim();
  return configured !== undefined && configured.length > 0;
}

export function defaultLocalMcpUrl(env: Record<string, string | undefined>): string {
  const port = env.LOCAL_MCP_PORT?.trim();
  return `http://127.0.0.1:${port && port.length > 0 ? port : String(DEFAULT_LOCAL_MCP_PORT)}/mcp`;
}

export function resolveLocalMcpUrl(env: Record<string, string | undefined>): string {
  const configured = env.LOCAL_MCP_URL?.trim();
  return configured && configured.length > 0 ? configured : defaultLocalMcpUrl(env);
}

export function isDefaultLocalMcpUrl(env: Record<string, string | undefined>): boolean {
  const target = resolveLocalMcpUrl(env).replace(/\/+$/, "");
  const fallback = defaultLocalMcpUrl(env).replace(/\/+$/, "");
  return target === fallback;
}

export function isListening(host: string, port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

export interface ManagedLocalMcpServer {
  url: string;
  stop: () => Promise<void>;
}

export function killChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Best effort cleanup.
      }
      resolve();
    }, 2000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill("SIGTERM");
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

/**
 * Inside the standalone packaged build the bundled local MCP server is a
 * sibling `McpServer/mcp-server.exe` (Windows) or `McpServer/mcp-server`
 * (macOS) of either the SEA executable or the folder-mode bundle
 * (`server.cjs` run as `node server.cjs` by the bundled runtime); in the
 * normal Node workflow it is the TypeScript source run by the same node
 * binary.
 */
function resolveLocalServerLaunch(): { command: string; args: string[] } {
  const serverNames = process.platform === "win32" ? ["mcp-server.exe"] : ["mcp-server", "mcp-server.exe"];
  const baseDirs = [dirname(process.execPath)];
  const scriptArg = process.argv[1];
  if (scriptArg) baseDirs.unshift(dirname(scriptArg));
  const candidates = baseDirs.flatMap((dir) =>
    serverNames.flatMap((name) => [join(dir, "McpServer", name), join(dir, "..", "McpServer", name)]),
  );
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return { command: candidate, args: [] };
    }
  }
  if (isSea()) {
    throw new Error(
      `Bundled local MCP server not found next to the executable (looked for ${candidates.join(", ")})`,
    );
  }
  const customServerPath = fileURLToPath(new URL("../../custom-mcp-server/src/server.ts", import.meta.url));
  return { command: process.execPath, args: [customServerPath] };
}

/**
 * Starts the bundled local custom MCP server only when the configured target is
 * the default local URL and nothing is already listening there. Non-default URLs
 * are never auto-spawned. Returns null when no child process is owned.
 */
export async function ensureLocalMcpServer(
  env: Record<string, string | undefined>,
): Promise<ManagedLocalMcpServer | null> {
  if (!isDefaultLocalMcpUrl(env)) return null;

  const url = defaultLocalMcpUrl(env);
  const parsed = new URL(url);
  const host = parsed.hostname;
  const port = Number(parsed.port || (parsed.protocol === "https:" ? "443" : "80"));
  if (await isListening(host, port)) return null;

  const launch = resolveLocalServerLaunch();
  const child = spawn(launch.command, launch.args, {
    env: {
      ...process.env,
      ...env,
      PORT: String(port),
      MCP_PORT: String(port),
      MCP_HOST: host,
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
    await waitForHealthWithExit(baseUrl, child, () => stderrText);
  } catch (error) {
    await killChild(child);
    throw error;
  }

  console.log(`Auto-started local custom MCP server at ${baseUrl} (pid ${child.pid ?? "unknown"})`);

  return {
    url,
    stop: async () => {
      await killChild(child);
    },
  };
}

export async function waitForHealthWithExit(
  baseUrl: string,
  child: ChildProcess,
  getStderr: () => string,
  label = "Local custom MCP server",
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      const stderr = getStderr().trim();
      throw new Error(
        `${label} exited before becoming ready (${child.exitCode ?? child.signalCode})` +
          (stderr.length > 0 ? `: ${stderr}` : ""),
      );
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
      lastError = new Error(`health returned ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${label} did not become healthy at ${baseUrl}: ${String(lastError)}`);
}
