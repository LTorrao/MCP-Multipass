# Unreal Sample (C++)

Minimal Unreal Engine 5.7 C++ project demonstrating the `MCPMultipass` plugin: connect, authorize, list tools, and call a tool. The plugin lives in `packages/unreal-plugin` and is discovered through `AdditionalPluginDirectories` in `UnrealSample.uproject`.

## Layout

```
UnrealSample.uproject      # enables MCPMultipass, AdditionalPluginDirectories = ../../packages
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

Requires Unreal Engine 5.7 (`C:/Program Files/Epic Games/UE_5.7`). From a normal terminal:

```bat
"C:\Program Files\Epic Games\UE_5.7\Engine\Build\BatchFiles\Build.bat" UnrealSampleEditor Win64 Development -Project="X:\MCP-Multipass\examples\unreal-sample\UnrealSample.uproject" -WaitMutex
```

Game target (optional):

```bat
"C:\Program Files\Epic Games\UE_5.7\Engine\Build\BatchFiles\Build.bat" UnrealSample Win64 Development -Project="X:\MCP-Multipass\examples\unreal-sample\UnrealSample.uproject" -WaitMutex
```

Both commands were run on this machine and succeeded (exit code 0, no warnings). Opening `UnrealSample.uproject` in the editor also builds the module on demand.

Note: UE 5.7 honors `AdditionalPluginDirectories` only in editor builds (`WITH_EDITOR`). The non-editor `UnrealSample` game binary builds and links, but running it directly cannot locate the plugin unless `packages/unreal-plugin` is copied/linked under `examples/unreal-sample/Plugins/` or packaged; run the sample through `UnrealEditor.exe ... -game` instead (see below).

## Run

1. Start a target MCP server, for example the deterministic local fixture (no authorization required):

   ```bash
   npm run start:custom-server   # http://127.0.0.1:8786/mcp
   ```

2. For GitHub, set the OAuth App credentials in the environment before launching the editor (never commit them):

   ```bat
   set GITHUB_CLIENT_ID=...
   set GITHUB_CLIENT_SECRET=...
   ```

3. Open `UnrealSample.uproject` in Unreal Editor 5.7, place an `MCP Multipass Sample Actor` (`AMcpSampleActor`) in the level.
4. Set `Target` to `github`, `notion`, or a server URL such as `http://127.0.0.1:8786/mcp`.
5. Use the actor's Blueprint-callable functions (or call them from C++/the Output Log):
   - `Connect` — resolves the profile, reuses stored tokens, or runs the OAuth flow. The authorization URL is logged (`MCP Multipass: open this URL to authorize: ...`) and, with `bOpenBrowserOnAuthorize`, opened in the system browser. The loopback callback receives the code on `http://127.0.0.1:<ephemeral>/callback`.
   - `ListTools` — logs and broadcasts tool names via `OnListToolsCompleted`.
   - `CallTool` — calls `ToolName` with `ToolArgumentsJson` (default tool `get_me` for GitHub; use `echo` with `{"message":"hi"}` for the local fixture) and broadcasts the result text via `OnCallToolCompleted`.
   - `Disconnect` — ends the session for the connection id.

Results are broadcast on the game thread (`OnConnectCompleted`, `OnListToolsCompleted`, `OnCallToolCompleted`); blocking SDK calls run on background threads inside the actor. One operation runs at a time per actor; overlapping calls return a busy error.

## Headless smoke test

The sample module has an optional smoke test (`-mcpsmoketest=<target>`): after engine init it runs Connect -> ListTools -> CallTool("echo") on a background thread, logs `MCP SMOKE TEST PASS/FAIL`, and exits.

No-auth server (local custom MCP server on 8786):

```bash
npm run start:custom-server
"C:/Program Files/Epic Games/UE_5.7/Engine/Binaries/Win64/UnrealEditor.exe" "X:/MCP-Multipass/examples/unreal-sample/UnrealSample.uproject" -game -nullrhi -nosound -stdout -unattended -log -mcpsmoketest=http://127.0.0.1:8786/mcp
```

Full OAuth flow with pre-registered client (local OAuth fixture on 8892 plus an auth-gated MCP server started from `examples/web-sample/scripts/fixtures.ts`'s `startAuthGatedMcpServer`):

```bash
PORT=8892 node tests/fixtures/oauth-test-server/src/server.ts
# start startAuthGatedMcpServer("http://127.0.0.1:8892") and note its URL, then:
"C:/Program Files/Epic Games/UE_5.7/Engine/Binaries/Win64/UnrealEditor.exe" "X:/MCP-Multipass/examples/unreal-sample/UnrealSample.uproject" -game -nullrhi -nosound -stdout -unattended -log -mcpsmoketest=<authMcpUrl>/mcp -mcpclientid=mcp-multipass-test-client -mcpautoapprove
```

`-mcpautoapprove` performs the authorization GET locally so the 302 redirect hits the loopback callback; with a client id the smoke test also verifies `Refresh()` and encrypted vault reuse from a fresh `FMcpMultipass` instance. The smoke test uses a scratch vault under `Saved/McpSmokeTest/` (gitignored) and deletes it before each run.

## Notes

- Tokens are stored per connection id in the encrypted vault (`~/.mcp-multipass/vault.json`; key from `MCP_MULTIPASS_VAULT_KEY` or `~/.mcp-multipass/vault.key`).
- No secrets are stored in this repository.
- Verified: both targets build and link cleanly with UE 5.7; headless `-game` smoke tests passed end-to-end against the local custom MCP server and against the local OAuth fixture + auth-gated MCP server (OAuth PKCE loopback, token exchange, encrypted vault, refresh, vault reuse, tools/list, tools/call). Not verified: interactive editor/Blueprints run and live OAuth consent against GitHub/Notion.
