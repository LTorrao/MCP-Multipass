# MCP Multipass — Samples revamp

Feature: make the three samples feel like common software (a blog website, a desktop todo app, a packaged Unreal game) so judges can feel what it is like to integrate services via MCP Multipass. Branch: `ODD`.

## Specs

S1 — Judges' feel.
"I want the judges to get a feel of what it would be like to integrate a service or several services to a common website, a common app, and a common unreal game"

S2 — Compiled game.
"a compiled and runnable game, not an unreal engine level that requires installing the engine to run"

S3 — Engine version.
"I prefer UE5.9, please" — engine located at `X:\UnrealEngine-5.9.0-preview-1` (preview build).

S4 — Webpage.
"Make the wepage feel like a common webpage (for instance, a blog, or a shop, etc)" — chosen skin: **Blog** with Notion as CMS. Offline-deterministic `posts` toolset on the local custom MCP server as the default CMS; Notion sync is the live-provider proof. Current connection controls become an "Integrations" page. Reader feedback files to GitHub issues via the pre-registered OAuth App.

S5 — Desktop app.
"make the app feel like a common app (such as a todo list app, etc)" — chosen shape: **WPF desktop todo app**. Task sync over MCP via a `tasks` toolset on the local custom MCP server (offline default) with optional Notion database as cloud store. Console sample remains the minimal CLI proof.

S6 — Game.
"the game could be an Unreal Engine sample to which we would add services via our solution" — plugin must package into the game (move into project `Plugins/`); in-game MCP-backed features (news/events feed, cloud save); delivered as a **packaged Windows zip attached to a GitHub Release**. Publishing the release is an explicit user decision.

## Tasks

T1 | S4, S5 | inline | Add `posts` and `tasks` toolsets to the local custom MCP server (test-first) | commit: e7cca6a
T2 | S4 | worker | Blog skin for the TypeScript web sample: site UI, Integrations page, posts-over-MCP CMS (local + Notion sync), GitHub feedback | commit: 59a7a25
T3 | S5 | worker | WPF todo desktop app (`examples/dotnet-wpf-todo`) with MCP task sync | commit: 0576dde
T4 | S3, S6 | worker | Verify `MCPMultipass` plugin on UE 5.9.0-preview-1; restructure for packaging; headless smoke | commit: 9e12b98
T5 | S2, S6 | worker | In-game MCP news feed HUD (posts_list/posts_get) + project Main map; package Windows zip of the game; prepare GitHub Release assets (publish only on explicit user go) | commit: 7fbf36f, e9d0873, e3a8859; zip + notes in `dist/` (gitignored)
T6 | S2 | worker | Zero-config samples: web blog and WPF todo auto-start the bundled local MCP server when the default localhost URL is unreachable | commit: fbbed6f
T7 | S2, S6 | worker | Standalone UE release zip: bundle self-contained local MCP server exe, game auto-spawns it for the default local URL, repackage zip | commit: ef093c8; zip 263,192,794 bytes
T8 | S1, S2, S6 | worker | Unreal polish: real mannequin character (SKM_Manny_Simple + ABP_Unarmed) and one colored text-labeled box per feed entry (repo or post), rebuilt on feed update | commit: pending; builds + smokes PASS

## Log

L1 — User's original request verbatim:
"I want the judges to get a feel of what it would be like to integrate a service or several services to a common website, a common app, and a common unreal game (also, a compiled and runnable game, not an unreal engine level that requires installing the engine to run (also, I prefer UE5.9, please). So, I need to improve the samples, please. Make the wepage feel like a common webpage (for instance, a blog, or a shop, etc); make the app feel like a common app (such as a todo list app, etc), and the game could be an Unreal Engine sample to which we would add services via our solution)"

L2 — Decisions: webpage skin "Blog (Notion CMS)"; C# app "WPF desktop GUI"; engine "(custom) X:\UnrealEngine-5.9.0-preview-1"; game delivery "Packaged zip + Release".

L3 — Native review stop: whole-range start (`11410db..HEAD`, 4,328 authored lines) returned `lens_context_budget_exceeded` at preflight; no authority created. Plan: per-commit review candidates once packaging settles.

L4 — Editor python run generated an Android file server SecurityToken in `DefaultEngine.ini`; removed in `e3a8859` (earlier commit `e9d0873` still carries it in history; not a real credential, left rather than force-pushing).

L5 — Packaging evidence: `RunUAT.bat BuildCookRun -platform=Win64 -clientconfig=Shipping -cook -build -stage -pak -archive` exit 0 (13m57s). Packaged `dist/unreal/Windows/UnrealSample.exe` ran with `-mcpsmoketest=` against a local probe server and issued 3 POSTs to `/mcp`, confirming the MCP client flow inside the Shipping build. Archive zipped (`.pdb` excluded) to `dist/MCP-Multipass-UnrealSample-Win64.zip` (378 MB); release notes in `dist/RELEASE_NOTES.md`. Release publishing not performed (owner decision).

L6 — Final verification: JS 51/51, C# SDK 8/8, WPF todo 5/5, web sample API 5/5 + smoke PASS. Merged `ODD` into `main`.

L7 — User follow-up (repos feed over real GitHub MCP): implemented as `43702bf feat(unreal-sample): repositories feed mode over GitHub MCP profile` — `FeedMode` Posts/Repositories (`-mcpfeedmode=repos`), GitHub profile OAuth, repo-listing tool discovered from `tools/list`, flexible field mapping; live GitHub consent remains a human step.

L8 — User verbatim:
"I am not sure. I need the judges to be able to run our demos/samples. Having to open a server or adding .env values seems cumbersome and inpractical"
Decision: zero-config default for judges — samples auto-start the bundled local custom MCP server when the default localhost URL is not answering; UE release zip bundles a self-contained server exe that the game spawns. Live GitHub/Notion connections stay presenter-only (demo video), never a judge requirement.

L9 — User follow-up (make the game list GitHub repositories by default, judges see real MCP capabilities): GitHub's remote MCP server does not support dynamic client registration, so the authorization-code flow (which needs a client secret) cannot ship. Implemented OAuth 2.0 Device Authorization Grant (RFC 8628) with a public OAuth App client ID (no secret) in the plugin and made `Repositories` the default game feed; client ID precedence `-mcpclientid=` > `[McpMultipass] GithubClientId` in `Config/DefaultGame.ini` > `GITHUB_CLIENT_ID`; no client ID falls back to the local posts feed with a HUD notice. Live-verified on UE 5.9: device authorization at `github.com/login/device`, token stored in the encrypted vault, connection to `https://api.githubcopilot.com/mcp/`; the hosted server exposes `search_repositories` + `get_me` (not `list_repositories`), so repo loading calls `get_me` for the login then `search_repositories` with `query=user:<login>` and loaded 30 repositories; next launch reused the vault token and skipped the device flow. Offline device-flow fixture (`examples/unreal-sample/scripts/device-flow-fixture.mjs`) covers pending -> slow_down -> success; posts auto-spawn smoke and repo stand-in smoke still pass. Public client ID `Ov23li5CgFAjcmhmVZXf` is committed in `DefaultGame.ini` (public identifier, never a secret). Shipping zip rebuilt (267 MB) with GitHub repos as the default.

L10 — User follow-up (light Unreal sample behind the GitHub feed layer): added a code-built playable showcase scene behind the MCP HUD. New `AMcpShowcaseCharacter` (capsule + engine cube visual, spring-arm third-person camera, WASD relative to yaw, mouse look, Space jump via legacy bindings in `Config/DefaultInput.ini`) and `AMcpShowcaseEnvironment` (scaled-cube floor, 29 physics-enabled colored cubes, sun + 3 point lights, built at BeginPlay, nullrhi-guarded). `McpSampleGameMode` now sets `DefaultPawnClass`, spawns the environment idempotently, possesses a pawn when the map has no PlayerStart, and uses game-only mouse capture; `McpNewsFeedActor`/`McpNewsFeedHUD` spawn unchanged and HUD keys Up/Down/Enter/Backspace/R keep working alongside movement keys. `DefaultGame.ini` adds `+DirectoriesToAlwaysCook=(Path="/Engine/BasicShapes")` so the packaged build includes the engine shapes. Editor + game builds exit 0; headless posts smoke PASS. Visual/input verification happens in the packaged GPU run.

L11 — User approved publishing the release ("perfect, please do it"). Tagged `v0.1.0` on `473fcb3`, pushed tag, published GitHub Release `https://github.com/LTorrao/MCP-Multipass/releases/tag/v0.1.0` with `MCP-Multipass-UnrealSample-Win64.zip` (267,324,287 bytes, asset state uploaded) and `dist/RELEASE_NOTES.md` as body. README and `examples/unreal-sample/README.md` now link the release download.

L12 — User follow-up (T8 polish): character should be the real default mannequin pawn, not a cube; each colored box should represent one GitHub repository with the repo name floating above it. Worker copied the minimal engine Third Person mannequin assets into `examples/unreal-sample/Content/Characters/Mannequins` (47 uassets: SKM_Manny_Simple/Quinn, skeleton, materials, textures, rigs, ABP_Unarmed + BS_Idle_Walk_Run + idle/walk/jog/jump anims), added `+DirectoriesToAlwaysCook=(Path="/Game/Characters/Mannequins")`, and rewired `AMcpShowcaseCharacter` to the mannequin + anim blueprint (spring-arm camera and WASD/mouse/Space kept). `AMcpShowcaseEnvironment` now builds one static colored cube per feed entry in a grid with a `UTextRenderComponent` label above each box, rebuilt from `OnFeedUpdated` (connect/device-flow/refresh), 100-entry cap, posts mode labels post titles. Verified: editor + game builds exit 0; posts smoke PASS (`MCP SHOWCASE: built 0 labeled boxes`); repo stand-in smoke 5 repos -> `MCP SHOWCASE: built 5 labeled boxes`; no missing-asset errors for mannequin assets. Shipping zip repackaged: 278,086,229 bytes. Visual check pending user GPU run.

L13 — User approved publishing the T8 polish as a new release ("Perfect. As new release, please."). Tagged `v0.1.1` on `0f3ebf5`, published release with the new zip (278,086,229 bytes) and updated `dist/RELEASE_NOTES.md`; README links moved to v0.1.1.

L14 — User follow-up (T9 polish): allow directional keys for movement too, and make the HUD text font considerably smaller. `Config/DefaultInput.ini` adds Up/Down to MoveForward and Left/Right to MoveRight; because arrows now move the character, HUD list selection moved from Up/Down to PageUp/PageDown (`McpNewsFeedHUD.cpp`, hint text updated). All HUD draw scales reduced ~35% (title 0.95, status 0.65, list items 0.72, summaries 0.6, reading view 0.85/0.65, device-flow prompt 0.8/0.85/1.15) with matching line-advance reductions. Editor + game builds exit 0; posts smoke PASS (`MCP SHOWCASE: built 0 labeled boxes`, `MCP SMOKE TEST PASS`). README + RELEASE_NOTES controls updated. Shipping zip repackaged.

L15 — User follow-ups (T10): (a) only 30 repositories shown — GitHub `search_repositories` returns 30 per page by default; `LoadRepositoriesFeed` now sends `per_page: 100`. (b) Keep the feed list inside the HUD window, scrollable with PageUp/PageDown: `McpNewsFeedHUD.cpp` estimates per-entry heights, renders only the slice that fits between list top and the hint line, keeps the selected entry visible, and shows `(N shown of M)` in the footer. (c) Character can push the colored boxes and labels follow them: new `AMcpLabeledBox` actor (root = movable `UStaticMeshComponent` with `BlockAll` collision and `SetSimulatePhysics(true)`, child `UTextRenderComponent` label attached to the root so it moves with the box); `AMcpShowcaseEnvironment` spawns one per entry via deferred spawn (scale applied before finishing), compensates label height for actor scale, and destroys them in `ClearLabeledScene`. Editor + game builds exit 0; headless posts smoke PASS. README + RELEASE_NOTES updated. Shipping zip repackaged.

L16 — Release v0.1.2 published on user go: README and examples/unreal-sample/README links updated to v0.1.2 (b4bc86f), tag v0.1.2 on b4bc86f, asset `MCP-Multipass-UnrealSample-Win64.zip` (278,088,389 bytes) from `dist/RELEASE_NOTES.md`. https://github.com/LTorrao/MCP-Multipass/releases/tag/v0.1.2

L17 — User follow-up (WPF GitHub sign-in): added GitHub device-flow sign-in (RFC 8628, public OAuth App client id, no client secret, no loopback callback) to the WPF todo sample. New `GitHubSignInService.cs` (non-UI, stores tokens in the same encrypted app vault) and an Integrations-panel **Sign in with GitHub** card (`MainWindow.xaml`/`.xaml.cs`) that shows the user code, opens `github.com/login/device`, polls until approved, and reuses a stored token on next launch. Tests: offline fake HTTP server covering pending -> approved polling, vault storage, and token reuse; WPF todo suite 8/8 PASS; `dotnet build` 0 warnings/0 errors. README updated.

L18 — User follow-up (WPF becomes a GitHub repo viewer): left side renamed to **My Repos** ("Local repo list, sign in with GitHub in the Integrations panel"); the add-task fields and task list were replaced by a GitHub repository list (full name, description, language, stars, private flag, Refresh button, repo count in status bar). New non-UI `GitHubReposService.cs` reads the device-flow token from the app vault and calls `GET https://api.github.com/user/repos?per_page=100&sort=updated` with a Bearer header. Sign-in loads repos automatically; sign-out clears the list and token. Window title now "Multipass Repos". Tests: offline fake HTTP server covering repo mapping, Bearer header, and unsigned failure; WPF suite 9/9 PASS; build 0 warnings/0 errors. README updated.

L19 — User follow-up (game sample GitHub sign-in/sign-out button): added a HUD **Sign in with GitHub / Sign out of GitHub** button (top-right of the overlay in Repositories mode, toggled with `G` since the mouse is captured for camera look; shows "Signing in..." / "Waiting for GitHub authorization..." while busy). New `AMcpNewsFeedActor::SignOut()` disconnects, deletes the stored vault token via `GetVault().DeleteTokens`, clears the feed and status, and broadcasts `OnFeedUpdated`; new `IsSignedIn()` accessor. Sign-in reuses `Connect()` (stored token or device flow). HUD footer hint shows the current `G: sign in/sign out` action; README controls/API updated. Smoke test adds a sign-out assertion (device-flow run logs `MCP SIGN OUT: stored vault token removed`). Verified: editor + game targets build exit 0; posts smoke PASS; device-flow fixture smoke PASS (after starting the fixture with a valid temp log path — `/tmp` does not exist in this shell). Not committed.

L20 — User follow-up (button size + key): doubled the button label scale (0.65 -> 1.3) and resized the box (400x60); added the hint line "(SPACE BAR to LogInLogout)" under the label; the toggle now triggers on Space (G kept as alternate; Space also jumps the character). Footer hint reads `SPACE: log in/log out`. Editor + game builds exit 0; Shipping repackaged and archived to `dist/unreal/Windows` (new strings verified in the Shipping exe).

L21 — User approved committing and releasing ("go"). Committed `e211f19 feat(unreal-sample): GitHub sign-in/sign-out HUD button` (7 files, +150/-8; editor-regenerated Android File Server SecurityToken block in `Config/DefaultEngine.ini` reverted again before committing) and `d3085b2 docs: point Unreal sample release links to v0.1.4`. Zip rebuilt from `dist/unreal/Windows` without .pdb (273,988,268 bytes). `v0.1.3` was already taken by the web sample release, so the game release is **v0.1.4**: tag pushed, release published at https://github.com/LTorrao/MCP-Multipass/releases/tag/v0.1.4 with the zip asset and updated `dist/RELEASE_NOTES.md`; `main` fast-forwarded and both branches pushed.

L22 — User follow-ups (HUD text sizing round 2): button label doubled again (1.3 -> 2.6, box 640x92, hint 0.8); all non-list HUD text (title, status, notices, device-flow prompt, opened-post view, empty-feed message, footer) made uniform at 0.8 then doubled to 1.6 with doubled line spacing; repo list sizes untouched. Editor + game builds exit 0; Shipping repackaged and archived to `dist/unreal/Windows` after each round. `DefaultEngine.ini` Android File Server SecurityToken block reverted again after editor runs.

L23 — User follow-up (one-click Windows downloads for judges): verbatim request:
"OK. So, currently, I can test the 3 Windows examples (webapp, WPF and unreal) by using this three one line commands \"node examples\\web-sample\\src\\server.ts\r\n\r\ndotnet run --project examples/dotnet-wpf-todo\r\n\r\ndist\\unreal\\Windows\\UnrealSample.exe\" but now I want to make it so that any hackaton judge on windows can download and run with one click the three exaples. Can you make it as simple as so?"
Work: added `scripts/standalone-wpf-sample/` (single-file self-contained `WpfRepos.exe`, zipped to `dist/MCP-Multipass-WpfRepos-Win64.zip`, smoke `check.ps1` window-title PASS) and `scripts/standalone-windows-samples/` (assembles the three packages plus `Start-All-Samples.bat` / per-sample `.bat` launchers into `dist/MCP-Multipass-Windows-Samples.zip`). README gained a "Windows one-click downloads (judges)" table; WPF/Unreal sample READMEs and root links updated.

L24 — Release v0.2.0 published: tag `v0.2.0` on `22bfa0d` (`feat(samples): one-click Windows packages for web, WPF and Unreal samples`), release https://github.com/LTorrao/MCP-Multipass/releases/tag/v0.2.0 with assets `MCP-Multipass-Windows-Samples.zip` (402,030,112 bytes; includes `Start-All-Samples.bat`, per-sample launchers, no .pdb), `MCP-Multipass-WebSample-Win64.zip` (70,783,943), `MCP-Multipass-WpfRepos-Win64.zip` (57,215,796), `MCP-Multipass-UnrealSample-Win64.zip` (273,988,670). WPF package smoke `check.ps1` PASS (window `Multipass Repos`). `main` fast-forwarded to `22bfa0d`.
