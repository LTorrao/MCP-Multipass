# Standalone WPF sample (Windows package)

Builds the self-contained Windows package of the WPF desktop sample (`examples/dotnet-wpf-todo/`): a single-file, self-contained `WpfRepos.exe` (no .NET runtime or SDK needed on the judge's machine), zipped as `dist/MCP-Multipass-WpfRepos-Win64.zip`.

## Build

Requires the .NET 9 SDK on Windows x64:

```bash
node build.mjs
```

The build runs `dotnet publish -c Release -r win-x64 --self-contained true` with single-file publishing, copies the output as `WpfRepos.exe`, writes `README.txt`, stages everything under `dist/wpf-sample/`, and zips it to `dist/MCP-Multipass-WpfRepos-Win64.zip` (PowerShell `Compress-Archive`).

## Verify

```bash
powershell -NoProfile -ExecutionPolicy Bypass -File check.ps1
```

`check.ps1` starts the staged `WpfRepos.exe` with an isolated `LOCALAPPDATA`, waits for its window (`Multipass Repos`) to appear, and fails if the process exits early. Run it after `node build.mjs`.
