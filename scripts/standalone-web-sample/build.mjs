// Copyright contributors to the MCP Multipass project (Apache 2.0).

// Builds a self-contained Windows package of the TypeScript web sample:
// - WebSample.exe: Node single executable application bundling the web sample
//   server with the public/ static assets embedded (base64 map).
// - McpServer/mcp-server.exe: the bundled local custom MCP server, built by
//   scripts/standalone-mcp-server/build.mjs.
// - MCP-Multipass-WebSample-Win64.zip containing both plus a short README.txt.
//
// The packaged exe needs no Node.js installation and no companion source files.
//
// Node SEA crashes at startup on macOS x64 (dyld: unsupported thread-local,
// larger than 4GB; nodejs/node#62893). On that platform the build emits a
// folder-mode package instead: the esbuild bundle (server.cjs) plus a bundled
// Node runtime (node-runtime) and WebSample / WebSample.command launchers —
// still zero-install for judges. Apple Silicon and Windows keep the SEA exe.

import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..", "..");
const serverEntry = resolve(repoRoot, "examples", "web-sample", "src", "server.ts");
const embeddedAssetsModule = resolve(repoRoot, "examples", "web-sample", "src", "embedded-assets.ts");
const publicRoot = resolve(repoRoot, "examples", "web-sample", "public");
const mcpServerBuildScript = resolve(repoRoot, "scripts", "standalone-mcp-server", "build.mjs");
const buildDir = resolve(scriptDir, "build");
const stageDir = resolve(repoRoot, "dist", "web-sample");
const isWindows = process.platform === "win32";
const isMac = process.platform === "darwin";
const exeName = isWindows ? "WebSample.exe" : "WebSample";
const serverName = isWindows ? "mcp-server.exe" : "mcp-server";
const zipPath = isWindows
  ? resolve(repoRoot, "dist", "MCP-Multipass-WebSample-Win64.zip")
  : resolve(repoRoot, "dist", `MCP-Multipass-WebSample-macOS-${process.arch}.zip`);

const SEA_FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";
// Debug/test knob: force the folder-mode fallback on any platform.
const forceFolderMode = process.env.WEB_SAMPLE_FORCE_NODE_FOLDER === "1";
const useSea = !forceFolderMode && !(isMac && process.arch === "x64");

export function parseEnvFile(text) {
  const result = {};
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

export function computeBakedEnv(env, dotenvText = "") {
  const fileEnv = parseEnvFile(dotenvText);
  const baked = {};
  for (const key of ["GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET"]) {
    const fromEnv = env[key];
    const value =
      typeof fromEnv === "string" && fromEnv.trim() !== "" ? fromEnv : fileEnv[key];
    if (typeof value === "string" && value.trim() !== "") {
      baked[key] = value;
    }
  }
  return baked;
}

export function bakedEnvPlugin(bakedEnv) {
  return {
    name: "bake-github-env",
    setup(build) {
      build.onLoad({ filter: /[\\/]baked-env\.ts$/ }, () => ({
        contents: `export const BAKED_ENV = ${JSON.stringify(bakedEnv)};\n`,
        loader: "ts",
      }));
    },
  };
}

function parseOutPath(argv) {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--out") {
      return resolve(argv[index + 1] ?? "");
    }
    if (arg.startsWith("--out=")) {
      return resolve(arg.slice("--out=".length));
    }
  }
  return resolve(scriptDir, "dist", exeName);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with code ${result.status}`);
  }
}

async function collectPublicAssets() {
  const entries = await readdir(publicRoot, { withFileTypes: true });
  const assets = {};
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const content = await readFile(join(publicRoot, entry.name));
    assets[entry.name] = content.toString("base64");
  }
  return assets;
}

function embedPublicAssetsPlugin(assets) {
  return {
    name: "embed-public-assets",
    setup(build) {
      build.onLoad({ filter: /[\\/]embedded-assets\.ts$/ }, async (args) => {
        if (resolve(args.path) !== embeddedAssetsModule) {
          return undefined;
        }
        const source = await readFile(args.path, "utf8");
        const declaration = "export const embeddedAssets: Record<string, string> | null = null;";
        if (!source.includes(declaration)) {
          throw new Error(`Expected embeddedAssets declaration not found in ${args.path}`);
        }
        const replaced = source.replace(
          declaration,
          `export const embeddedAssets: Record<string, string> | null = ${JSON.stringify(assets)};`,
        );
        return { contents: replaced, loader: "ts" };
      });
    },
  };
}

const MAC_LAUNCHER_TEXT = [
  "#!/bin/bash",
  'cd "$(dirname "$0")" || exit 1',
  "# Remove the download quarantine flag so macOS does not block this unsigned build on first launch.",
  "xattr -dr com.apple.quarantine . >/dev/null 2>&1 || true",
  "chmod +x ./WebSample >/dev/null 2>&1 || true",
  'exec ./WebSample "$@"',
  "",
].join("\n");

const README_TEXT = `MCP Multipass — TypeScript web sample (${isWindows ? "Win64" : "macOS"})
================================================

Double-click ${isWindows ? "WebSample.exe" : "WebSample.command"}. It starts the blog locally and opens your browser.
${isWindows ? "" : "- macOS first launch: the launcher clears the download quarantine itself; if Finder still warns, right-click WebSample.command and choose Open once."}

- No Node.js, npm, or environment variables are required.
- The site is served at http://127.0.0.1:8800 (if that port is busy, the next free port is used).
- No local server is started: the home page shows four MCP-loaded boxes in one row — top 3 Hugging Face papers over MCP (https://huggingface.co/mcp, anonymous), GitHub repositories, Bluesky trending topics and Stack Overflow activity — and the Integrations page connects GitHub, Notion, Hugging Face, Bluesky, Stack Overflow, or any compatible MCP server by URL.
- The home page's "Your GitHub repositories" box (sign in / sign out; lists your 10 most recently pushed repositories over MCP) uses GitHub OAuth credentials baked into this package at build time when configured; set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in the environment to override them.
- The Bluesky home box reads anonymously (no sign-in); the Stack Overflow home box signs in from the page itself. BLUESKY_MCP_URL and STACKOVERFLOW_MCP_URL override their hosted endpoints. Gmail, Mastodon and Notion add no box to the home page; they are connected from the Integrations page.
- Optional: set WEB_SAMPLE_START_LOCAL_SERVERS=1 in the environment to auto-start the bundled local MCP server (McpServer\\mcp-server.exe) for the offline blog feed, Gmail and Mastodon examples.
- Pass --no-open to skip opening the browser (the URL is printed in the console).
${useSea ? "" : "\n- macOS Intel package layout: WebSample and WebSample.command launchers, the server bundle (server.cjs), the bundled Node runtime (node-runtime) and the optional bundled local MCP server (McpServer/)."}

See examples/web-sample/README.md in the repository for source and rebuild instructions.
`;

async function main() {
  const outPath = parseOutPath(process.argv.slice(2));
  const bundlePath = join(buildDir, "server.cjs");
  const seaConfigPath = join(buildDir, "sea-config.json");
  const seaBlobPath = join(buildDir, "sea-prep.blob");
  const exePath = join(buildDir, exeName);
  const stageExeName = useSea ? exeName : "WebSample";
  const stageExePath = join(stageDir, stageExeName);
  const bundledMcpServerName = useSea ? serverName : "mcp-server";
  const bundledMcpServerPath = join(stageDir, "McpServer", bundledMcpServerName);

  await rm(buildDir, { recursive: true, force: true });
  await rm(stageDir, { recursive: true, force: true });
  await mkdir(buildDir, { recursive: true });
  await mkdir(dirname(bundledMcpServerPath), { recursive: true });
  await mkdir(dirname(outPath), { recursive: true });

  const assets = await collectPublicAssets();
  console.log(`Embedding ${Object.keys(assets).length} public asset(s).`);

  let dotenvText = "";
  if (!(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET)) {
    try {
      dotenvText = await readFile(resolve(repoRoot, "examples", "web-sample", ".env.local"), "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  const bakedEnv = computeBakedEnv(process.env, dotenvText);
  const bakedKeys = Object.keys(bakedEnv);
  if (bakedKeys.length > 0) {
    console.log(`Baked GitHub sign-in credentials into the bundle (${bakedKeys.join(", ")}).`);
  } else {
    console.log("GitHub sign-in not configured: building without baked credentials.");
  }

  const esbuild = await import("esbuild");
  await esbuild.build({
    entryPoints: [serverEntry],
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    outfile: bundlePath,
    logLevel: "info",
    plugins: [embedPublicAssetsPlugin(assets), bakedEnvPlugin(bakedEnv)],
  });

  const launcherPath = useSea ? exePath : stageExePath;

  if (!useSea) {
    // Folder-mode fallback (macOS x64): ship the bundle with a bundled Node
    // runtime and a small launcher instead of a SEA exe.
    await copyFile(bundlePath, join(stageDir, "server.cjs"));
    await copyFile(process.execPath, join(stageDir, "node-runtime"));
    await writeFile(
      launcherPath,
      '#!/bin/bash\ncd "$(dirname "$0")"\nexec ./node-runtime server.cjs "$@"\n',
      "utf8",
    );
  } else {
    await writeFile(
      seaConfigPath,
      JSON.stringify(
        {
          main: bundlePath,
          output: seaBlobPath,
          disableExperimentalSEAWarning: true,
        },
        null,
        2,
      ),
    );

    run(process.execPath, ["--experimental-sea-config", seaConfigPath], { cwd: scriptDir });
    await copyFile(process.execPath, exePath);
    if (isMac) {
      run("codesign", ["--remove-signature", exePath], { cwd: scriptDir });
    }

    const postjectCli = resolve(scriptDir, "node_modules", "postject", "dist", "cli.js");
    const postjectArgs = [postjectCli, exePath, "NODE_SEA_BLOB", seaBlobPath, "--sentinel-fuse", SEA_FUSE, "--overwrite"];
    if (isMac) {
      postjectArgs.push("--macho-segment-name", "NODE_SEA");
    }
    run(process.execPath, postjectArgs, { cwd: scriptDir });
    if (isMac) {
      run("codesign", ["--sign", "-", exePath], { cwd: scriptDir });
    }
  }

  console.log("Building bundled local MCP server...");
  run(process.execPath, [mcpServerBuildScript, "--out", bundledMcpServerPath], { cwd: dirname(mcpServerBuildScript) });

  if (useSea) {
    await copyFile(exePath, stageExePath);
    await copyFile(exePath, outPath);
  } else {
    await copyFile(stageExePath, outPath);
  }
  if (!isWindows) {
    const chmodTargets = useSea
      ? [stageExePath, outPath]
      : [stageExePath, join(stageDir, "node-runtime"), outPath];
    run("chmod", ["+x", ...chmodTargets], { cwd: scriptDir });
  }
  if (isMac) {
    const commandPath = join(stageDir, "WebSample.command");
    await writeFile(commandPath, MAC_LAUNCHER_TEXT, "utf8");
    run("chmod", ["+x", commandPath], { cwd: scriptDir });
  }
  await writeFile(join(stageDir, "README.txt"), README_TEXT, "utf8");

  await rm(zipPath, { force: true });
  if (isWindows) {
    run("powershell.exe", [
      "-NoProfile",
      "-Command",
      `Compress-Archive -Path '${stageDir}\\*' -DestinationPath '${zipPath}' -Force`,
    ]);
  } else {
    run("zip", ["-r", "-y", zipPath, "."], { cwd: stageDir });
  }

  const relativeOut = relative(repoRoot, outPath).split(sep).join("/");
  console.log(`Built standalone web sample: ${relativeOut}`);
  console.log(`Packaged zip: ${relative(repoRoot, zipPath).split(sep).join("/")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
