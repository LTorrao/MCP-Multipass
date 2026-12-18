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

## Log

L1 — User's original request verbatim:
"I want the judges to get a feel of what it would be like to integrate a service or several services to a common website, a common app, and a common unreal game (also, a compiled and runnable game, not an unreal engine level that requires installing the engine to run (also, I prefer UE5.9, please). So, I need to improve the samples, please. Make the wepage feel like a common webpage (for instance, a blog, or a shop, etc); make the app feel like a common app (such as a todo list app, etc), and the game could be an Unreal Engine sample to which we would add services via our solution)"

L2 — Decisions: webpage skin "Blog (Notion CMS)"; C# app "WPF desktop GUI"; engine "(custom) X:\UnrealEngine-5.9.0-preview-1"; game delivery "Packaged zip + Release".

L3 — Native review stop: whole-range start (`11410db..HEAD`, 4,328 authored lines) returned `lens_context_budget_exceeded` at preflight; no authority created. Plan: per-commit review candidates once packaging settles.

L4 — Editor python run generated an Android file server SecurityToken in `DefaultEngine.ini`; removed in `e3a8859` (earlier commit `e9d0873` still carries it in history; not a real credential, left rather than force-pushing).

L5 — Packaging evidence: `RunUAT.bat BuildCookRun -platform=Win64 -clientconfig=Shipping -cook -build -stage -pak -archive` exit 0 (13m57s). Packaged `dist/unreal/Windows/UnrealSample.exe` ran with `-mcpsmoketest=` against a local probe server and issued 3 POSTs to `/mcp`, confirming the MCP client flow inside the Shipping build. Archive zipped (`.pdb` excluded) to `dist/MCP-Multipass-UnrealSample-Win64.zip` (378 MB); release notes in `dist/RELEASE_NOTES.md`. Release publishing not performed (owner decision).

L6 — Final verification: JS 51/51, C# SDK 8/8, WPF todo 5/5, web sample API 5/5 + smoke PASS. Merged `ODD` into `main`.
