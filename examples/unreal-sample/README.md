# Unreal Sample (C++)

Minimal Unreal Engine 5.9 C++ project demonstrating the `MCPMultipass` plugin: connect, authorize, list tools, and call a tool - plus an in-game **news feed** that by default connects to the real GitHub remote MCP server (`https://api.githubcopilot.com/mcp/`) with OAuth 2.0 Device Authorization Grant and lists the signed-in user's repositories. A local posts feed remains available via `-mcpfeedmode=posts` or as an automatic fallback when no GitHub client ID is configured. The plugin lives inside the project at `Plugins/MCPMultipass`, so it builds and packages with the game.

> Building the Mac version on a Mac? Follow [`README-mac.md`](README-mac.md).

## Layout

```
UnrealSample.uproject      # enables MCPMultipass
Plugins/MCPMultipass/      # canonical plugin source (MCPMultipass.uplugin, Source/, README.md)
Config/DefaultEngine.ini
Config/DefaultGame.ini
Config/DefaultInput.ini                 # legacy movement/look bindings for the showcase pawn
Content/Characters/Mannequins/          # Unreal mannequin mesh, materials, textures, ABP_Unarmed, anims
Content/AriaBlake/                      # Aria Blake showcase character (mesh, skeleton, anims, materials, textures)
Tools/                                  # Character asset pipelines (Quinn judge outfit; Aria recolor/verify scripts)
Source/
  UnrealSample.Target.cs
  UnrealSampleEditor.Target.cs
  UnrealSample/UnrealSample.Build.cs
  UnrealSample/UnrealSample.cpp           # module + optional headless smoke test (-mcpsmoketest=<url>)
  UnrealSample/McpSampleActor.h/.cpp      # AMcpSampleActor: Connect / ListTools / CallTool / Disconnect
  UnrealSample/McpNewsFeedActor.h/.cpp    # AMcpNewsFeedActor: in-game MCP news feed
  UnrealSample/McpNewsFeedHUD.h/.cpp      # AMcpNewsFeedHUD: canvas HUD rendering the feed
  UnrealSample/McpShowcaseCharacter.h/.cpp # AMcpShowcaseCharacter: walkable showcase pawn
  UnrealSample/McpShowcaseEnvironment.h/.cpp # AMcpShowcaseEnvironment: code-generated showcase scene
  UnrealSample/McpSampleGameMode.h/.cpp   # AMcpSampleGameMode: spawns the feed actor + HUD + showcase scene
```

The default game mode (`Config/DefaultEngine.ini` -> `GlobalDefaultGameMode=/Script/UnrealSample.McpSampleGameMode`) spawns `AMcpNewsFeedActor`, sets `AMcpNewsFeedHUD` as the HUD, and spawns the code-generated showcase scene (`AMcpShowcaseEnvironment`) plus the walkable `AMcpShowcaseCharacter` pawn, so the news feed appears in any map without level setup.

## Windowed mode

`Config/DefaultGameUserSettings.ini` starts the sample in a 1280x720 window (`FullscreenMode=2`; `0` fullscreen, `1` borderless windowed, `2` windowed). Command-line flags override it: `UnrealSample.exe -windowed -ResX=1280 -ResY=720`. In game, Alt+Enter or F11 toggles fullscreen, and `r.SetRes 1280x720w` in the console (`~`) switches to windowed. A saved user override in `Saved/Config/Windows/GameUserSettings.ini` (packaged) or `Saved/Config/WindowsEditor/GameUserSettings.ini` (editor) takes precedence over the default — delete it to fall back to the project default.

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

2. For GitHub, configure a public OAuth App client ID (never a secret) as described in [GitHub client ID configuration](#github-client-id-configuration). The default Repositories feed mode uses the OAuth 2.0 Device Authorization Grant and needs no client secret and no environment variables at runtime.

3. Open `UnrealSample.uproject` in Unreal Editor 5.9, place an `MCP Multipass Sample Actor` (`AMcpSampleActor`) in the level.
4. Set `Target` to `github`, `notion`, or a server URL such as `http://127.0.0.1:8786/mcp`.
5. Use the actor's Blueprint-callable functions (or call them from C++/the Output Log):
   - `Connect` — resolves the profile, reuses stored tokens, or runs the OAuth flow. For public GitHub clients this is the device flow: the actor exposes `DeviceUserCode` / `DeviceVerificationUrl` and broadcasts `OnDeviceAuthorizationReady` (also logged without the device code) so UI can show the code and verification URL. With `bOpenBrowserOnAuthorize`, the verification URL opens in the system browser. For confidential clients the authorization URL is logged and the loopback callback receives the code on `http://127.0.0.1:<ephemeral>/callback`.
   - `ListTools` — logs and broadcasts tool names via `OnListToolsCompleted`.
   - `CallTool` — calls `ToolName` with `ToolArgumentsJson` (default tool `get_me` for GitHub; use `echo` with `{"message":"hi"}` for the local server) and broadcasts the result text via `OnCallToolCompleted`.
   - `Disconnect` — ends the session for the connection id.

Results are broadcast on the game thread (`OnConnectCompleted`, `OnListToolsCompleted`, `OnCallToolCompleted`); blocking SDK calls run on background threads inside the actor. One operation runs at a time per actor; overlapping calls return a busy error.

## In-game news feed (MCP-backed)

The sample's headline feature: the game shows a **news feed** whose entries come from an MCP server. The default game mode spawns `AMcpNewsFeedActor`, which on begin play connects to an MCP target and loads a feed. Two modes are supported:

| Mode | Default target | Auth | Feed tool(s) | HUD entries |
| --- | --- | --- | --- | --- |
| `Repositories` (default) | `github` profile -> `https://api.githubcopilot.com/mcp/` | OAuth 2.0 Device Authorization Grant (public client ID, no secret) | first available of `list_repositories`, `list_repos`, `repos_list`, `list_user_repositories`; otherwise `search_repositories` (query `user:<login>` resolved via `get_me`), all discovered via `tools/list` | Repositories (name, description, update time); Enter opens the description locally |
| `Posts` | `http://127.0.0.1:8786/mcp` (local custom server) | none | `posts_list`, `posts_get` | Posts (title, date, summary); Enter opens the body via `posts_get` |

This is "adding a service to a game via MCP Multipass": no provider-specific code, just discover -> authorize -> call tools.

- Default mode is `Repositories`. Override with the Blueprint-editable `FeedMode` property or `-mcpfeedmode=posts|repos` (`repositories` is also accepted).
- Override the target endpoint/profile with `-mcpnewsurl=<target>`, e.g.:

  ```bat
  UnrealSample.exe                                  # GitHub repositories via device flow (default)
  UnrealSample.exe -mcpfeedmode=posts               # local posts feed
  UnrealSample.exe -mcpfeedmode=repos -mcpclientid=<public-client-id>
  UnrealSample.exe -mcpfeedmode=repos -mcpnewsurl=http://127.0.0.1:8791/mcp
  ```

- If `Repositories` mode targets the default `github` profile and no usable client ID is configured (placeholder/empty), the actor falls back cleanly to the local `Posts` feed and shows a clear HUD notice; it never crashes.
- In `Repositories` mode the actor uses the plugin's `github` profile by default (`https://api.githubcopilot.com/mcp/`) with the OAuth 2.0 Device Authorization Grant and a public client ID. `-mcpnewsurl=` still overrides the endpoint; setting the actor's `NewsUrl` property to a non-default value also overrides it.
- Repository tool discovery is dynamic: after `tools/list`, the actor picks the first present listing candidate and never assumes a specific tool exists. The hosted GitHub remote MCP server currently exposes `search_repositories` (and `get_me`) rather than a parameterless listing tool, so the actor calls `get_me` for the signed-in login and then `search_repositories` with `{"query":"user:<login>"}`; its `items` array is mapped like the other wrappers. If no usable tool is available, the status line reports `Feed failed: No repository listing tool found (looked for ...)`.
- Repository field mapping is flexible: the result may be a JSON array or an object wrapping one (`repositories`, `repos`, `items`, `results`, `result`, `data`); the title comes from `name` or `full_name`, the description from `description` (shown as both summary and reading view), and the date from `updated_at` or `pushed_at` when present.
- Device flow: the HUD prominently shows the verification URL and user code (and the actor exposes them via Blueprint properties/delegate). Tokens are stored in the encrypted vault and reused on later launches; a 401 or expired token re-runs the device flow automatically.

### GitHub client ID configuration

A GitHub OAuth App client ID is a **public identifier, never a secret**. Device Flow must be enabled on the OAuth App (GitHub OAuth App settings -> enable Device Flow). No client secret and no runtime environment variables are required.

Precedence for the GitHub public client ID (highest first):

1. `-mcpclientid=<id>` launch argument.
2. `[McpMultipass] GithubClientId=<id>` in `Config/DefaultGame.ini` (replace the `YOUR_GITHUB_OAUTH_APP_CLIENT_ID` placeholder).
3. `GITHUB_CLIENT_ID` environment variable (kept for compatibility; if `GITHUB_CLIENT_SECRET` is also set the legacy PKCE flow is used instead of device flow).

If none of these yields a usable value (the placeholder counts as unconfigured), the default Repositories mode falls back to the local posts feed.

### Live GitHub repositories

1. Create/select a GitHub OAuth App with **Device Flow enabled** and put its public client ID in `Config/DefaultGame.ini` (`[McpMultipass] GithubClientId=...`) or pass `-mcpclientid=<id>`. Never put a client secret in the project or package.
2. Launch the game (editor, `-game`, or packaged exe) with the default Repositories mode (or `-mcpfeedmode=repos`):

   ```bat
   UnrealSample.exe
   ```

3. On first launch the HUD shows the verification URL (`https://github.com/login/device`) and a short user code. Open the URL in a browser, enter the code, and approve access. The game polls the token endpoint (honoring `interval` and `slow_down`), stores the token in the encrypted vault, connects to `https://api.githubcopilot.com/mcp/`, discovers the repository listing tool via `tools/list`, and lists the signed-in user's repositories. Later launches reuse the vault token and skip the device flow while it remains valid; a 401/expired token re-runs the flow.

For the packaged build, only the public client ID needs to be present in `Config/DefaultGame.ini` (or passed via `-mcpclientid=`). Do not bake secrets into the packaged files or repository.

### Playing it

1. Posts mode: in the packaged build no server needs to be started. When the target is the default local URL (`http://127.0.0.1:8786/mcp`) and nothing is listening on port 8786, the game launches the bundled standalone server (`McpServer/mcp-server.exe`) automatically, waits for it to accept connections, connects, and terminates the spawned process on shutdown. In the editor/source checkout you can either build the standalone exe into `Binaries/Win64/McpServer/mcp-server.exe` (see below) or start the TypeScript server manually (any server exposing `posts_list`/`posts_get` works):

   ```bash
   PORT=8786 node examples/custom-mcp-server/src/server.ts
   ```

   If a server is already listening on 8786, the game reuses it and does not spawn another. Auto-spawn is skipped when `-mcpnewsurl=` or a non-default `NewsUrl` targets another endpoint, and in `Repositories` mode (GitHub profile). If the bundled exe cannot be found or launched, the game logs a clear warning/status and falls back to the normal connect attempt without crashing.

   Repositories mode: configure the public client ID (see [GitHub client ID configuration](#github-client-id-configuration)) and launch with the default mode (or `-mcpfeedmode=repos`); no local server is needed unless you override `-mcpnewsurl=`.

2. Run the game (PIE in the editor, `UnrealSample.exe -game`, or the packaged build). The HUD shows `MCP NEWS FEED` (or `MCP NEWS FEED - REPOSITORIES`), the connection status, a GitHub sign-in/sign-out button in the top-right corner (Repositories mode, `Sign in with GitHub` / `Sign out of GitHub` with a `(SPACE BAR to LogInLogout)` hint), the device-flow prompt (verification URL + user code) when authorization is pending, and the feed list. The button toggles: **Sign in with GitHub** runs the device flow (or reuses a stored token) and loads the repositories; **Sign out of GitHub** disconnects and deletes the stored vault token so the next sign-in prompts again.
3. Keys (both modes):
   - `W` / `A` / `S` / `D` or the arrow keys - move the character relative to the camera yaw
   - `Mouse` - look around (yaw/pitch)
   - `Tab` - release / recapture the mouse cursor; the cursor is locked to the viewport only in fullscreen (`DefaultViewportMouseLockMode=LockInFullscreen`), so press `Tab` to move the mouse out of the window while playing windowed (clicking another window also releases capture)
   - `Space` - jump
   - `PageUp` / `PageDown` - select a feed entry (arrow keys move the character)
   - `Enter` - posts: open the selected post (loads its body via `posts_get`) or go back; repositories: open the selected repository's description locally or go back
   - `Backspace` - go back to the feed list
   - `R` - refresh the feed (`posts_list` or the discovered repository listing tool)
   - `Space` (or `G`) - press the GitHub sign-in/sign-out button (toggles sign in / sign out in Repositories mode; Space also jumps the character)

The scene behind the HUD is generated in C++ at begin play (no editor-time map changes): the player pawn is the Aria Blake character (`SKM_Ariablake` with per-state animation sequences, cooked from `Content/AriaBlake/`), and `AMcpShowcaseEnvironment` builds a large floor, directional + point lights, and one pushable physics box per feed entry arranged in a walkable grid, each with the entry's name as floating text attached above it (repository names in Repositories mode, post titles in Posts mode); the character collides with the boxes and pushes them, and each label moves with its box. In Repositories mode the GitHub repository search asks for up to 100 repositories per page. The feed list stays inside the HUD window and scrolls with `PageUp`/`PageDown` to keep the selected entry visible. The environment rebuilds the grid whenever the feed updates (after connect/device-flow authorization and after `R` refresh), shows only the floor and lights when the feed is empty, and caps the grid at the first 100 entries with a log note. The `Main` map stays the persistent level. Movement uses legacy axis/action bindings in `Config/DefaultInput.ini` on keys that do not overlap the HUD keys; the HUD still polls its keys from the player controller, so it needs no input assets or UMG widgets (UMG via C++ was judged disproportionate for a demo feed). Mouse capture is game-only so mouse-look works and HUD key polling continues to receive key state; `Tab` switches to `FInputModeGameAndUI` with a visible, unlocked cursor so windowed players can free the mouse, and `DefaultViewportMouseLockMode=LockInFullscreen` stops the cursor from being confined to the window in windowed mode.

### Blueprint API (`AMcpNewsFeedActor`)

| Function | Effect |
| --- | --- |
| `Connect` | Resolve the target/profile, reuse vault tokens or run the OAuth flow (device flow for public GitHub client IDs, PKCE for confidential clients), connect; on success loads the feed for the current `FeedMode` |
| `RefreshFeed` | Posts: call `posts_list`; Repositories: discover the listing tool via `tools/list` and call it; replace the entries |
| `OpenPost(Index)` / `OpenSelectedPost` | Posts: call `posts_get` and expose the body; Repositories: open the entry's description locally |
| `Disconnect` | End the MCP session |
| `SignOut` | Disconnect, delete the stored vault token for this connection, and clear the feed and status |

Delegates: `OnConnectCompleted`, `OnFeedUpdated`, `OnPostOpened` (all `bSuccess` + message), and `OnDeviceAuthorizationReady(UserCode, VerificationUrl)` for device flow. Read accessors: `GetPost`, `GetPostCount`, `GetSelectedIndex`, `GetOpenedPost`, `GetStatusText`, `GetFeedMode`, `GetNoticeText`, `GetDeviceUserCode`, `GetDeviceVerificationUrl`, `IsAwaitingDeviceAuthorization`, `IsConnected`, `IsSignedIn`; Blueprint-readable properties `DeviceUserCode`, `DeviceVerificationUrl`, `DeviceVerificationUrlComplete`, `NoticeText`. Set `FeedMode` (`Repositories` default, or `Posts`), `NewsUrl`, `ConnectionId`, `bAutoConnectOnBeginPlay`, `bAutoFetchFeedOnConnect`, `bOpenBrowserOnAuthorize` as properties. Auto-connect is skipped when `-mcpsmoketest=` is present so the smoke test drives its own connections.

## Standalone local MCP server exe

The packaged Windows zip includes a self-contained `mcp-server.exe` under `McpServer/` next to `UnrealSample.exe`. It is built from `examples/custom-mcp-server/src/server.ts` by `scripts/standalone-mcp-server/` (esbuild bundle + Node single executable application via `postject`, with `sample-files/` embedded). It has the same 9 tools and behavior as the TypeScript server and needs no Node.js runtime.

```bash
cd scripts/standalone-mcp-server
npm ci
npm run build          # scripts/standalone-mcp-server/dist/mcp-server.exe
npm run smoke          # verifies health, 9 tools, posts_list (3 posts), tasks_create/tasks_list, list_files
node build.mjs --out "X:/MCP-Multipass/examples/unreal-sample/Binaries/Win64/McpServer/mcp-server.exe"
```

See `scripts/standalone-mcp-server/README.md` for details. For editor/`-game` runs the game resolves the exe relative to the running executable and project directory, including `Binaries/Win64/McpServer/mcp-server.exe`.

## Headless smoke test

The sample module has an optional smoke test (`-mcpsmoketest=<target>`): after engine init it runs Connect -> ListTools -> CallTool("echo") on a background thread, logs `MCP SMOKE TEST PASS/FAIL`, and exits.

No-auth server (local custom MCP server on 8786). With the standalone exe present (or the packaged build), leave port 8786 free: the smoke test exercises the auto-spawn path, logs `MCP SERVER AUTO-SPAWN: spawned bundled MCP server ...` (or `server already listening ...; reusing it` when a server is pre-started), waits for readiness, runs the feed assertions, and stops the spawned server:

```bash
"X:/UnrealEngine-5.9.0-preview-1/Engine/Binaries/Win64/UnrealEditor.exe" "X:/MCP-Multipass/examples/unreal-sample/UnrealSample.uproject" -game -nullrhi -nosound -stdout -unattended -log -mcpsmoketest=http://127.0.0.1:8786/mcp
```

To run against a manually started server instead, start `PORT=8786 node examples/custom-mcp-server/src/server.ts` first; the smoke test detects the existing listener and reuses it.

Expected on UE 5.9 with the current custom server (9 tools):

```
MCP SERVER AUTO-SPAWN: spawned bundled MCP server (pid <pid>): <path>/McpServer/mcp-server.exe
MCP NEWS FEED: 3 posts; newest: "Connect anything, authorize anywhere" (2026-12-15)
MCP NEWS FEED: opened "connect-anything": 324-char body
MCP SMOKE TEST PASS: 9 tools; echo -> hello from unreal
```

The smoke test checks that `echo` is listed and returns the message; the tool count in the log reflects the connected server's toolset. It also asserts the news-feed path: when the server exposes `posts_list`, it fetches the feed and one post's body, parses them with the same `AMcpNewsFeedActor::ParsePostSummaries` / `ParsePost` helpers the in-game HUD uses, and logs the `MCP NEWS FEED` lines above (servers without `posts_list` log `MCP NEWS FEED: skipped`). Feed failures fail the smoke run.

The smoke test also covers the repositories path offline: it runs `AMcpNewsFeedActor::FindRepositoryTool` over the `tools/list` result and, when a candidate exists, calls it and parses the result with `AMcpNewsFeedActor::ParseRepositorySummaries`, logging `MCP NEWS FEED REPOS: <n> repo(s) via <tool>; first: ...` (servers without a candidate log `MCP NEWS FEED REPOS: skipped`). The GitHub live flow itself is not part of the smoke test; it requires browser consent.

Full OAuth flow with pre-registered client (local OAuth fixture on 8892 plus an auth-gated MCP server started from `examples/web-sample/scripts/fixtures.ts`'s `startAuthGatedMcpServer`):

```bash
PORT=8892 node tests/fixtures/oauth-test-server/src/server.ts
# start startAuthGatedMcpServer("http://127.0.0.1:8892") and note its URL, then:
"X:/UnrealEngine-5.9.0-preview-1/Engine/Binaries/Win64/UnrealEditor.exe" "X:/MCP-Multipass/examples/unreal-sample/UnrealSample.uproject" -game -nullrhi -nosound -stdout -unattended -log -mcpsmoketest=<authMcpUrl>/mcp -mcpclientid=mcp-multipass-test-client -mcpautoapprove
```

`-mcpautoapprove` performs the authorization GET locally so the 302 redirect hits the loopback callback; with a client id the smoke test also verifies `Refresh()`, encrypted vault reuse from a fresh `FMcpMultipass` instance, and that sign-out (`DeleteTokens`) removes the stored token (`MCP SIGN OUT: stored vault token removed`). The smoke test uses a scratch vault under `Saved/McpSmokeTest/` (gitignored) and deletes it before each run.

Device flow against a local HTTP stand-in (no live GitHub authorization): `examples/unreal-sample/scripts/device-flow-fixture.mjs` serves `/login/device/code`, `/login/oauth/access_token` (first poll `authorization_pending`, second `slow_down`, third access token with no refresh token), and an auth-gated `/mcp` endpoint. `-mcpoauthhost=<base-url>` (or `MCP_OAUTH_HOST`) overrides the hardcoded GitHub device/token endpoints for this test:

```bash
PORT=8893 node examples/unreal-sample/scripts/device-flow-fixture.mjs
"X:/UnrealEngine-5.9.0-preview-1/Engine/Binaries/Win64/UnrealEditor.exe" "X:/MCP-Multipass/examples/unreal-sample/UnrealSample.uproject" -game -nullrhi -nosound -stdout -unattended -log -mcpsmoketest=http://127.0.0.1:8893/mcp -mcpdeviceflow -mcpclientid=local-device-client -mcpoauthhost=http://127.0.0.1:8893
```

Expected device-flow lines include `MCP DEVICE FLOW: user_code=WDJB-MJHT verification_uri=http://127.0.0.1:8893/device ...`, `MCP DEVICE FLOW: vault stored token (token_type=Bearer, expires_in=3600)`, and `MCP SMOKE TEST PASS`; the fixture logs the device authorization request, pending, slow_down, and final token polls. The smoke test also reconnects a fresh `FMcpMultipass` sharing the scratch vault and verifies it reuses the stored token without re-running the device flow.

## Showcase character (Aria Blake)

The walkable character uses the **Aria Blake** mesh (`SKM_Ariablake`, skeleton `SK_AriaBlake_unreal_Skeleton`, 30 material slots under `/Game/AriaBlake/Materials/`), copied from a ready-made UE project (`AriaBlake_Unreal/`, kept out of the repo via `.gitignore`). The sample recolors only the **hair to copper-orange** (dye parameters on the five LWHQ hair material instances; normal/ORM/opacity maps untouched) and the **shirt to white** (luminance-preserving recolor of `T_Shirt_Diffuse` keeping fold shading, no 255 clipping); all other character assets are unchanged. The mesh is ~191 cm tall and is placed at capsule-local `(0, 0, -94.6)` with `-90°` yaw so the feet sit at the capsule bottom and the mesh faces forward.

`AMcpShowcaseCharacter` plays locomotion with `AnimationSingleNode` and per-state sequences (`AS_MF_Idle`, `AS_MF_Walk_Fwd`, `AS_MF_Run_Fwd`, `AS_MM_Jump`) chosen from the pawn's horizontal speed and falling state (`>350` cm/s -> run, `>10` cm/s -> walk, falling -> jump). The stock `ABP_Ariablake`/`ABP_Manny` blueprints are not used at runtime because they pull in the Control Rig / PBIK `CR_Mannequin_BasicFootIK` graph; that asset is still provided in `Content/Characters/Mannequins/Rigs/` (duplicated from `CR_Mannequin_FootIK`) so `ABP_Manny` compiles and cooks cleanly. Movement, camera boom, capsule, HUD, feed, collision and the `Main` map are unchanged from the Quinn pawn.

The Quinn assets (`SKM_Quinn_Simple`, `MI_Quinn_Judge_01/02`, `ABP_Unarmed`) and their pipeline remain in `Content/Characters/Mannequins/` and `Tools/` so the previous showcase character can be restored without re-importing. The Aria recolor pipeline (`Tools/export_aria_textures.py`, `Tools/recolor_aria.py`, `Tools/import_aria_recolor.py`) reproduces the orange hair and white shirt; `Tools/verify_aria_character.py` asserts the Aria mesh/skeleton/bounds, the 30 material slots, the four animation assets and the `AMcpShowcaseCharacter` CDO wiring (see [`Tools/README.md`](Tools/README.md)).

## Packaging notes (T5/T7)

The plugin is now under `Plugins/MCPMultipass` and is included in packaged builds. The in-game news feed (game mode + HUD + feed actor) ships with the game: the packaged exe shows the feed on the default map and honors `-mcpnewsurl=<url>` and `-mcpfeedmode=posts|repos`. The archive also contains `McpServer/mcp-server.exe`, which the game auto-spawns for the default local URL (see above).

- `Content/Characters/Mannequins/` and `/Game/AriaBlake` are listed under `DirectoriesToAlwaysCook` in `Config/DefaultGame.ini` so the showcase character mesh, skeleton, animations, materials and textures are included in packaged builds even though they are referenced only from C++.
- Repositories mode in the packaged build uses the GitHub profile (`https://api.githubcopilot.com/mcp/`) with the OAuth 2.0 Device Authorization Grant and a public client ID from `Config/DefaultGame.ini` or `-mcpclientid=`. No client secret or runtime environment variable is needed; never embed a secret in the package. Tokens are stored in the per-user encrypted vault (`~/.mcp-multipass/vault.json`), not in the package.

Packaging command used for the release archive:

```bat
"X:\UnrealEngine-5.9.0-preview-1\Engine\Build\BatchFiles\RunUAT.bat" BuildCookRun -project="X:\MCP-Multipass\examples\unreal-sample\UnrealSample.uproject" -noP4 -platform=Win64 -clientconfig=Shipping -cook -build -stage -pak -archive -archivedirectory="X:\MCP-Multipass\dist\unreal" -utf8output -nocompileeditor
```

Published build: [latest release](https://github.com/LTorrao/MCP-Multipass/releases/latest) (`MCP-Multipass-UnrealSample-Win64.zip`; the all-in-one `MCP-Multipass-Windows-Samples.zip` bundle also includes it with `Start-UnrealSample.bat`).

After packaging, copy the standalone server exe into the archive (`dist/unreal/Windows/McpServer/mcp-server.exe`) next to `UnrealSample.exe`, then rebuild `dist/MCP-Multipass-UnrealSample-Win64.zip` excluding `*.pdb`. Running the editor/UAT can inject an `AndroidFileServerRuntimeSettings` security token into `Config/DefaultEngine.ini`; revert that generated block before committing.

## Notes

- Tokens are stored per connection id in the encrypted vault (`~/.mcp-multipass/vault.json`; key from `MCP_MULTIPASS_VAULT_KEY` or `~/.mcp-multipass/vault.key`).
- No secrets are stored in this repository.
- Verified on UE 5.9.0-preview-1: both targets build and link cleanly (including the news feed actor, HUD, and game mode); the headless `-game` smoke test passes against the local custom MCP server (9 tools, `echo -> hello from unreal`, plus the `MCP NEWS FEED` posts/post assertions); the repository discovery/mapping path passes against a stand-in MCP server exposing `list_repositories`; live GitHub Device Flow was verified with the project's public OAuth App client ID (device authorization at github.com/login/device, token stored in the vault, connection to `https://api.githubcopilot.com/mcp/`, 30 repositories loaded via `get_me` + `search_repositories`, and vault token reuse on the next launch without re-running the flow); the local OAuth fixture flow passes (OAuth 2.1 + PKCE via loopback, refresh, and vault reuse) against the auth-gated MCP server; and the device-flow path passes against the local device-flow fixture (device authorization request, pending -> slow_down -> success polling, encrypted vault storage, and token reuse without re-running the flow). Not re-verified on UE 5.9: the interactive editor/Blueprints flow and the rendered HUD with keyboard selection (PageUp/PageDown/Enter/Backspace/R) in a real GPU session.
