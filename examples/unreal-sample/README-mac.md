# Unreal sample — macOS build checklist

The Unreal Engine sample is built natively on macOS (a Windows machine cannot
produce a Mac build). Everything below runs on your Mac with Unreal Engine 5.9
installed. No coding is required; copy the commands in order.

## 1. Prerequisites (once)

- Xcode Command Line Tools: `xcode-select --install`, then accept the license
  (`sudo xcodebuild -license accept`) if prompted.
- Node.js 24 (Apple Silicon: the official installer or `brew install node@24`).
  Node is only needed to build the bundled MCP server binary; the packaged game
  itself needs no Node.
- Git (installed with the Command Line Tools).

## 2. Get the repository

```bash
git clone https://github.com/LTorrao/MCP-Multipass.git
cd MCP-Multipass
```

The macOS MCP-server lookup (`Source/UnrealSample/McpBundledServer.cpp`) and this
checklist are on `main` (commit that adds this file). If you cloned earlier,
`git pull`.

## 3. Build the macOS MCP server

The Windows zip ships `McpServer/mcp-server.exe`; macOS needs a `mcp-server`
Mach-O binary built with the same Node SEA recipe as the web sample.

```bash
# One-time build dependencies
(cd scripts/standalone-mcp-server && npm ci)
(cd scripts/standalone-web-sample && npm ci)   # provides postject

# Build the server for this Mac's architecture
node scripts/standalone-mcp-server/build.mjs --out dist/mac-mcp/McpServer/mcp-server
```

- On **Apple Silicon** this produces a self-contained `mcp-server` executable.
- On **Intel** the script automatically falls back to folder mode
  (`mcp-server` bash launcher + `mcp-server.cjs`). Copy the Node binary next to
  them as the bundled runtime: `cp "$(which node)" dist/mac-mcp/McpServer/node-runtime`.
  (Node SEA crashes on macOS x64; see `scripts/standalone-mcp-server/build.mjs`.)

## 4. Build the game (Mac Shipping)

Set `UE_ROOT` to your Unreal Engine 5.9 folder (for example
`/Users/Shared/Epic Games/UE_5.9` or `~/UnrealEngine`).

```bash
export UE_ROOT="$HOME/UnrealEngine"   # adjust

"$UE_ROOT/Engine/Build/BatchFiles/RunUAT.sh" BuildCookRun \
  -project="$PWD/examples/unreal-sample/UnrealSample.uproject" \
  -noP4 -platform=Mac -clientconfig=Shipping \
  -cook -build -stage -pak -archive \
  -archivedirectory="$PWD/dist/unreal-mac" -utf8output -nocompileeditor
```

Expect `BUILD SUCCESSFUL`. The first build compiles shaders and can take
10–30 minutes; later rebuilds take a few minutes. Output lands in
`dist/unreal-mac/Mac/`.

## 5. Assemble the macOS package

The package layout is a folder containing the app, the MCP server and a
double-click launcher:

```text
MCP-Multipass-UnrealSample-macOS/
  UnrealSample.app/          (from dist/unreal-mac/Mac/UnrealSample.app)
  McpServer/mcp-server       (built in step 3, plus mcp-server.cjs on Intel)
  Start-UnrealSample.command
  README.txt
```

```bash
PKG="$PWD/dist/MCP-Multipass-UnrealSample-macOS"
mkdir -p "$PKG/McpServer"
cp -R dist/unreal-mac/Mac/UnrealSample.app "$PKG/"
cp -R dist/mac-mcp/McpServer/. "$PKG/McpServer/"
```

Create `$PKG/Start-UnrealSample.command` with exactly this content (same
self-healing pattern as `WebSample.command`; it clears the download quarantine
flag and restores the executable bit):

```bash
#!/bin/bash
cd "$(dirname "$0")" || exit 1
# Remove the download quarantine flag so macOS does not block this unsigned build on first launch.
xattr -dr com.apple.quarantine . >/dev/null 2>&1 || true
chmod +x ./McpServer/mcp-server >/dev/null 2>&1 || true
chmod +x ./UnrealSample.app/Contents/MacOS/UnrealSample >/dev/null 2>&1 || true
open ./UnrealSample.app
```

```bash
chmod +x "$PKG/Start-UnrealSample.command"
```

The game looks for the bundled server at `McpServer/mcp-server` next to
`UnrealSample.app` (already handled by `McpBundledServer.cpp`).

## 6. Verify before uploading

```bash
# 6a. Start the server manually and smoke-test the packaged app with the null RHI
./McpServer/mcp-server &                 # listens on http://127.0.0.1:8786/mcp
./UnrealSample.app/Contents/MacOS/UnrealSample \
  -game -nullrhi -nosound -unattended -log \
  -mcpsmoketest=http://127.0.0.1:8786/mcp
# expect: MCP SMOKE TEST PASS: 9 tools; echo -> hello from unreal
kill %1
```

```bash
# 6b. Launch the real game windowed and look at it: the recolored Quinn character
# (orange hair, white t-shirt, grey trousers) must be visible behind the HUD.
open ./UnrealSample.app
```

Do not upload if 6b shows an empty scene — the Windows Lady regression was
exactly that and only a real rendered window catches it.

## 7. Zip and publish

```bash
cd dist
zip -r -y MCP-Multipass-UnrealSample-macOS-arm64.zip MCP-Multipass-UnrealSample-macOS
```

- `-y` preserves symlinks inside the `.app` bundle; do not zip without it.
- Apple Silicon builds are `arm64`; if you need Intel too, repeat steps 3–7 on an
  Intel Mac (or build `-platform=Mac -architecture=x86_64` if your engine
  supports it) and name the asset `...-macOS-x64.zip`.

Upload from the Mac (`brew install gh`, then `gh auth login`):

```bash
gh release upload v0.2.0 dist/MCP-Multipass-UnrealSample-macOS-arm64.zip --clobber
```

Or copy the zip to the Windows machine and upload from there.

## 8. Signing note

Without an Apple Developer ID ($99/yr) the app is ad-hoc signed, not notarized.
The launcher clears the quarantine attribute itself; if Finder still warns on
first open, right-click `Start-UnrealSample.command` → **Open** once. Same
trade-off as the macOS web sample.

## If the build fails

Copy the failing `RunUAT.sh` output (the `Error:` lines) and send it over — the
C++ was compiled on Windows so far, and any Mac-specific compile error is fixed
on the Windows side and pushed; then re-run step 4.
