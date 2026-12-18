# Unreal Sample (C++)

Minimal Unreal Engine 5.9 C++ project demonstrating the `MCPMultipass` plugin: connect, authorize, list tools, and call a tool - plus an in-game **news feed** whose posts come from an MCP server's `posts_list` / `posts_get` tools. The plugin lives inside the project at `Plugins/MCPMultipass`, so it builds and packages with the game.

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
  UnrealSample/UnrealSample.cpp           # module + optional headless smoke test (-mcpsmoketest=<url>)
  UnrealSample/McpSampleActor.h/.cpp      # AMcpSampleActor: Connect / ListTools / CallTool / Disconnect
  UnrealSample/McpNewsFeedActor.h/.cpp    # AMcpNewsFeedActor: in-game MCP news feed
  UnrealSample/McpNewsFeedHUD.h/.cpp      # AMcpNewsFeedHUD: canvas HUD rendering the feed
  UnrealSample/McpSampleGameMode.h/.cpp   # AMcpSampleGameMode: spawns the feed actor + HUD
```

The default game mode (`Config/DefaultEngine.ini` -> `GlobalDefaultGameMode=/Script/UnrealSample.McpSampleGameMode`) spawns `AMcpNewsFeedActor` and sets `AMcpNewsFeedHUD` as the HUD, so the news feed appears in any map without level setup.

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

## In-game news feed (MCP-backed)

The sample's headline feature: the game shows a **news feed** whose entries come from an MCP server. The default game mode spawns `AMcpNewsFeedActor`, which on begin play connects to an MCP target and loads a feed. Two modes are supported:

| Mode | Default target | Feed tool(s) | HUD entries |
| --- | --- | --- | --- |
| `Posts` (default) | `http://127.0.0.1:8786/mcp` (local custom server) | `posts_list`, `posts_get` | Posts (title, date, summary); Enter opens the body via `posts_get` |
| `Repositories` | `github` profile -> `https://api.githubcopilot.com/mcp/` | first available of `list_repositories`, `list_repos`, `repos_list`, `list_user_repositories` discovered via `tools/list` | Repositories (name, description, update time); Enter opens the description locally |

This is "adding a service to a game via MCP Multipass": no provider-specific code, just discover -> authorize -> call tools.

- Select the mode with the Blueprint-editable `FeedMode` property or the launch argument `-mcpfeedmode=posts|repos` (`repositories` is also accepted). Default is `posts`.
- Override the target endpoint/profile with `-mcpnewsurl=<target>`, e.g.:

  ```bat
  UnrealSample.exe -mcpnewsurl=http://127.0.0.1:8791/mcp
  UnrealSample.exe -mcpfeedmode=repos
  UnrealSample.exe -mcpfeedmode=repos -mcpnewsurl=http://127.0.0.1:8791/mcp
  ```

- In `Repositories` mode the actor uses the plugin's `github` profile by default (`https://api.githubcopilot.com/mcp/`, OAuth 2.1 + PKCE with the pre-registered client from `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`). `-mcpnewsurl=` still overrides the endpoint; setting the actor's `NewsUrl` property to a non-default value also overrides it.
- Repository tool discovery is dynamic: after `tools/list`, the actor picks the first present candidate and never assumes a specific tool exists. If none is available, the status line reports `Feed failed: No repository listing tool found (looked for ...)`.
- Repository field mapping is flexible: the result may be a JSON array or an object wrapping one (`repositories`, `repos`, `items`, `results`, `result`, `data`); the title comes from `name` or `full_name`, the description from `description` (shown as both summary and reading view), and the date from `updated_at` or `pushed_at` when present.
- If the server requires OAuth (GitHub, Notion, etc.), the authorization URL is logged and, by default, opened in the system browser; tokens are stored in the encrypted vault and reused on the next launch.

### Live GitHub repositories

1. Register/use a GitHub OAuth App whose callback allows the loopback redirect; set its credentials in the environment of the machine running the game (never commit them, never ship them inside the package):

   ```bat
   set GITHUB_CLIENT_ID=...
   set GITHUB_CLIENT_SECRET=...
   ```

2. Launch the game (editor, `-game`, or packaged exe) in repositories mode:

   ```bat
   UnrealSample.exe -mcpfeedmode=repos
   ```

3. The first launch logs and opens the GitHub authorization URL. Consent happens in the browser (human-in-the-loop); the loopback callback completes the PKCE exchange, tokens are stored in the encrypted vault, and the feed lists the user's repositories. Later launches reuse the vault tokens.

For the packaged build, those environment variables must be set on the machine before launching `UnrealSample.exe` (or via Windows environment variables / a launcher script kept outside the package). Do not bake credentials into the packaged files or repository.

### Playing it

1. Posts mode: start the MCP server (local custom server shown; any server exposing `posts_list`/`posts_get` works):

   ```bash
   PORT=8786 node examples/custom-mcp-server/src/server.ts
   ```

   Repositories mode: set `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` (see above) and launch with `-mcpfeedmode=repos`; no local server is needed unless you override `-mcpnewsurl=`.

2. Run the game (PIE in the editor, `UnrealSample.exe -game`, or the packaged build). The HUD shows `MCP NEWS FEED` (or `MCP NEWS FEED - REPOSITORIES`), the connection status, and the feed list.
3. Keys (both modes):
   - `Up` / `Down` - select an entry
   - `Enter` - posts: open the selected post (loads its body via `posts_get`) or go back; repositories: open the selected repository's description locally or go back
   - `Backspace` - go back to the feed list
   - `R` - refresh the feed (`posts_list` or the discovered repository listing tool)

The HUD polls key state from the player controller, so it needs no input assets or UMG widgets (UMG via C++ was judged disproportionate for a demo feed).

### Blueprint API (`AMcpNewsFeedActor`)

| Function | Effect |
| --- | --- |
| `Connect` | Resolve the target/profile, reuse vault tokens or run OAuth 2.1 + PKCE, connect; on success loads the feed for the current `FeedMode` |
| `RefreshFeed` | Posts: call `posts_list`; Repositories: discover the listing tool via `tools/list` and call it; replace the entries |
| `OpenPost(Index)` / `OpenSelectedPost` | Posts: call `posts_get` and expose the body; Repositories: open the entry's description locally |
| `Disconnect` | End the MCP session |

Delegates: `OnConnectCompleted`, `OnFeedUpdated`, `OnPostOpened` (all `bSuccess` + message). Read accessors: `GetPost`, `GetPostCount`, `GetSelectedIndex`, `GetOpenedPost`, `GetStatusText`, `GetFeedMode`. Set `FeedMode` (`Posts` default, or `Repositories`), `NewsUrl`, `ConnectionId`, `bAutoConnectOnBeginPlay`, `bAutoFetchFeedOnConnect`, `bOpenBrowserOnAuthorize` as properties. Auto-connect is skipped when `-mcpsmoketest=` is present so the smoke test drives its own connections.

## Headless smoke test

The sample module has an optional smoke test (`-mcpsmoketest=<target>`): after engine init it runs Connect -> ListTools -> CallTool("echo") on a background thread, logs `MCP SMOKE TEST PASS/FAIL`, and exits.

No-auth server (local custom MCP server on 8786):

```bash
PORT=8786 node examples/custom-mcp-server/src/server.ts
"X:/UnrealEngine-5.9.0-preview-1/Engine/Binaries/Win64/UnrealEditor.exe" "X:/MCP-Multipass/examples/unreal-sample/UnrealSample.uproject" -game -nullrhi -nosound -stdout -unattended -log -mcpsmoketest=http://127.0.0.1:8786/mcp
```

Expected on UE 5.9 with the current custom server (9 tools):

```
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

`-mcpautoapprove` performs the authorization GET locally so the 302 redirect hits the loopback callback; with a client id the smoke test also verifies `Refresh()` and encrypted vault reuse from a fresh `FMcpMultipass` instance. The smoke test uses a scratch vault under `Saved/McpSmokeTest/` (gitignored) and deletes it before each run.

## Packaging notes (T5)

The plugin is now under `Plugins/MCPMultipass` and will be included in packaged builds. The in-game news feed (game mode + HUD + feed actor) ships with the game: the packaged exe shows the feed on the default map and honors `-mcpnewsurl=<url>` and `-mcpfeedmode=posts|repos`.

- Repositories mode in the packaged build uses the GitHub profile (`https://api.githubcopilot.com/mcp/`) with OAuth 2.1 + PKCE. The machine running the packaged exe must have `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` set in its environment before launch; never embed, commit, or ship those values in the package. Tokens are stored in the per-user encrypted vault (`~/.mcp-multipass/vault.json`), not in the package.

Still needed before packaging:

- Add a project-owned map under `Content/Maps/` (for example `Main.umap`) and point `GameDefaultMap` / `EditorStartupMap` in `Config/DefaultEngine.ini` at it. The current config points at `/Engine/Maps/Templates/Template_Default`, which is an engine template and not a game map (the feed works there too, but a project map makes the packaged game self-contained).
- Consider adding the feed URL to a settings UI or config file if judges should point the packaged build at a non-default server without command-line arguments.
- Choose a packaging command, for example:
  `"X:\UnrealEngine-5.9.0-preview-1\Engine\Build\BatchFiles\RunUAT.bat" BuildCookRun -project="X:\MCP-Multipass\examples\unreal-sample\UnrealSample.uproject" -noP4 -platform=Win64 -clientconfig=Shipping -cook -stage -pak -archive -archivedirectory="X:\MCP-Multipass\examples\unreal-sample\Build\Windows"`
- Expected output: a standalone Windows build under the archive directory (for example `Build/Windows/Windows/UnrealSample.exe`), which should run without the editor installed.
- For S6's in-game MCP-backed features (news/events feed, cloud save), extend `AMcpSampleActor` or add a game mode/UI using the plugin's toolsets; the current sample only demonstrates Connect/ListTools/CallTool/Disconnect.

## Notes

- Tokens are stored per connection id in the encrypted vault (`~/.mcp-multipass/vault.json`; key from `MCP_MULTIPASS_VAULT_KEY` or `~/.mcp-multipass/vault.key`).
- No secrets are stored in this repository.
- Verified on UE 5.9.0-preview-1: both targets build and link cleanly (including the news feed actor, HUD, and game mode); the headless `-game` smoke test passes against the local custom MCP server (9 tools, `echo -> hello from unreal`, plus the `MCP NEWS FEED` posts/post assertions); the repository discovery/mapping path passes against a stand-in MCP server exposing `list_repositories`; and the local OAuth fixture flow passes (OAuth 2.1 + PKCE via loopback, refresh, and vault reuse) against the auth-gated MCP server. Not re-verified on UE 5.9: the interactive editor/Blueprints flow, the rendered HUD with keyboard selection (Up/Down/Enter/Backspace/R) in a real GPU session, and live GitHub/Notion OAuth consent.
