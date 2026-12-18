# Unreal Sample (C++)

Minimal Unreal Engine 5.9 C++ project demonstrating the `MCPMultipass` plugin: connect, authorize, list tools, and call a tool. The plugin lives inside the project at `Plugins/MCPMultipass`, so it builds and packages with the game.

## Layout

```
UnrealSample.uproject      # enables MCPMultipass
Plugins/MCPMultipass/      # canonical plugin source (MCPMultipass.uplugin, Source/, README.md)
Config/DefaultEngine.ini
Config/DefaultGame.ini
Source/
  UnrealSample.Target.cs
  UnrealSampleEditor.Target.cs
  UnrealSample/UnrealSample.Build.cs
  UnrealSample/UnrealSample.cpp
  UnrealSample/McpSampleActor.h/.cpp   # AMcpSampleActor: Connect / ListTools / CallTool / Disconnect
```

## Build

Requires Unreal Engine 5.9 (`X:/UnrealEngine-5.9.0-preview-1` on this machine). From a normal terminal:

```bat
"X:\UnrealEngine-5.9.0-preview-1\Engine\Build\BatchFiles\Build.bat" UnrealSampleEditor Win64 Development -Project="X:\MCP-Multipass\examples\unreal-sample\UnrealSample.uproject" -WaitMutex
```

Game target (optional):

```bat
"X:\UnrealEngine-5.9.0-preview-1\Engine\Build\BatchFiles\Build.bat" UnrealSample Win64 Development -Project="X:\MCP-Multipass\examples\unreal-sample\UnrealSample.uproject" -WaitMutex
```

Both commands were run on this machine against UE 5.9.0-preview-1 and succeeded (exit code 0). Opening `UnrealSample.uproject` in the editor also builds the modules on demand.

The plugin is a project plugin under `Plugins/`, so no `AdditionalPluginDirectories` entry is needed and packaged builds include it.

## Run

1. Start a target MCP server, for example the deterministic local custom server (no authorization required):

   ```bash
   PORT=8786 node examples/custom-mcp-server/src/server.ts   # http://127.0.0.1:8786/mcp
   ```

2. For GitHub, set the OAuth App credentials in the environment before launching the editor (never commit them):

   ```bat
   set GITHUB_CLIENT_ID=...
   set GITHUB_CLIENT_SECRET=...
   ```

3. Open `UnrealSample.uproject` in Unreal Editor 5.9, place an `MCP Multipass Sample Actor` (`AMcpSampleActor`) in the level.
4. Set `Target` to `github`, `notion`, or a server URL such as `http://127.0.0.1:8786/mcp`.
5. Use the actor's Blueprint-callable functions (or call them from C++/the Output Log):
   - `Connect` — resolves the profile, reuses stored tokens, or runs the OAuth flow. The authorization URL is logged (`MCP Multipass: open this URL to authorize: ...`) and, with `bOpenBrowserOnAuthorize`, opened in the system browser. The loopback callback receives the code on `http://127.0.0.1:<ephemeral>/callback`.
   - `ListTools` — logs and broadcasts tool names via `OnListToolsCompleted`.
   - `CallTool` — calls `ToolName` with `ToolArgumentsJson` (default tool `get_me` for GitHub; use `echo` with `{"message":"hi"}` for the local server) and broadcasts the result text via `OnCallToolCompleted`.
   - `Disconnect` — ends the session for the connection id.

Results are broadcast on the game thread (`OnConnectCompleted`, `OnListToolsCompleted`, `OnCallToolCompleted`); blocking SDK calls run on background threads inside the actor. One operation runs at a time per actor; overlapping calls return a busy error.

## Headless smoke test

The sample module has an optional smoke test (`-mcpsmoketest=<target>`): after engine init it runs Connect -> ListTools -> CallTool("echo") on a background thread, logs `MCP SMOKE TEST PASS/FAIL`, and exits.

No-auth server (local custom MCP server on 8786):

```bash
PORT=8786 node examples/custom-mcp-server/src/server.ts
"X:/UnrealEngine-5.9.0-preview-1/Engine/Binaries/Win64/UnrealEditor.exe" "X:/MCP-Multipass/examples/unreal-sample/UnrealSample.uproject" -game -nullrhi -nosound -stdout -unattended -log -mcpsmoketest=http://127.0.0.1:8786/mcp
```

Expected on UE 5.9 with the current custom server (9 tools):

```
MCP SMOKE TEST PASS: 9 tools; echo -> hello from unreal
```

The smoke test checks that `echo` is listed and returns the message; the tool count in the log reflects the connected server's toolset.

Full OAuth flow with pre-registered client (local OAuth fixture on 8892 plus an auth-gated MCP server started from `examples/web-sample/scripts/fixtures.ts`'s `startAuthGatedMcpServer`):

```bash
PORT=8892 node tests/fixtures/oauth-test-server/src/server.ts
# start startAuthGatedMcpServer("http://127.0.0.1:8892") and note its URL, then:
"X:/UnrealEngine-5.9.0-preview-1/Engine/Binaries/Win64/UnrealEditor.exe" "X:/MCP-Multipass/examples/unreal-sample/UnrealSample.uproject" -game -nullrhi -nosound -stdout -unattended -log -mcpsmoketest=<authMcpUrl>/mcp -mcpclientid=mcp-multipass-test-client -mcpautoapprove
```

`-mcpautoapprove` performs the authorization GET locally so the 302 redirect hits the loopback callback; with a client id the smoke test also verifies `Refresh()` and encrypted vault reuse from a fresh `FMcpMultipass` instance. The smoke test uses a scratch vault under `Saved/McpSmokeTest/` (gitignored) and deletes it before each run.

## Packaging notes (T5)

The plugin is now under `Plugins/MCPMultipass` and will be included in packaged builds. Before packaging the game itself:

- Add a project-owned map under `Content/Maps/` (for example `Main.umap`) with an `AMcpSampleActor` placed in it, and point `GameDefaultMap` / `EditorStartupMap` in `Config/DefaultEngine.ini` at it. The current config points at `/Engine/Maps/Templates/Template_Default`, which is an engine template and not a game map.
- Choose a packaging command, for example:
  `"X:\UnrealEngine-5.9.0-preview-1\Engine\Build\BatchFiles\RunUAT.bat" BuildCookRun -project="X:\MCP-Multipass\examples\unreal-sample\UnrealSample.uproject" -noP4 -platform=Win64 -clientconfig=Shipping -cook -stage -pak -archive -archivedirectory="X:\MCP-Multipass\examples\unreal-sample\Build\Windows"`
- Expected output: a standalone Windows build under the archive directory (for example `Build/Windows/Windows/UnrealSample.exe`), which should run without the editor installed.
- For S6's in-game MCP-backed features (news/events feed, cloud save), extend `AMcpSampleActor` or add a game mode/UI using the plugin's toolsets; the current sample only demonstrates Connect/ListTools/CallTool/Disconnect.

## Notes

- Tokens are stored per connection id in the encrypted vault (`~/.mcp-multipass/vault.json`; key from `MCP_MULTIPASS_VAULT_KEY` or `~/.mcp-multipass/vault.key`).
- No secrets are stored in this repository.
- Verified on UE 5.9.0-preview-1: both targets build and link cleanly; the headless `-game` smoke test passes against the local custom MCP server (9 tools, `echo -> hello from unreal`). Not re-verified on UE 5.9: the interactive editor/Blueprints flow, live GitHub/Notion OAuth consent, and the local OAuth fixture flow.
