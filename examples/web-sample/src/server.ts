import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createWebSampleApp } from "./app.ts";

const ENV_FILE_PATH = fileURLToPath(new URL("../.env.local", import.meta.url));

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
  if (process.env.WEB_SAMPLE_DISABLE_DOTENV === "1") return {};
  try {
    const text = await readFile(ENV_FILE_PATH, "utf8");
    return parseEnvFile(text);
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return {};
    throw error;
  }
}

async function main(): Promise<void> {
  const fileEnv = await loadLocalEnv();
  const env: Record<string, string | undefined> = { ...fileEnv, ...process.env };
  const port = Number(env.PORT ?? "8800");
  const host = env.HOST ?? "127.0.0.1";
  const app = createWebSampleApp({
    env,
    vaultDir: env.WEB_SAMPLE_VAULT_DIR,
    callbackUrl: env.WEB_SAMPLE_CALLBACK_URL,
  });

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

  server.listen(port, host, () => {
    const address = server.address();
    const actualPort = typeof address === "object" && address !== null ? address.port : port;
    console.log(`MCP Multipass web sample listening on http://${host}:${actualPort}`);
  });

  function shutdown(): void {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  }

  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((error) => {
  console.error("Failed to start MCP Multipass web sample:", error);
  process.exit(1);
});
