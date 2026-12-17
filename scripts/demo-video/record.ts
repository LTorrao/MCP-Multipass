// Builds an automated narrated demo video of the MCP Multipass web sample.
// Deterministic and offline: uses the local custom MCP server and the local OAuth test fixture,
// then real terminal output of the TypeScript and C# test suites.
//
// Usage (from repository root):
//   node scripts/demo-video/record.ts
// Output: scripts/demo-video/out/demo.mp4 (+ demo.srt, narration.md)

import { spawnSync, spawn } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ffmpegPath from "ffmpeg-static";
import ffprobeStatic from "ffprobe-static";
import {
  startAuthGatedMcpServer,
  startSpawnedServer,
  customServerPath,
  oauthFixturePath,
  webSampleServerPath,
} from "../../examples/web-sample/scripts/fixtures.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../..");
process.chdir(repoRoot);

const outDir = join(here, "out");
const segmentsDir = join(outDir, "segments");
const ffmpeg = ffmpegPath as string;
const ffprobe = (ffprobeStatic as { path: string }).path;

const WIDTH = 1280;
const HEIGHT = 720;
const FPS = 25;

interface ShotEnv {
  webBase: string;
  customUrl: string;
  authUrl: string;
}

interface Shot {
  id: string;
  title: string;
  narration: string;
  prepare?: () => Promise<void>;
  record: (page: any, env: ShotEnv) => Promise<void>;
}

function findChrome(): string {
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const root = join(localAppData, "ms-playwright");
    if (existsSync(root)) {
      const dirs = readdirSync(root)
        .filter((name) => name.startsWith("chromium-"))
        .sort()
        .reverse();
      for (const dir of dirs) {
        const candidate = join(root, dir, "chrome-win64", "chrome.exe");
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  for (const candidate of [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error("No Chromium/Chrome executable found");
}

function run(command: string, args: string[], options: { timeoutMs?: number } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd: repoRoot });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`Command timed out: ${command} ${args.join(" ")}`));
    }, options.timeoutMs ?? 180_000);
    child.stdout.on("data", (chunk) => (stdout += String(chunk)));
    child.stderr.on("data", (chunk) => (stderr += String(chunk)));
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolvePromise({ code: code ?? -1, stdout, stderr });
    });
  });
}

async function probeDuration(file: string): Promise<number> {
  const result = await run(ffprobe, [
    "-v", "error",
    "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1",
    file,
  ]);
  const value = Number.parseFloat(result.stdout.trim());
  if (!Number.isFinite(value)) throw new Error(`Could not read duration of ${file}: ${result.stderr}`);
  return value;
}

function stripAnsi(text: string): string {
  return text.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

async function synthesize(text: string, wavPath: string, workDir: string): Promise<void> {
  const textPath = `${wavPath}.txt`;
  await writeFile(textPath, text, "utf8");
  const result = spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy", "Bypass",
      "-File", join(here, "tts.ps1"),
      "-TextPath", textPath,
      "-WavPath", wavPath,
    ],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`TTS failed for ${wavPath}: ${result.stderr || result.stdout}`);
  }
}

function terminalHtml(command: string, output: string): string {
  const lines = output.split("\n").filter((line) => line.length > 0);
  const body = lines
    .map((line) => {
      const escaped = line.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      let color = "#d6deeb";
      if (/\bFAIL\b|\bfail [1-9]/.test(line)) color = "#ff7b72";
      else if (/\bPASS\b|passed|pass \d+|fail 0|ok\b/i.test(line)) color = "#7ee787";
      else if (/^\s*#|^>/.test(line)) color = "#79c0ff";
      return `<div class="line" style="color:${color}">${escaped || "&nbsp;"}</div>`;
    })
    .join("\n");
  const prompt = `$ ${command}`.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html, body { margin: 0; height: 100%; background: #0b1020; }
  body { font-family: "Cascadia Mono", "Consolas", monospace; font-size: 15px; line-height: 1.42; }
  .term { padding: 26px 34px; }
  .prompt { color: #ffffff; font-weight: 600; margin-bottom: 12px; }
  .line { white-space: pre-wrap; opacity: 0; transition: opacity 0.08s linear; }
</style></head>
<body><div class="term"><div class="prompt">${prompt}</div>${body}</div>
<script>
  window.__revealAll = async function (totalMs) {
    const lines = Array.from(document.querySelectorAll(".line"));
    const perLine = Math.max(25, Math.min(140, totalMs / Math.max(1, lines.length)));
    for (const line of lines) {
      line.style.opacity = "1";
      line.scrollIntoView({ block: "end" });
      await new Promise((resolve) => setTimeout(resolve, perLine));
    }
  };
</script></body></html>`;
}

function terminalShot(id: string, title: string, narration: string, command: string, args: string[], maxWaitMs: number): Shot {
  let preparedHtml = "";
  return {
    id,
    title,
    narration,
    prepare: async () => {
      const result = await run(command, args, { timeoutMs: maxWaitMs });
      const raw = `${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}`;
      const output = stripAnsi(raw).trim();
      if (result.code !== 0) {
        throw new Error(`Terminal shot ${id} command failed (exit ${result.code}):\n${output.slice(-2000)}`);
      }
      preparedHtml = terminalHtml(`${command} ${args.join(" ")}`, output);
    },
    record: async (page) => {
      await page.setContent(preparedHtml, { waitUntil: "load" });
      await page.waitForTimeout(300);
      const lineCount = (preparedHtml.match(/class="line"/g) ?? []).length;
      const revealMs = Math.min(6500, Math.max(2400, lineCount * 140));
      await page.evaluate((ms: number) => (window as any).__revealAll(ms), revealMs);
      await page.waitForTimeout(1400);
    },
  };
}

const shots: Shot[] = [
  {
    id: "01-intro",
    title: "Intro and page overview",
    narration:
      "This is the MCP Multipass web sample. One page, no AI model or AI service involved. The goal: connect several MCP servers, each with its own authentication, and call their tools from one place.",
    record: async (page, env) => {
      await page.goto(env.webBase, { waitUntil: "networkidle" });
      await page.waitForTimeout(3000);
      await page.evaluate(() => window.scrollTo({ top: 420, behavior: "smooth" }));
      await page.waitForTimeout(3200);
      await page.evaluate(() => window.scrollTo({ top: 900, behavior: "smooth" }));
      await page.waitForTimeout(3200);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "smooth" }));
      await page.waitForTimeout(2600);
    },
  },
  {
    id: "02-connect-local",
    title: "Connect a local no-auth MCP server by URL",
    narration:
      "First, a plain local MCP server with no authentication at all. The page connects to it by URL, through the same SDK as every other server. No provider-specific code, just a URL.",
    record: async (page, env) => {
      await page.goto(env.webBase, { waitUntil: "networkidle" });
      await page.waitForTimeout(1200);
      const input = page.locator("#server-url");
      await input.click();
      await page.waitForTimeout(350);
      await input.fill(env.customUrl);
      await page.waitForTimeout(900);
      await page.locator("#connect-form button[type=submit]").click();
      await page.waitForFunction(() => {
        const el = document.querySelector("#connect-message");
        return el && el.textContent && el.textContent.startsWith("Connected");
      });
      await page.waitForTimeout(1500);
      await page.locator("#connections-section").scrollIntoViewIfNeeded();
      await page.waitForTimeout(2600);
      await page.locator("#tools-section").scrollIntoViewIfNeeded();
      await page.waitForTimeout(3200);
    },
  },
  {
    id: "03-call-echo",
    title: "Discover tools and call echo",
    narration:
      "The client speaks MCP Streamable HTTP. It lists the tools, and then calls echo with a message. The server sends back exactly what was sent, with no AI model in the loop.",
    record: async (page, env) => {
      await page.goto(env.webBase, { waitUntil: "networkidle" });
      await page.waitForTimeout(900);
      await page.locator("#tools-section").scrollIntoViewIfNeeded();
      await page.waitForTimeout(700);
      await page.locator("#list-tools").click();
      await page.waitForTimeout(1800);
      await page.locator("#tool-name").click();
      await page.locator("#tool-name").fill("echo");
      await page.waitForTimeout(300);
      await page.locator("#tool-arguments").click();
      await page.locator("#tool-arguments").fill('{"message": "hello live demo"}');
      await page.waitForTimeout(900);
      await page.locator("#call-form button[type=submit]").click();
      await page.waitForFunction(() => {
        const el = document.querySelector("#call-result");
        return el && el.textContent && el.textContent.includes("hello live demo");
      });
      await page.waitForTimeout(1200);
      await page.locator("#call-result").scrollIntoViewIfNeeded();
      await page.waitForTimeout(3200);
    },
  },
  {
    id: "04-connect-oauth",
    title: "Connect an OAuth-gated MCP server (PKCE + loopback + vault)",
    narration:
      "Next, an OAuth-gated MCP server. The SDK discovers the OAuth metadata, runs PKCE with S256, and waits for the loopback callback on 127.0.0.1:8765. The token exchange happens server-side, and the access and refresh tokens go straight into the encrypted vault.",
    record: async (page, env) => {
      await page.goto(env.webBase, { waitUntil: "networkidle" });
      await page.waitForTimeout(800);
      await page.evaluate(() => {
        (window as any).open = () => null;
      });
      await page.locator("#server-url").click();
      await page.locator("#server-url").fill(env.authUrl);
      await page.waitForTimeout(300);
      await page.locator("#server-scopes").click();
      await page.locator("#server-scopes").fill("mcp:tools");
      await page.waitForTimeout(300);
      await page.locator("#server-client-id").click();
      await page.locator("#server-client-id").fill("mcp-multipass-test-client");
      await page.waitForTimeout(600);
      await page.locator("#connect-form button[type=submit]").click();
      await page.waitForFunction(() => {
        const panel = document.querySelector("#auth-panel");
        return panel && !panel.classList.contains("hidden");
      });
      const authorizationUrl = await page.evaluate(() => {
        const link = document.querySelector("#auth-link") as HTMLAnchorElement;
        const pre = document.createElement("pre");
        pre.className = "result";
        pre.id = "demo-auth-url";
        pre.textContent = link.href;
        const anchorParagraph = link.closest("p");
        anchorParagraph?.after(pre);
        return link.href;
      });
      await page.waitForTimeout(5200);
      // Complete the authorization through the local OAuth fixture: authorize -> 302 -> loopback callback.
      const authorize = await fetch(authorizationUrl, { redirect: "manual" });
      const location = authorize.headers.get("location");
      if (authorize.status !== 302 || !location) {
        throw new Error(`OAuth authorize expected 302 with location, got ${authorize.status}`);
      }
      const callback = await fetch(location);
      if (callback.status !== 200) {
        throw new Error(`OAuth callback expected 200, got ${callback.status}`);
      }
      await page.waitForFunction(
        () => {
          const el = document.querySelector("#connect-message");
          return el && el.textContent && el.textContent.startsWith("Connected");
        },
        undefined,
        { timeout: 15000 },
      );
      await page.waitForTimeout(1400);
      await page.locator("#connections-section").scrollIntoViewIfNeeded();
      await page.waitForTimeout(4200);
      await page.locator("#tools-section").scrollIntoViewIfNeeded();
      await page.waitForTimeout(2400);
    },
  },
  {
    id: "05-refresh-token",
    title: "Encrypted vault status and refresh token rotation",
    narration:
      "The browser only sees whether tokens are stored and refreshable, never the token values. Refresh rotates both the access token and the refresh token, server-side.",
    record: async (page, env) => {
      await page.goto(env.webBase, { waitUntil: "networkidle" });
      await page.waitForTimeout(1000);
      await page.locator("#connections-section").scrollIntoViewIfNeeded();
      await page.waitForTimeout(1200);
      const oauthCard = page.locator("#connections article.card", { hasText: env.authUrl });
      await oauthCard.locator("button", { hasText: "Refresh token" }).click();
      await page.waitForFunction(() => {
        const el = document.querySelector("#connect-message");
        return el && el.textContent && el.textContent.startsWith("Refreshed tokens");
      });
      await page.waitForTimeout(4200);
    },
  },
  {
    id: "06-oauth-tool-call",
    title: "Call a tool over the authorized connection",
    narration:
      "Now the same tool call over the authorized connection: the stored access token is attached server-side, the MCP server accepts it, and echo returns the message.",
    record: async (page, env) => {
      await page.goto(env.webBase, { waitUntil: "networkidle" });
      await page.waitForTimeout(800);
      await page.locator("#tools-section").scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      await page.locator("#tool-connection").selectOption(env.authUrl);
      await page.waitForTimeout(300);
      await page.locator("#list-tools").click();
      await page.waitForTimeout(1600);
      await page.locator("#tool-name").click();
      await page.locator("#tool-name").fill("echo");
      await page.waitForTimeout(250);
      await page.locator("#tool-arguments").click();
      await page.locator("#tool-arguments").fill('{"message": "authorized demo"}');
      await page.waitForTimeout(700);
      await page.locator("#call-form button[type=submit]").click();
      await page.waitForFunction(() => {
        const el = document.querySelector("#call-result");
        return el && el.textContent && el.textContent.includes("authorized demo");
      });
      await page.waitForTimeout(800);
      await page.locator("#call-result").scrollIntoViewIfNeeded();
      await page.waitForTimeout(3200);
    },
  },
  terminalShot(
    "07-ts-tests",
    "Repository test suite (TypeScript)",
    "The whole thing is covered by the repository test suite: unit, integration, conformance, security, and interop. Fifty tests pass locally, with no network access and no real credentials.",
    process.execPath,
    ["tests/scripts/run-all.ts"],
    180_000,
  ),
  terminalShot(
    "08-dotnet-tests",
    "Native C# SDK core subset tests",
    "The same flow exists as a native C# SDK core subset, with its own console test runner. Eight tests pass. An Unreal Engine plugin sample completes the set of three sample applications.",
    "dotnet",
    ["run", "--project", "packages/sdk-dotnet/tests/McpMultipass.Sdk.Tests/McpMultipass.Sdk.Tests.csproj"],
    300_000,
  ),
  {
    id: "09-outro",
    title: "Closing: one interface, no AI",
    narration:
      "One page, several servers, several authentication situations, one interface, and no AI model involved anywhere. The README has every command to reproduce this locally.",
    record: async (page, env) => {
      await page.goto(env.webBase, { waitUntil: "networkidle" });
      await page.waitForTimeout(1000);
      await page.locator("#criteria-section").scrollIntoViewIfNeeded();
      await page.waitForTimeout(3200);
      await page.evaluate(() => window.scrollBy({ top: 220, behavior: "smooth" }));
      await page.waitForTimeout(4200);
    },
  },
];

const cursorInitScript = () => {
  const install = () => {
    if (document.getElementById("__demo_cursor")) return;
    const dot = document.createElement("div");
    dot.id = "__demo_cursor";
    dot.style.cssText =
      "position:fixed;z-index:2147483647;width:14px;height:14px;border-radius:50%;background:rgba(255,70,70,.85);border:2px solid #fff;box-shadow:0 0 6px rgba(0,0,0,.5);pointer-events:none;transform:translate(-50%,-50%);left:-100px;top:-100px;";
    document.documentElement.appendChild(dot);
    window.addEventListener(
      "mousemove",
      (event) => {
        dot.style.left = `${(event as MouseEvent).clientX}px`;
        dot.style.top = `${(event as MouseEvent).clientY}px`;
      },
      true,
    );
    window.addEventListener(
      "mousedown",
      () => {
        dot.style.transform = "translate(-50%,-50%) scale(1.8)";
      },
      true,
    );
    window.addEventListener(
      "mouseup",
      () => {
        dot.style.transform = "translate(-50%,-50%) scale(1)";
      },
      true,
    );
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", install);
  } else {
    install();
  }
};

function formatSrtTime(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const rest = ms % 1000;
  const pad = (value: number, width: number) => String(value).padStart(width, "0");
  return `${pad(h, 2)}:${pad(m, 2)}:${pad(s, 2)},${pad(rest, 3)}`;
}

function wrapText(text: string, width = 58): string {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if ((current + " " + word).trim().length > width && current.length > 0) {
      lines.push(current);
      current = word;
    } else {
      current = (current + " " + word).trim();
    }
  }
  if (current.length > 0) lines.push(current);
  return lines.join("\n");
}

async function main(): Promise<void> {
  if (!existsSync(ffmpeg)) throw new Error(`ffmpeg not found at ${ffmpeg}`);
  if (!existsSync(ffprobe)) throw new Error(`ffprobe not found at ${ffprobe}`);

  await rm(outDir, { recursive: true, force: true });
  await mkdir(segmentsDir, { recursive: true });
  const workDir = await mkdtemp(join(tmpdir(), "mcp-multipass-demo-video-"));
  const videoDir = join(workDir, "video");
  const audioDir = join(workDir, "audio");
  await mkdir(videoDir, { recursive: true });
  await mkdir(audioDir, { recursive: true });

  const vaultDir = join(workDir, "vault");
  const custom = await startSpawnedServer(customServerPath);
  const fixture = await startSpawnedServer(oauthFixturePath);
  const authServer = await startAuthGatedMcpServer(fixture.baseUrl);
  const web = await startSpawnedServer(webSampleServerPath, {
    WEB_SAMPLE_DISABLE_DOTENV: "1",
    WEB_SAMPLE_VAULT_DIR: vaultDir,
  });
  const shotEnv: ShotEnv = {
    webBase: web.baseUrl,
    customUrl: `${custom.baseUrl}/mcp`,
    authUrl: `${authServer.baseUrl}/mcp`,
  };

  process.env.PLAYWRIGHT_BROWSERS_PATH = join(here, ".browsers");
  const { chromium } = await import("playwright-core");

  const browser = await chromium.launch({
    headless: true,
    args: ["--hide-scrollbars", "--force-color-profile=srgb"],
  });

  const segments: { id: string; file: string; duration: number; narration: string; title: string }[] = [];

  try {
    for (const shot of shots) {
      console.log(`[shot] ${shot.id}: ${shot.title}`);
      const wavPath = join(audioDir, `${shot.id}.wav`);
      await synthesize(shot.narration, wavPath, workDir);
      if (shot.prepare) await shot.prepare();
      const narrationDuration = await probeDuration(wavPath);

      const context = await browser.newContext({
        viewport: { width: WIDTH, height: HEIGHT },
        deviceScaleFactor: 1,
        recordVideo: { dir: videoDir, size: { width: WIDTH, height: HEIGHT } },
      });
      await context.addInitScript(cursorInitScript);
      const page = await context.newPage();
      page.on("pageerror", (error: Error) => console.error(`[pageerror ${shot.id}] ${error.message}`));
      await shot.record(page, shotEnv);
      const video = page.video();
      await context.close();
      const webmPath = join(workDir, `${shot.id}.webm`);
      if (!video) throw new Error(`No video recorded for ${shot.id}`);
      await video.saveAs(webmPath);
      const videoDuration = await probeDuration(webmPath);

      const duration = Math.max(videoDuration, narrationDuration + 0.5);
      const segmentPath = join(segmentsDir, `${shot.id}.mp4`);
      const filter = [
        `[0:v]fps=${FPS},scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:color=0x0b1020,format=yuv420p,tpad=stop_mode=clone:stop_duration=60,trim=duration=${duration.toFixed(3)},setpts=PTS-STARTPTS[v]`,
        `[1:a]aresample=48000,aformat=channel_layouts=stereo,apad=whole_dur=${duration.toFixed(3)},atrim=duration=${duration.toFixed(3)},asetpts=PTS-STARTPTS[a]`,
      ].join(";");
      const encode = await run(ffmpeg, [
        "-y",
        "-hide_banner",
        "-loglevel", "error",
        "-i", webmPath,
        "-i", wavPath,
        "-filter_complex", filter,
        "-map", "[v]",
        "-map", "[a]",
        "-c:v", "libx264",
        "-preset", "medium",
        "-crf", "20",
        "-c:a", "aac",
        "-b:a", "160k",
        "-ar", "48000",
        "-movflags", "+faststart",
        segmentPath,
      ]);
      if (encode.code !== 0) {
        throw new Error(`ffmpeg encode failed for ${shot.id}: ${encode.stderr}`);
      }
      const actualDuration = await probeDuration(segmentPath);
      console.log(
        `        video=${videoDuration.toFixed(1)}s narration=${narrationDuration.toFixed(1)}s segment=${actualDuration.toFixed(1)}s`,
      );
      segments.push({
        id: shot.id,
        file: segmentPath,
        duration: actualDuration,
        narration: shot.narration,
        title: shot.title,
      });
    }
  } finally {
    await browser.close();
    await web.stop();
    await authServer.stop();
    await fixture.stop();
    await custom.stop();
  }

  // Concatenate segments.
  const listPath = join(workDir, "concat.txt");
  const listText = segments
    .map((segment) => `file '${segment.file.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`)
    .join("\n");
  await writeFile(listPath, listText, "utf8");
  const finalPath = join(outDir, "demo.mp4");
  const concat = await run(ffmpeg, [
    "-y",
    "-hide_banner",
    "-loglevel", "error",
    "-f", "concat",
    "-safe", "0",
    "-i", listPath,
    "-c", "copy",
    "-movflags", "+faststart",
    finalPath,
  ]);
  if (concat.code !== 0) throw new Error(`ffmpeg concat failed: ${concat.stderr}`);

  // Subtitles and a training script with timestamps.
  let cursor = 0;
  const srtParts: string[] = [];
  const mdLines: string[] = ["# Demo video narration (automated recording)", ""];
  segments.forEach((segment, index) => {
    const start = cursor;
    const end = cursor + segment.duration;
    cursor = end;
    srtParts.push(
      `${index + 1}\n${formatSrtTime(start)} --> ${formatSrtTime(end)}\n${wrapText(segment.narration)}\n`,
    );
    mdLines.push(
      `## ${String(index + 1).padStart(2, "0")}. ${segment.title}`,
      `- Time: ${formatSrtTime(start)} → ${formatSrtTime(end)}`,
      `- Narration: ${segment.narration}`,
      "",
    );
  });
  await writeFile(join(outDir, "demo.srt"), srtParts.join("\n"), "utf8");
  await writeFile(join(outDir, "narration.md"), mdLines.join("\n"), "utf8");

  // Remove intermediate segment files, keep the final artifacts.
  await rm(segmentsDir, { recursive: true, force: true });
  await rm(workDir, { recursive: true, force: true });

  const total = await probeDuration(finalPath);
  console.log(`\nDone: ${finalPath} (${total.toFixed(1)}s)`);
  console.log(`Subtitles: ${join(outDir, "demo.srt")}`);
  console.log(`Narration script: ${join(outDir, "narration.md")}`);
}

main().catch((error) => {
  console.error("Demo video recording failed:", error instanceof Error ? error.stack : error);
  process.exit(1);
});
