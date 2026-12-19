// Copyright contributors to the MCP Multipass project (Apache 2.0).

// Smoke check for the standalone web sample exe:
// 1. Default run: starts WebSample.exe with --no-open on an isolated port and
//    temp vault, verifies zero local servers start, the home page offers the
//    remote presets and the top-30 Hugging Face papers section (loaded over
//    MCP, or a graceful notice if offline), plus embedded assets.
// 2. Opt-in run: WEB_SAMPLE_START_LOCAL_SERVERS=1 auto-spawns the bundled local
//    MCP server, renders the offline posts and post page, and stops the bundled
//    server when the exe exits.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { connect } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..", "..");
const exeName = process.platform === "win32" ? "WebSample.exe" : "WebSample";
const exePath = resolve(
  process.argv[2] ?? process.env.WEB_SAMPLE_EXE ?? resolve(repoRoot, "dist", "web-sample", exeName),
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

async function stopChild(child) {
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
}

async function launch(extraEnv) {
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
      ...extraEnv,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    output += String(chunk);
  });
  await waitForReady(child, () => output);
  return {
    child,
    output: () => output,
    cleanup: async () => {
      await stopChild(child);
      await rm(vaultDir, { recursive: true, force: true });
    },
  };
}

async function main() {
  assert(existsSync(exePath), `Standalone web sample exe not found: ${exePath}`);

  // 1. Default run: zero local servers, remote presets, Hugging Face papers section.
  const defaultRun = await launch({});
  try {
    assert(!(await isListening("127.0.0.1", mcpPort)), "Bundled local MCP server should not start by default");
    assert(!/Auto-started/.test(defaultRun.output()), `Unexpected auto-start output: ${defaultRun.output()}`);

    const home = await fetch(`${baseUrl}/`);
    assert(home.status === 200, `GET / returned ${home.status}`);
    const homeHtml = await home.text();
    assert(
      homeHtml.includes("Top 3 papers on Hugging Face"),
      `Home page is missing the Hugging Face papers section; page: ${homeHtml.replace(/\s+/g, " ").slice(0, 600)}; output: ${defaultRun.output()}`,
    );
    const paperCount = (homeHtml.match(/class="paper-item"/g) ?? []).length;
    const unavailable = /Top papers are unavailable/.test(homeHtml);
    const emptyPapers = /No papers returned right now/.test(homeHtml);
    assert(
      paperCount > 0 || unavailable || emptyPapers,
      "Home page should render papers, an empty notice, or an unavailable notice",
    );

    const profiles = await (await fetch(`${baseUrl}/api/profiles`)).json();
    const ids = (profiles.profiles ?? []).map((profile) => profile.id).join(",");
    assert(ids === "github,notion,huggingface,bluesky,stackoverflow", `Unexpected default profiles: ${ids}`);

    const integrations = await fetch(`${baseUrl}/integrations`);
    assert(integrations.status === 200, `GET /integrations returned ${integrations.status}`);

    const styles = await fetch(`${baseUrl}/styles.css`);
    assert(styles.status === 200, `GET /styles.css returned ${styles.status}`);
    assert((await styles.text()).includes("{"), "Embedded styles.css looks empty");

    const appJs = await fetch(`${baseUrl}/app.js`);
    assert(appJs.status === 200, `GET /app.js returned ${appJs.status}`);
    assert((await appJs.text()).length > 1000, "Embedded app.js looks empty");

    const icon = await fetch(`${baseUrl}/icon.png`);
    assert(icon.status === 200, `GET /icon.png returned ${icon.status}`);
    const iconHead = Buffer.from(await icon.arrayBuffer()).subarray(0, 4);
    assert(iconHead.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), "icon.png is not a PNG");

    console.log(
      `SMOKE default run PASS: zero local servers, profiles ${ids}, Hugging Face papers rendered: ${paperCount}`,
    );
  } finally {
    await defaultRun.cleanup();
  }

  // 2. Opt-in run: bundled local MCP server auto-starts and serves the offline blog.
  const localRun = await launch({ WEB_SAMPLE_START_LOCAL_SERVERS: "1" });
  try {
    const home = await fetch(`${baseUrl}/`);
    assert(home.status === 200, `GET / returned ${home.status}`);
    const homeHtml = await home.text();
    assert(
      homeHtml.includes("Connect anything, authorize anywhere"),
      `Home page is missing the local posts from the bundled MCP server; page: ${homeHtml.replace(/\s+/g, " ").slice(0, 600)}; output: ${localRun.output()}`,
    );

    const post = await fetch(`${baseUrl}/posts/connect-anything`);
    assert(post.status === 200, `GET /posts/connect-anything returned ${post.status}`);
    const postHtml = await post.text();
    assert(postHtml.length > 500, "Post page body looks empty");

    assert(await isListening("127.0.0.1", mcpPort), "Bundled local MCP server was not auto-started on opt-in");
  } finally {
    await localRun.cleanup();
  }
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && (await isListening("127.0.0.1", mcpPort))) {
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  assert(!(await isListening("127.0.0.1", mcpPort)), "Bundled local MCP server is still listening after the exe exited");

  console.log(`SMOKE PASS: default zero-local run, opt-in bundled MCP server on ${mcpPort}, embedded assets`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
