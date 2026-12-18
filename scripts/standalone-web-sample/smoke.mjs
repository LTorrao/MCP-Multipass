// Copyright contributors to the MCP Multipass project (Apache 2.0).

// Smoke check for the standalone web sample exe: starts WebSample.exe with
// --no-open on an isolated port and temp vault, verifies the blog renders posts
// from the auto-spawned bundled local MCP server, the post page, static assets,
// the integrations page, and that the bundled MCP server stops with the exe.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { connect } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..", "..");
const exePath = resolve(
  process.argv[2] ?? process.env.WEB_SAMPLE_EXE ?? resolve(repoRoot, "dist", "web-sample", "WebSample.exe"),
);
const port = Number(process.env.SMOKE_PORT ?? "8792");
const mcpPort = Number(process.env.SMOKE_MCP_PORT ?? "8793");
const baseUrl = `http://127.0.0.1:${port}`;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function isListening(host, targetPort, timeoutMs = 500) {
  return new Promise((resolveWait) => {
    const socket = connect({ host, port: targetPort });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolveWait(value);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

async function waitForReady(child, getOutput, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`WebSample.exe exited early (${child.exitCode ?? child.signalCode}): ${getOutput()}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) {
        const body = await response.json();
        if (body && body.status === "ok") return;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
  }
  throw new Error(`WebSample.exe did not become healthy: ${String(lastError)}; output: ${getOutput()}`);
}

async function main() {
  assert(existsSync(exePath), `Standalone web sample exe not found: ${exePath}`);
  const vaultDir = await mkdtemp(join(tmpdir(), "mcp-web-sample-smoke-"));
  let output = "";
  const child = spawn(exePath, ["--no-open"], {
    env: {
      ...process.env,
      PORT: String(port),
      LOCAL_MCP_PORT: String(mcpPort),
      LOCAL_MCP_URL: "",
      WEB_SAMPLE_VAULT_DIR: vaultDir,
      WEB_SAMPLE_NO_OPEN: "1",
      WEB_SAMPLE_DISABLE_DOTENV: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    output += String(chunk);
  });

  try {
    await waitForReady(child, () => output);

    const home = await fetch(`${baseUrl}/`);
    assert(home.status === 200, `GET / returned ${home.status}`);
    const homeHtml = await home.text();
    assert(
      homeHtml.includes("Connect anything, authorize anywhere"),
      `Home page is missing the local posts from the bundled MCP server; page: ${homeHtml.replace(/\s+/g, " ").slice(0, 600)}; output: ${output}`,
    );

    const post = await fetch(`${baseUrl}/posts/connect-anything`);
    assert(post.status === 200, `GET /posts/connect-anything returned ${post.status}`);
    const postHtml = await post.text();
    assert(postHtml.length > 500, "Post page body looks empty");

    const integrations = await fetch(`${baseUrl}/integrations`);
    assert(integrations.status === 200, `GET /integrations returned ${integrations.status}`);

    const styles = await fetch(`${baseUrl}/styles.css`);
    assert(styles.status === 200, `GET /styles.css returned ${styles.status}`);
    assert((await styles.text()).includes("{" ), "Embedded styles.css looks empty");

    const appJs = await fetch(`${baseUrl}/app.js`);
    assert(appJs.status === 200, `GET /app.js returned ${appJs.status}`);
    assert((await appJs.text()).length > 1000, "Embedded app.js looks empty");

    assert(await isListening("127.0.0.1", mcpPort), "Bundled local MCP server was not auto-started");

    console.log(`SMOKE PASS: home, post, integrations, embedded assets, bundled MCP server on ${mcpPort}`);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolveWait) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        resolveWait();
      }, 4000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolveWait();
      });
    });
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && (await isListening("127.0.0.1", mcpPort))) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }
    assert(!(await isListening("127.0.0.1", mcpPort)), "Bundled local MCP server is still listening after the exe exited");
    await rm(vaultDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
