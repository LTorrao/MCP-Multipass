// Copyright contributors to the MCP Multipass project (Apache 2.0).

// Assembles the all-in-one Windows judge bundle from the three standalone
// sample packages (dist/web-sample, dist/wpf-sample, dist/unreal/Windows):
// dist/MCP-Multipass-Windows-Samples.zip with Start-All-Samples.bat and one
// launcher per sample.

import { spawnSync } from "node:child_process";
import { cp, mkdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..", "..");
const distDir = resolve(repoRoot, "dist");
const stageRoot = resolve(distDir, "windows-samples", "MCP-Multipass-Windows-Samples");
const zipPath = resolve(distDir, "MCP-Multipass-Windows-Samples.zip");

const sources = {
  web: resolve(distDir, "web-sample"),
  wpf: resolve(distDir, "wpf-sample"),
  unreal: resolve(distDir, "unreal", "Windows"),
};

const README_TEXT = `MCP Multipass — Windows samples (all three, one click)
======================================================

Extract this folder, then double-click Start-All-Samples.bat to open all three
samples at once, or double-click one of the individual launchers:

  Start-WebSample.bat      Blog website (opens in your browser)
  Start-WpfRepos.bat       WPF desktop app (Multipass Repos)
  Start-UnrealSample.bat   Unreal Engine 5.9 sample game

No Node.js, .NET SDK, Unreal Engine installation, or environment variables are
required. Each sample is also available as its own smaller zip on the same
GitHub Release:

  MCP-Multipass-WebSample-Win64.zip
  MCP-Multipass-WpfRepos-Win64.zip
  MCP-Multipass-UnrealSample-Win64.zip

The WebSample and WpfRepos folders contain their own README.txt files; see the repository for Unreal sample controls and details.
`;

const LAUNCHERS = {
  "Start-All-Samples.bat": `@echo off\r\ncd /d "%~dp0"\r\nstart "" "WebSample\\WebSample.exe"\r\nstart "" "WpfRepos\\WpfRepos.exe"\r\nstart "" "UnrealSample\\Windows\\UnrealSample.exe" -windowed -ResX=1280 -ResY=720\r\n`,
  "Start-WebSample.bat": `@echo off\r\ncd /d "%~dp0"\r\nstart "" "WebSample\\WebSample.exe"\r\n`,
  "Start-WpfRepos.bat": `@echo off\r\ncd /d "%~dp0"\r\nstart "" "WpfRepos\\WpfRepos.exe"\r\n`,
  "Start-UnrealSample.bat": `@echo off\r\ncd /d "%~dp0"\r\nstart "" "UnrealSample\\Windows\\UnrealSample.exe" -windowed -ResX=1280 -ResY=720\r\n`,
};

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
  for (const [name, path] of Object.entries(sources)) {
    if (!existsSync(path)) {
      throw new Error(`Missing ${name} package at ${path}; build the individual standalone package first.`);
    }
  }

  await rm(stageRoot, { recursive: true, force: true });
  await mkdir(stageRoot, { recursive: true });

  await cp(sources.web, resolve(stageRoot, "WebSample"), { recursive: true });
  await cp(sources.wpf, resolve(stageRoot, "WpfRepos"), { recursive: true });
  await cp(sources.unreal, resolve(stageRoot, "UnrealSample", "Windows"), {
    recursive: true,
    filter: (source) => !source.toLowerCase().endsWith(".pdb"),
  });
  for (const [name, content] of Object.entries(LAUNCHERS)) {
    await writeFile(resolve(stageRoot, name), content, "ascii");
  }
  await writeFile(resolve(stageRoot, "README.txt"), README_TEXT, "utf8");

  await rm(zipPath, { force: true });
  run("powershell.exe", [
    "-NoProfile",
    "-Command",
    `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::CreateFromDirectory('${stageRoot}', '${zipPath}', [System.IO.Compression.CompressionLevel]::Optimal, $true)`,
  ]);

  console.log(`Packaged zip: ${relative(repoRoot, zipPath).split(sep).join("/")}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
