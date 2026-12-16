import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { createServer as createNetServer } from "node:net";
import { fileURLToPath } from "node:url";

const repoRootUrl = new URL("../../../", import.meta.url);

export const repoRoot = fileURLToPath(repoRootUrl);
export const customServerPath = fileURLToPath(
  new URL("examples/custom-mcp-server/src/server.ts", repoRootUrl),
);
export const oauthFixturePath = fileURLToPath(
  new URL("tests/fixtures/oauth-test-server/src/server.ts", repoRootUrl),
);
export const webSampleServerPath = fileURLToPath(
  new URL("examples/web-sample/src/server.ts", repoRootUrl),
);

export async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (typeof address === "object" && address !== null) {
        const port = address.port;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error("Could not resolve free port")));
      }
    });
  });
}

export async function waitForHealth(baseUrl: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server at ${baseUrl} did not become healthy: ${String(lastError)}`);
}

export interface SpawnedServer {
  baseUrl: string;
  stop: () => Promise<void>;
  stderr: () => string;
}

async function stopChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve();
    }, 2000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

export async function startSpawnedServer(
  scriptPath: string,
  env: Record<string, string> = {},
): Promise<SpawnedServer> {
  const port = await freePort();
  const child = spawn(process.execPath, [scriptPath], {
    env: { ...process.env, PORT: String(port), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderrText = "";
  child.stderr.on("data", (chunk) => {
    stderrText += String(chunk);
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    await waitForHealth(baseUrl);
  } catch (error) {
    await stopChild(child);
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${stderrText}`);
  }
  return {
    baseUrl,
    stderr: () => stderrText,
    stop: async () => {
      await stopChild(child);
    },
  };
}
