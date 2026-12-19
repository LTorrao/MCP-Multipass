// Copyright contributors to the MCP Multipass project (Apache 2.0).

// Builds a self-contained executable of the local custom MCP server.
// The TypeScript sources under examples/custom-mcp-server/src are bundled with
// esbuild, the bundled sample-files directory is embedded into the bundle, and
// the result is packaged as a Node single executable application (SEA) with
// postject. The produced exe needs no Node.js installation and no companion files.
//
// Node SEA crashes at startup on macOS x64 (dyld: unsupported thread-local,
// larger than 4GB; nodejs/node#62893). On that platform the build emits a
// folder-mode package instead: the bundle next to a small bash launcher that
// runs it with a bundled Node runtime (see the web sample build).

import { spawnSync } from "node:child_process";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..", "..");
const serverEntry = resolve(repoRoot, "examples", "custom-mcp-server", "src", "server.ts");
const sampleFilesRoot = resolve(repoRoot, "examples", "custom-mcp-server", "sample-files");
const buildDir = resolve(scriptDir, "build");

const SEA_FUSE = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2";
const isMac = process.platform === "darwin";
const exeName = process.platform === "win32" ? "mcp-server.exe" : "mcp-server";
// Debug/test knob: force the folder-mode fallback on any platform.
const forceFolderMode = process.env.MCP_SERVER_FORCE_NODE_FOLDER === "1";
const useSea = !forceFolderMode && !(isMac && process.arch === "x64");

const FOLDER_LAUNCHER = `#!/bin/bash
DIR="$(cd "$(dirname "$0")" && pwd)"
if [ -x "$DIR/node-runtime" ]; then
  NODE_BIN="$DIR/node-runtime"
elif [ -x "$DIR/../node-runtime" ]; then
  NODE_BIN="$DIR/../node-runtime"
else
  NODE_BIN="$(command -v node)"
fi
exec "$NODE_BIN" "$DIR/mcp-server.cjs" "$@"
`;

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

async function collectSampleTree(directory, relativeDir = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const dirs = {};
  const files = [];
  const listing = [];
  for (const entry of entries) {
    const childRelative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      listing.push({ name: entry.name, isDirectory: true });
      const child = await collectSampleTree(join(directory, entry.name), childRelative);
      Object.assign(dirs, child.dirs);
      files.push(...child.files);
    } else if (entry.isFile()) {
      listing.push({ name: entry.name, isDirectory: false });
      files.push(childRelative);
    }
  }
  listing.sort((a, b) => a.name.localeCompare(b.name));
  dirs[relativeDir] = listing;
  return { dirs, files };
}

function embedSampleFilesPlugin(tree) {
  return {
    name: "embed-sample-files",
    setup(build) {
      build.onLoad({ filter: /[\\/]tools\.ts$/ }, async (args) => {
        let source = await readFile(args.path, "utf8");
        const sampleRootLine = 'const sampleRoot = fileURLToPath(new URL("../sample-files/", import.meta.url));';
        if (!source.includes(sampleRootLine)) {
          throw new Error(`Expected sampleRoot line not found in ${args.path}`);
        }
        const embeddedSampleRoot = [
          `const __embeddedSampleDirs: Record<string, Array<{ name: string; isDirectory: boolean }>> = ${JSON.stringify(tree.dirs)};`,
          `const __embeddedSampleFiles = new Set<string>(${JSON.stringify(tree.files)});`,
          'const sampleRoot = resolve("/__embedded_sample_files__");',
        ].join("\n");
        source = source.replace(sampleRootLine, embeddedSampleRoot);

        const readdirLine = "    const entries = await readdir(target, { withFileTypes: true });";
        if (!source.includes(readdirLine)) {
          throw new Error(`Expected readdir line not found in ${args.path}`);
        }
        const embeddedReaddir = [
          '    const __rel = target === resolve(sampleRoot) ? "" : target.slice(rootWithSep.length).split(sep).join("/");',
          "    if (__embeddedSampleFiles.has(__rel)) {",
          '      const error = new Error("ENOTDIR") as NodeJS.ErrnoException;',
          '      error.code = "ENOTDIR";',
          "      throw error;",
          "    }",
          "    if (!Object.prototype.hasOwnProperty.call(__embeddedSampleDirs, __rel)) {",
          '      const error = new Error("ENOENT") as NodeJS.ErrnoException;',
          '      error.code = "ENOENT";',
          "      throw error;",
          "    }",
          "    const entries = __embeddedSampleDirs[__rel].map((entry) => ({",
          "      name: entry.name,",
          "      isDirectory: () => entry.isDirectory,",
          "    }));",
        ].join("\n");
        source = source.replace(readdirLine, embeddedReaddir);

        return { contents: source, loader: "ts" };
      });
    },
  };
}

async function main() {
  const outPath = parseOutPath(process.argv.slice(2));
  const bundlePath = join(buildDir, "server.cjs");
  const seaConfigPath = join(buildDir, "sea-config.json");
  const seaBlobPath = join(buildDir, "sea-prep.blob");
  const exePath = join(buildDir, exeName);

  await rm(buildDir, { recursive: true, force: true });
  await mkdir(buildDir, { recursive: true });
  await mkdir(dirname(outPath), { recursive: true });

  const sampleTree = await collectSampleTree(sampleFilesRoot);
  console.log(`Embedding ${sampleTree.files.length} sample file(s) and ${Object.keys(sampleTree.dirs).length} director(ies).`);

  await esbuild.build({
    entryPoints: [serverEntry],
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    outfile: bundlePath,
    logLevel: "info",
    plugins: [embedSampleFilesPlugin(sampleTree)],
  });

  if (!useSea) {
    // Folder-mode fallback (macOS x64): emit the bundle next to a bash launcher
    // that resolves a bundled Node runtime (node-runtime beside the launcher or
    // one level up) and falls back to `node` on PATH.
    const bundleOutPath = `${outPath}.cjs`;
    await copyFile(bundlePath, bundleOutPath);
    await writeFile(outPath, FOLDER_LAUNCHER, "utf8");
    if (process.platform !== "win32") {
      run("chmod", ["+x", outPath], { cwd: scriptDir });
    }
    console.log(`Built folder-mode launcher + bundle: ${relative(repoRoot, outPath).split(sep).join("/")} (+.cjs)`);
    return;
  }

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
  const postjectArgs = [
    postjectCli,
    exePath,
    "NODE_SEA_BLOB",
    seaBlobPath,
    "--sentinel-fuse",
    SEA_FUSE,
    "--overwrite",
  ];
  if (isMac) {
    postjectArgs.push("--macho-segment-name", "NODE_SEA");
  }
  run(process.execPath, postjectArgs, { cwd: scriptDir });
  if (isMac) {
    run("codesign", ["--sign", "-", exePath], { cwd: scriptDir });
  }

  await copyFile(exePath, outPath);
  if (isMac) {
    run("chmod", ["+x", outPath], { cwd: scriptDir });
  }
  const relativeOut = relative(repoRoot, outPath).split(sep).join("/");
  console.log(`Built standalone MCP server: ${relativeOut}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
