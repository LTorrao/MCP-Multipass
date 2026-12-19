import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { readFile } from "node:fs/promises";
import { isSea } from "node:sea";
import { fileURLToPath } from "node:url";
import { createWebSampleApp } from "./app.ts";
import { BAKED_ENV } from "./baked-env.ts";
import { ensureGmailMcpServer } from "./gmail-mcp.ts";
import { ensureMastodonMcpServer } from "./mastodon-mcp.ts";
import { ensureLocalMcpServer, isLocalServersEnabled } from "./local-mcp.ts";
import type { ManagedLocalMcpServer } from "./local-mcp.ts";

function parseEnvFile(text: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) continue;
    const withoutExport = line.startsWith("export ") ? line.slice("export ".length).trim() : line;
    const separator = withoutExport.indexOf("=");
    if (separator <= 0) continue;
    const key = withoutExport.slice(0, separator).trim();
    let value = withoutExport.slice(separator + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    if (key.length > 0) result[key] = value;
  }
  return result;
}

async function loadLocalEnv(): Promise<Record<string, string>> {
  if (process.env.WEB_SAMPLE_DISABLE_DOTENV === "1" || isSea()) return {};
  const envFilePath = fileURLToPath(new URL("../.env.local", import.meta.url));
  try {
    const text = await readFile(envFilePath, "utf8");
    return parseEnvFile(text);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return {};
    throw error;
  }
}

/**
 * Listens on the requested port; when the port was not explicitly configured and
 * is already taken, tries the next few ports so a double-clicked executable
 * still starts instead of failing.
 */
function listenWithFallback(server: Server, host: string, basePort: number, explicitPort: boolean): Promise<number> {
  const maxAttempts = explicitPort ? 1 : 10;
  return new Promise((resolvePort, rejectPort) => {
    let attempt = 0;
    const tryListen = (): void => {
      const candidate = basePort + attempt;
      const onError = (error: NodeJS.ErrnoException): void => {
        server.removeListener("listening", onListening);
        if (error.code === "EADDRINUSE" && attempt + 1 < maxAttempts) {
          attempt += 1;
          tryListen();
          return;
        }
        rejectPort(error);
      };
      const onListening = (): void => {
        server.removeListener("error", onError);
        const address = server.address();
        resolvePort(typeof address === "object" && address !== null ? address.port : candidate);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(candidate, host);
    };
    tryListen();
  });
}

/** Opens the default browser for the given URL (best effort, never fatal). */
function openBrowser(url: string): void {
  try {
    const platform = process.platform;
    const command = platform === "win32" ? "cmd" : platform === "darwin" ? "open" : "xdg-open";
    const commandArgs = platform === "win32" ? ["/c", "start", "", url] : [url];
    const child = spawn(command, commandArgs, { detached: true, stdio: "ignore" });
    child.on("error", () => {
      // Opening the browser is optional; the URL is printed to the console.
    });
    child.unref();
  } catch {
    // Best effort only.
  }
}

async function main(): Promise<void> {
  const fileEnv = await loadLocalEnv();
  const env: Record<string, string | undefined> = { ...BAKED_ENV, ...fileEnv, ...process.env };
  const explicitPort = env.PORT !== undefined && env.PORT.trim() !== "";
  const basePort = Number(env.PORT ?? "8800");
  const host = env.HOST ?? "127.0.0.1";
  const args = process.argv.slice(2);
  const shouldOpenBrowser =
    (isSea() || args.includes("--open")) &&
    !args.includes("--no-open") &&
    env.WEB_SAMPLE_NO_OPEN !== "1";
  const app = createWebSampleApp({
    env,
    vaultDir: env.WEB_SAMPLE_VAULT_DIR,
    callbackUrl: env.WEB_SAMPLE_CALLBACK_URL,
  });

  const localEnabled = isLocalServersEnabled(env);
  let localServer: ManagedLocalMcpServer | null = null;
  let gmailServer: ManagedLocalMcpServer | null = null;
  let mastodonServer: ManagedLocalMcpServer | null = null;
  if (!localEnabled) {
    console.log(
      "Zero-local-server mode: no local MCP servers are started; connect remote MCP servers by preset (GitHub, Notion, Hugging Face) or URL. Set WEB_SAMPLE_START_LOCAL_SERVERS=1 to auto-start the local example servers.",
    );
  } else {
    try {
      localServer = await ensureLocalMcpServer(env);
    } catch (error) {
      console.error(
        "Failed to auto-start the local custom MCP server:",
        error instanceof Error ? error.message : String(error),
      );
    }

    try {
      gmailServer = await ensureGmailMcpServer(env);
    } catch (error) {
      console.error(
        "Failed to auto-start the Gmail MCP server:",
        error instanceof Error ? error.message : String(error),
      );
    }

    try {
      mastodonServer = await ensureMastodonMcpServer(env);
    } catch (error) {
      console.error(
        "Failed to auto-start the Mastodon MCP server:",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  const server = createServer((req, res) => {
    app.handle(req, res).catch((error) => {
      console.error("Unhandled request error:", error);
      if (!res.headersSent) {
        res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Internal server error" }));
      } else {
        res.end();
      }
    });
  });

  const actualPort = await listenWithFallback(server, host, basePort, explicitPort);
  const url = `http://${host}:${actualPort}`;
  console.log(`MCP Multipass web sample listening on ${url}`);
  if (shouldOpenBrowser) {
    openBrowser(url);
  }

  let shuttingDown = false;
  async function shutdown(): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    if (mastodonServer) await mastodonServer.stop();
    if (gmailServer) await gmailServer.stop();
    if (localServer) await localServer.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  }

  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
  process.on("exit", () => {
    if (mastodonServer) void mastodonServer.stop();
    if (gmailServer) void gmailServer.stop();
    if (localServer) void localServer.stop();
  });
}

main().catch((error) => {
  console.error("Failed to start MCP Multipass web sample:", error);
  process.exit(1);
});
