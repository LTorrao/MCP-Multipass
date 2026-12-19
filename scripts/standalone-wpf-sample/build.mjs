// Copyright contributors to the MCP Multipass project (Apache 2.0).

// Builds a self-contained Windows package of the WPF sample
// (examples/dotnet-wpf-todo): a single-file self-contained WpfRepos.exe,
// staged under dist/wpf-sample/ and zipped as
// dist/MCP-Multipass-WpfRepos-Win64.zip.

import { spawnSync } from "node:child_process";
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..", "..");
const projectPath = resolve(repoRoot, "examples", "dotnet-wpf-todo", "McpMultipass.WpfTodo.csproj");
const buildDir = resolve(scriptDir, "build");
const publishDir = resolve(buildDir, "publish");
const stageDir = resolve(repoRoot, "dist", "wpf-sample");
const zipPath = resolve(repoRoot, "dist", "MCP-Multipass-WpfRepos-Win64.zip");

const README_TEXT = `MCP Multipass — WPF desktop sample: Multipass Repos (Win64)
============================================================

Double-click WpfRepos.exe. The window opens ready for GitHub sign-in.

- No .NET SDK, Node.js, npm, or environment variables are required.
- Click "Sign in with GitHub" in the Integrations panel. A user code and
  https://github.com/login/device appear; open the URL, enter the code, and
  approve access. The app then lists your GitHub repositories under My Repos.
- The token is stored encrypted in %LOCALAPPDATA%\\McpMultipass.WpfTodo\\vault\\
  and reused on later launches. "Sign out" clears it.
- The app uses the GitHub REST API directly; no local MCP server is needed.

See examples/dotnet-wpf-todo/README.md in the repository for source and rebuild
instructions.
`;

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with code ${result.status}`);
  }
}

async function main() {
  await rm(buildDir, { recursive: true, force: true });
  await rm(stageDir, { recursive: true, force: true });
  await mkdir(stageDir, { recursive: true });

  run("dotnet", [
    "publish",
    projectPath,
    "-c",
    "Release",
    "-r",
    "win-x64",
    "--self-contained",
    "true",
    "-p:PublishSingleFile=true",
    "-p:IncludeNativeLibrariesForSelfExtract=true",
    "-p:EnableCompressionInSingleFile=true",
    "-p:DebugType=none",
    "-p:DebugSymbols=false",
    "-o",
    publishDir,
  ]);

  await copyFile(resolve(publishDir, "McpMultipass.WpfTodo.exe"), resolve(stageDir, "WpfRepos.exe"));
  await writeFile(resolve(stageDir, "README.txt"), README_TEXT, "utf8");

  await rm(zipPath, { force: true });
  run("powershell.exe", [
    "-NoProfile",
    "-Command",
    `Compress-Archive -Path '${stageDir}\\*' -DestinationPath '${zipPath}' -Force`,
  ]);

  console.log(`Packaged zip: ${relative(repoRoot, zipPath).split(sep).join("/")}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
