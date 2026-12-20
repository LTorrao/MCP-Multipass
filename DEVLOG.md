# DEVLOG

## 2026-12-16

### Project start

- Started the MCP Multipass ODD project on feature branch `feature/mvp-sprint`.
- Opened ODD tracking in `odd/tasks/mvp-sprint.md` (specs S1–S8, tasks T1–T10).
- Phase 0 documentation set created: `docs/ARCHITECTURE.md`, `docs/SPECIFICATION.md`, `docs/SECURITY_MODEL.md`, `docs/CAPABILITY_SCHEMA.md`, `AGENTS.md`, `DEVLOG.md`.

### README rewritten as crisp project brief

- `README.md` rewritten as the authoritative starting brief (S2): duplicate feasibility table removed, voice normalized, sprint scope/deadline/targets/technical decisions added.

### Decisions (S1–S8) summarized

| Spec | Decision |
|---|---|
| S1 | Deliverable: working MVP demo + public repo (video + repo). Deadline Sun Dec 20, 2026 11:59 PM PST; internal ready-by Sat Dec 19, 2026 12:00 PM PST (one day buffer). |
| S2 | `README.md` is the authoritative starting prompt, rewritten as a crisp project brief. |
| S3 | Six MVP criteria accepted as written; criterion 6 (connect a compatible MCP server by URL, no provider-specific code) validates the core premise. |
| S4 | Scope: MVP with exactly three sample projects — TypeScript web app, C# app, Unreal C++ game. Native SDK per language with the recommended split: TypeScript reference SDK (full six criteria), C# SDK (core subset), C++ Unreal plugin (minimal subset). "Compatible MCP server" defined over Streamable HTTP with no auth, discoverable OAuth, or a pre-registered client. |
| S5 | Interoperability targets: GitHub (GitHub OAuth App, pre-registered client) and Notion (MCP-native), plus a local custom MCP server for deterministic tests. |
| S6 | Monorepo as proposed (`packages/*`, `examples/*`, `tests/*`). |
| S7 | Environment observed: Node v24.15.0 / npm 11.12.1; .NET SDK 9.0.320 and 10.0.403; Unreal Engine 5.7; Python 3.14.4; git 2.52.0. No standalone `g++`, `cl`, or `cmake` on PATH — verify the Unreal C++ build path. |
| S8 | User can create app registrations and grant consent in a browser now (interactive OAuth steps unblocked). |

### Sprint plan (by Sat Dec 19, 12:00 PM PST)

| Task | Spec | Scope |
|---|---|---|
| T1 | S2 | Phase 0 docs (this set). |
| T2 | S3, S4 | TypeScript reference SDK packages: `core`, `mcp-client`, `oauth`, `discovery`, `token-vault`, `sdk-js`. |
| T3 | S3, S5 | Local custom MCP server + local OAuth test fallback for deterministic tests. |
| T4 | S3, S4, S5 | TypeScript web sample proving all six criteria against GitHub, Notion, and the custom server. |
| T5 | S5, S8 | Verify GitHub and Notion MCP endpoints/auth; guide OAuth App registration and consent. |
| T6 | S4 | C# SDK (core subset) + C# sample app. |
| T7 | S4 | C++ Unreal plugin (minimal subset) + Unreal C++ sample game. |
| T8 | S3, S4 | Tests: unit, integration, conformance, interoperability, security. |
| T9 | S1, S2 | README run instructions and final docs. |
| T10 | S1 | Record demo video; verify submission-ready state by Sat Dec 19 12:00 PST. |

Out of sprint scope: React/Vue/Angular components, hosted service registry, full OIDC federation, production UCS implementation, broader Python/C++/.NET/mobile SDKs.

### Presenter rehearsal recorder and submission-ready verification

- `scripts/demo-video/record.ts` generates a deterministic, offline narrated rehearsal video (`demo.mp4`, `demo.srt`, `narration.md` under gitignored `scripts/demo-video/out/`) using the local custom MCP server, the OAuth test fixture, headless Chromium and PowerShell speech synthesis. Documented in `REHEARSAL.md`.
- Live presentation shot list and narration: `docs/DEMO_SCRIPT.md`; the live presentation itself remains a human step.
- Submission-ready checks re-run: `node tests/scripts/run-all.ts` 50/50 pass (unit 32, integration 3, conformance 5, security 8, interop 2); C# SDK runner 8/8 pass.
- GitHub and Notion live OAuth flows verified end-to-end (token stored/refreshable, tools listed and called); loopback callback wait raised to 10 minutes (`59fd695`).

## 2026-12-18 — Four-box home grid, site logo, Gmail/Mastodon/Notion de-boxed

- The home service grid is now 4x1: **Top 3 papers on Hugging Face**, **Your GitHub repositories**, **Trending topics on Bluesky** and **Recent Stack Overflow activity**. The Gmail, Mastodon and Notion home boxes were removed; those presets are connected from the Integrations page instead, and the `/mail/:id` and `/status/:id` pages still render.
- Added the neon Multipass ID-card art as the site logo next to the page title and as the favicon (`public/icon.png`, served at `/icon.png`, embedded in the standalone build via the existing public-asset collection).
- Grid styling polished: 4 equal columns (2 under 1100px, 1 under 640px), rounded boxes with soft shadows, centered header at 1360px.
- Tests updated: home-page tests assert exactly four service sections and the logo/favicon; Gmail/Mastodon tests now cover message/post pages, disconnect and rejected-token clearing without home boxes (web suite 33/33).

## 2026-12-18 — Papers trimmed to top 3; GitHub box retitled

- The Hugging Face box now shows the top 3 daily papers (`HUGGINGFACE_PAPERS_LIMIT = 3`); the box heading reads "Top 3 papers on Hugging Face".
- The GitHub box heading now says what it lists: "Your 10 most recent GitHub projects".

## 2026-12-18 — Notion home box and a five-column service grid

- Added a fifth home box, "Your recent Notion projects" (`src/notion.ts`): sign in / sign out from the page against the official hosted Notion MCP server (`https://mcp.notion.com/mcp`), listing the user's 10 most recent projects with `notion-list-pages {source: "recent", limit: 10}`. Chosen over date-sorted `notion-search` because last-edited sorting needs a Business/Enterprise plan; the recent list works on every plan. Probed live: 401 unauthenticated, full RFC 9728/8414 metadata, DCR at `/register`.
- Widened the home page: the grid container now spans up to 1360px (the article column stays 720px) and the box font is smaller (0.85rem base, smaller headings). Grid breakpoints: 5 columns >1280px, 3 >900px, 2 >640px, 1 below.
- Notion box follows the GitHub/Stack Overflow pattern: stable connection id `notion`, silent vault reconnect, `NOTION_MCP_URL` override documented in the env template, sample README, root README and the standalone packaging notes.

## 2026-12-18

### Samples revamp (branch `ODD`, feature doc `odd/tasks/samples-revamp.md`)

| Slice | Commit | Outcome |
|---|---|---|
| T1 | `e7cca6a` | Custom MCP server gains `posts_list`, `posts_get` (3 seeded posts) and `tasks_list/create/update/delete` (in-memory, validation). |
| T2 | `59a7a25` | Web sample becomes a server-rendered blog: home, post pages (safe minimal markdown), feedback page, `/integrations` panel. Posts over MCP (`posts_list`) with local default and Notion adapter; feedback files GitHub issues; all `/api/...` endpoints preserved. |
| T3 | `0576dde` | New `examples/dotnet-wpf-todo`: WPF todo app with local JSON store, Integrations panel and `tasks_*` sync over MCP Multipass. |
| T4 | `9e12b98` | `MCPMultipass` plugin moved into `examples/unreal-sample/Plugins/`; project retargeted to UE 5.9.0-preview-1; editor + game builds and headless smoke green. |
| T5 | `7fbf36f`, `e9d0873` | In-game MCP news feed (`AMcpNewsFeedActor` + canvas HUD, `-mcpnewsurl=`, `posts_list`/`posts_get` smoke assertions) and project-owned `Main.umap` as default map. |

- Packaging: `RunUAT.bat BuildCookRun` (Win64 Shipping, cook + build + stage + pak + archive) exit 0 in 13m57s; packaged `UnrealSample.exe` verified to execute the MCP client flow (POSTs to `/mcp`) against a local probe server. Archive zipped to `dist/MCP-Multipass-UnrealSample-Win64.zip` (378 MB, `.pdb` excluded); release notes drafted in `dist/RELEASE_NOTES.md`. Publishing the GitHub Release awaits explicit owner approval.
- Docs updated to UE 5.9 and the in-project plugin layout (`dfc722f`).
- Native review: whole-range start (`11410db..HEAD`) stopped at preflight with `lens_context_budget_exceeded` (no authority created); per-commit review candidates remain available for later.
- Final verification: JS suite 51/51 (unit 32, integration 4, conformance 5, security 8, interop 2), C# SDK 8/8, WPF todo 5/5, web sample API 5/5 and smoke PASS.

### Zero-config judge experience and standalone game zip (T6, T7)

- Web blog and WPF todo now auto-start the bundled local MCP server when the default `http://127.0.0.1:8786/mcp` is not answering; an already-running server is reused, non-default URLs never spawn.
- Unreal release zip is standalone: `scripts/standalone-mcp-server` builds a self-contained `mcp-server.exe` (esbuild bundle + Node SEA) from the custom server; the game spawns it for the default local URL when nothing is listening, terminates it on exit, and falls back gracefully when missing. Reuse of a pre-started server verified. Zip rebuilt to 263 MB including `McpServer/mcp-server.exe`.
- Game repos mode (`-mcpfeedmode=repos`) connects to the GitHub MCP profile with OAuth and lists repositories; live consent is a presenter-only step.

### Service grid: Telegram and Stack Overflow home boxes

- Home hero retitled to "Daily things over MCP" with an intro listing Hugging Face, GitHub, Telegram and Stack Overflow; the four service boxes render in a 2x2 grid, each tinted with its service colour (Hugging Face yellow, GitHub dark, Telegram blue, Stack Overflow orange).
- New Telegram box: 10 most recent chats from the hosted Chatroost MCP server (`telegram-list-chats`), silent vault reconnect under stable connection id `telegram`, sign-in/sign-out from the page.
- New Stack Overflow box: 10 most recently active posts from the official hosted server (`so_search`, schema-aware arguments), stable connection id `stackoverflow`, sign-in/sign-out from the page.
- SDK: `Multipass.connect` in `packages/sdk-js` now synthesizes RFC 9728 protected-resource metadata and RFC 8414 authorization-server metadata from the resource URL origin when a server publishes no well-known metadata (the Stack Overflow pattern). Covered RED->GREEN by `packages/sdk-js/test/sdk-fallback.test.ts`; strict discovery primitives in `packages/discovery` are unchanged.
- Verification: web suite 33/33 (service-grid tests 5/5), SDK suite 5/5 (incl. fallback), repo run-all suites (unit, integration, conformance, security, interop) all green, web smoke PASS.

### Service grid: Bluesky trends box in a 4x1 row

- Telegram replaced by Bluesky: the home page shows the top 10 trending topics from the public hosted bluesky-mcp-server (`https://bluesky.caseyjhand.com/mcp`, tool `bsky_get_trending {limit:10}`), read anonymously like Hugging Face, so no sign-in is needed. `BLUESKY_MCP_URL` overrides the endpoint; connection id `bluesky`.
- The four service boxes (Hugging Face papers, GitHub repositories, Bluesky trends, Stack Overflow posts) now sit in a single 4x1 row (4 columns, 2 columns under 1100px, 1 under 640px); the Telegram tint became the Bluesky blue.
- `src/telegram.ts` removed; tests updated (service-grid 4/4, web suite 32/32) with `BLUESKY_MCP_URL` pinned to an unreachable local URL in the other suites for offline determinism.

### One-click Windows sample downloads (judges)

- New `scripts/standalone-wpf-sample/`: publishes `examples/dotnet-wpf-todo` as a single-file self-contained Windows x64 `WpfRepos.exe` (no .NET runtime/SDK needed), stages it with a `README.txt`, zips it to `dist/MCP-Multipass-WpfRepos-Win64.zip`, and includes `check.ps1` (launches the staged exe with an isolated `LOCALAPPDATA` and asserts the `Multipass Repos` window appears).
- New `scripts/standalone-windows-samples/`: assembles `dist/web-sample/`, `dist/wpf-sample/` and `dist/unreal/Windows/` into `dist/MCP-Multipass-Windows-Samples.zip` with `Start-All-Samples.bat`, per-sample launchers (`Start-WebSample.bat`, `Start-WpfRepos.bat`, `Start-UnrealSample.bat`) and a `README.txt`.
- Root `README.md` now has a "Windows one-click downloads (judges)" table listing the all-in-one bundle and the three individual zips; web, WPF and Unreal sample READMEs point to the packaged builds.

## 2026-12-19 — macOS Intel web sample: folder-mode package instead of SEA

- The `macOS web sample` workflow failed on the Intel runner (`macos-15-intel`) while Apple Silicon passed: `dyld: failed to set up thread local variables ... unsupported thread-local, larger than 4GB`. This is an upstream Node SEA bug on macOS x64 (`nodejs/node#62893`, `#59553`; Node skips SEA tests on x64 macOS and pnpm dropped its darwin-x64 SEA artifact), not our code; Node 22 on Intel fails the same way.
- On `darwin` + `x64` both standalone builds now skip SEA and package a folder instead: `server.cjs` + bundled `node-runtime` + bash `WebSample` launcher (and `WebSample.command`), plus `McpServer/mcp-server` launcher beside `mcp-server.cjs`; judges still install nothing. Apple Silicon and Windows keep the single-file SEA executable.
- `resolveLocalServerLaunch` in `examples/web-sample/src/local-mcp.ts` also checks next to `process.argv[1]`, so the opt-in bundled local MCP server is found in folder mode.
- Verified locally on Windows: web suite 33/33; normal SEA build + smoke PASS; forced folder mode (`WEB_SAMPLE_FORCE_NODE_FOLDER=1`, `MCP_SERVER_FORCE_NODE_FOLDER=1`) produces the layout and both bundles serve. macOS CI run 50493157523 success on both `macos-15` (arm64) and `macos-15-intel` (folder mode): build, smoke and release upload passed; release v0.2.0 now carries the working `-x64.zip` (43,311,664 B) and `-arm64.zip` (81,516,702 B).

## 2026-12-19 — Packaged WebSample bakes GitHub sign-in credentials (T9, L27)

- The standalone WebSample build now bakes the GitHub OAuth client id and client secret into the bundle at build time so the packaged exe's home page GitHub box works without runtime environment variables. New `examples/web-sample/src/baked-env.ts` exports an empty `BAKED_ENV` in dev; `src/server.ts` merges it as lowest precedence (`{ ...BAKED_ENV, ...fileEnv, ...process.env }`) so `.env.local` and runtime env still override.
- `scripts/standalone-web-sample/build.mjs` adds an esbuild plugin that replaces `baked-env.ts` with only non-empty `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` values. When either is absent from the build environment, the script falls back to `examples/web-sample/.env.local` using the same `parseEnvFile` semantics as `server.ts` (build env wins). The build logs only which keys were baked, never values.
- `.github/workflows/macos-web-sample.yml` passes `secrets.WEB_SAMPLE_GITHUB_CLIENT_ID` / `secrets.WEB_SAMPLE_GITHUB_CLIENT_SECRET` into the build step as `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` (GitHub Actions rejects secret names starting with `GITHUB_`). Unset secrets degrade gracefully.
- Verification: web suite 36/36 PASS (3 new `baked-env.test.ts` cases, RED before implementation); standalone build with fake `GITHUB_CLIENT_ID=test-client-id` / `GITHUB_CLIENT_SECRET=test-client-value` logged only the baked key names and the emitted `build/server.cjs` contained both fake values; normal fallback rebuild restored the real local package and logged both keys baked without printing values.
- Docs updated in `scripts/standalone-web-sample/README.md` (including the secret names and the note that a baked client credential is extractable from the distributed zip; acceptable for the hackathon demo, rotate after submission) and `examples/web-sample/README.md`.

## Web sample GitHub sign-in switched to the OAuth device flow (2026-12-19)

The TypeScript web sample's GitHub sign-in now uses the GitHub OAuth **device flow (RFC 8628)** with the public client id `Ov23li5CgFAjcmhmVZXf` — the same client, endpoints, headers, scopes (`repo read:user offline_access`) and polling semantics as the .NET sample and the Unreal plugin — instead of the authorization-code flow that required `GITHUB_CLIENT_ID` + `GITHUB_CLIENT_SECRET`.

- New `GET /github/signin` (and `/github/signin/:flowId`) routes: the server POSTs `https://github.com/login/device/code` (`Accept: application/json`, `client_id`, `scope`) and renders the user code with the `https://github.com/login/device` link, auto-refreshing every `interval` seconds. Each refresh POSTs `https://github.com/login/oauth/access_token` with `grant_type=urn:ietf:params:oauth:grant-type:device_code`: `authorization_pending` keeps waiting, `slow_down` adds 5s to the interval, `expired_token`/`access_denied` render error pages with a retry link, and success stores the token set in the vault under connection id `github` exactly as before (`ensureGithubConnection` and the hosted GitHub MCP endpoint work unchanged) before redirecting to `/`. Flow state is server-side in-memory keyed by an opaque flow id (single-user local app). The home page's GitHub box is always configured now; `GITHUB_CLIENT_ID` (trimmed, non-empty) overrides the public client id.
- T9's baked-credential machinery was removed: `src/baked-env.ts` and its merge in `src/server.ts`, the baked-env esbuild plugin and build-time dotenv fallback in `scripts/standalone-web-sample/build.mjs`, the `WEB_SAMPLE_GITHUB_CLIENT_ID`/`WEB_SAMPLE_GITHUB_CLIENT_SECRET` pass-through in `.github/workflows/macos-web-sample.yml`, and the `baked-env.test.ts` cases. No GitHub secret is built into or extractable from the packages anymore.
- Verification: web suite 40/40 PASS (7 new device-flow tests in `github-device-flow.test.ts`, RED before implementation, driven by a fake GitHub OAuth server and a fake GitHub MCP server — fully offline); the standalone build (`node scripts/standalone-web-sample/build.mjs`) succeeds with no GitHub env vars, its log no longer mentions baking credentials, and the emitted `build/server.cjs` contains `Ov23li5CgFAjcmhmVZXf` while no `GITHUB_CLIENT_SECRET` is required or present.
- Docs updated: `scripts/standalone-web-sample/README.md`, `examples/web-sample/README.md`, root `README.md` (judges sections) — device flow with the public client id only, judges enter the code at `https://github.com/login/device`, `GITHUB_CLIENT_ID` overrides; the credential-extractability/rotation notes were removed.

## macOS WebSample launcher: no manual quarantine/chmod workaround (2026-12-19)

`WebSample.command` now removes the download quarantine attribute from its own folder (`xattr -dr com.apple.quarantine .`) and restores `chmod +x ./WebSample` before `exec`, so judges can download, unzip and double-click without terminal workarounds. The package is still ad-hoc signed (not notarized); `README.txt` and the sample READMEs mention the one-time right-click → Open fallback if Finder warns.

## 2026-12-19 — Unreal showcase character: Quinn "judge" outfit (T11)

- The walkable pawn (`AMcpShowcaseCharacter`) now uses the Quinn mannequin (`SKM_Quinn_Simple`) instead of Manny, re-skinned to resemble the Multipass illustration lady: **orange hair, white t-shirt, grey trousers and white/grey trainers**. Built entirely from the existing Quinn assets — the two stock diffuse atlases were recolored with a luminance-preserving script (baked AO/shading kept), and two material instances (`MI_Quinn_Judge_01`/`MI_Quinn_Judge_02`) override only `Base Texture` on top of the stock `MI_Quinn_01`/`MI_Quinn_02` parents (original normal/MRA maps kept; `Paint Tint` set to white so the mannequin paint-sphere blend does not darken the new albedo). No downloaded/Fab/MetaHuman assets; textures stay 1024x1024.
- New reproducible pipeline in `examples/unreal-sample/Tools/` (see its README): `export_quinn_textures.py` (editor Python export of the stock diffuse PNGs), region masks (`quinn_regions_01/02.png`, derived from `SKM_Quinn_Simple` UV islands + 3D geometry), `recolor_quinn.py` (Pillow/numpy; orange hair, skin, white t-shirt incl. short sleeves on the upper arms, grey trousers, white trainers with dark grey soles), `import_quinn_judge.py` (imports textures, copies the stock import settings, creates the MIs) and `verify_quinn_judge.py`.
- `McpShowcaseCharacter.cpp` swaps the constructor asset refs to `SKM_Quinn_Simple` + both judge material slots (material 0/1), keeping `ABP_Unarmed`, movement, camera and the fallback warnings. `SKM_Quinn_Simple` has two material slots with separate diffuse atlases, hence two material instances (the task's single `MI_Quinn_Judge` split into `MI_Quinn_Judge_01` for slot 0 and `MI_Quinn_Judge_02` for slot 1).
- Verification: `verify_quinn_judge.py` was RED first (7 failures: missing textures/MIs, CDO still Manny with Manny materials) and GREEN after import + C++ change (`QUINN VERIFY PASS`: 1024x1024 textures, MI parents/diffuse/normal/MRA/Paint Tint, CDO mesh `SKM_Quinn_Simple`, slots `MI_Quinn_Judge_01`/`02`, anim `ABP_Unarmed`); editor build exit 0; headless `-game` smoke test against the local server: `MCP SMOKE TEST PASS: 9 tools; echo -> hello from unreal` with no `MCP SHOWCASE` asset warnings; packaged Shipping build (`RunUAT BuildCookRun`) exit 0 in 2m12s and the pak contains `SKM_Quinn_Simple`, `T_Quinn_Judge_01/02_D` (+.ubulk) and `MI_Quinn_Judge_01/02`; packaged exe smoke run exits 0 (shipping logs are compiled out, so PASS is evidenced by the editor run plus observed MCP connections).
- Archives rebuilt (`*.pdb` excluded): `dist/MCP-Multipass-UnrealSample-Win64.zip` 273,988,670 -> 273,819,255 bytes (new judge assets add <1 MB cooked; shipping exe shrank slightly more), all-in-one `dist/MCP-Multipass-Windows-Samples.zip` 402,032,478 -> 402,495,697 bytes. The UAT/editor runs re-inject the `AndroidFileServerRuntimeSettings` block into `Config/DefaultEngine.ini`; reverted again (keep it out of commits).

## 2026-12-19 — Unreal showcase character: high-detail CC0 Grab3D "Business Woman" Lady (T13)

- Replaced the low-poly Quaternius Lady (1,444 verts, rejected as too low-poly) with the CC0 Grab3D **Business Woman** rigged mesh (<https://grab3d.com/models/characters/business-woman/>; 361,500 tris, 24-bone rig, walk/run clips, 2048² textures; CC0 1.0, AI-assisted per Grab3D disclosure — attribution and source details in `examples/unreal-sample/THIRD_PARTY.md`). Raw FBX/textures stay out of the repo.
- New reproducible pipeline in `examples/unreal-sample/Tools/`: `export_lady_character.py` (Blender 4.5: writes `geom.npz`, decimates to 30,000 tris keeping rig/weights/UVs, adds procedural idle + simple jump clips, exports `SK_Lady.fbx` + armature-only `A_Lady_{Idle,Walk,Run,Jump}.fbx`), `recolor_lady_texture.py` (Pillow/numpy luminance-preserving region recolor: orange bob hair, white top/jacket+blouse, grey trousers, white trainer uppers with dark soles, skin kept; 1024² base color + normal), `import_lady_character.py` (imports `SK_Lady` + `SK_Lady_Skeleton` at ~170 cm with `import_uniform_scale = 1.0`, animations, textures, builds `M_Lady_Base` with base color + normal + roughness and assigns it), `verify_lady_character.py` (mesh/skeleton, bounds 170.2 cm × 97 cm, texture wiring, animation lengths, CDO wiring; `LADY VERIFY PASS`). The Quaternius assets and old flat-color material instances under `Content/Characters/Lady/` were removed (no orphan `.uasset` files); `McpShowcaseCharacter.cpp` now documents the Grab3D mesh and keeps the same `SK_Lady`/`A_Lady_*` asset names, single-node animation and `-90` yaw.
- Verification: `verify_lady_character.py` PASS; editor `-game -nullrhi` smoke against the local server: `MCP SMOKE TEST PASS: 9 tools; echo -> hello from unreal` with no unavailable-asset warnings; `RunUAT.bat BuildCookRun` Win64 Shipping exit 0 (`BUILD SUCCESSFUL`, 119 s); `UnrealPak -List` on `UnrealSample-Windows.utoc` was run (captured listing was truncated in the first 60 lines, which showed the Mannequins entries; a targeted `Characters/Lady` grep was not re-run, so the cooked Lady entries are not independently confirmed in the final log); packaged `UnrealSample.exe -nullrhi -nosound -stdout -unattended -log -mcpsmoketest=...` exits 0 (Shipping logs are compiled out, so the log file is 0 bytes). In-game window screenshot attempt saved to `C:\Users\luis\AppData\Local\Temp\gp9BEOFM\gaAZXhTn\lady-game-t13.png` (window renders HUD over a dark 3D frame under this host, so it is not conclusive visual evidence); a Blender preview render was saved alongside the scratch textures.
- Archives rebuilt (`*.pdb` excluded): `dist/MCP-Multipass-UnrealSample-Win64.zip` 274,550,009 -> 276,650,877 bytes (+2,100,868 B, ~2.0 MiB); `node scripts/standalone-windows-samples/build.mjs` rebuilt `dist/MCP-Multipass-Windows-Samples.zip` 402,557,055 -> 404,657,923 bytes (+2,100,868 B). `Config/DefaultEngine.ini` had no `AndroidFileServerRuntimeSettings` injection after the UAT run.
- Docs updated: `examples/unreal-sample/README.md` (character description, source URL + CC0 attribution, packaging notes), `examples/unreal-sample/Tools/README.md` (Lady + Quinn pipelines), new `examples/unreal-sample/THIRD_PARTY.md`, this entry.

## 2026-12-19 — Revert T13 Lady to Quinn showcase character (L36)

- The Grab3D Business Woman `SK_Lady` pawn rendered invisible in the packaged game; reverted the showcase character to the T11 Quinn mannequin with judge material instances (`SKM_Quinn_Simple`, `MI_Quinn_Judge_01/02`) by restoring `McpShowcaseCharacter.cpp/.h`, `Config/DefaultGame.ini`, `README.md`, `Tools/README.md` and `verify_quinn_judge.py` to the pre-T13 state and deleting `Content/Characters/Lady/`, the Lady pipeline scripts and `THIRD_PARTY.md`.
- Rebuilt the Win64 Shipping package and refreshed `dist/MCP-Multipass-UnrealSample-Win64.zip` and `dist/MCP-Multipass-Windows-Samples.zip` on release `v0.2.0`.

## 2026-12-19 — Unreal showcase character: Aria Blake (T14)

- Replaced the Quinn/Lady showcase pawn with the **Aria Blake** character, unmodified (no recoloring or visual changes). Assets were copied from the local ready-made UE project `AriaBlake_Unreal/Content/AriaBlake` (268 MB, 445 files; the source project folder is now in `.gitignore` and never committed) into `examples/unreal-sample/Content/AriaBlake/`. `+DirectoriesToAlwaysCook=(Path="/Game/AriaBlake")` was appended to `Config/DefaultGame.ini`; the Quinn assets (`SKM_Quinn_Simple`, `MI_Quinn_Judge_01/02`, `ABP_Unarmed`) and their pipeline remain in place so the previous character can be restored.
- `McpShowcaseCharacter.h/.cpp` now uses `SKM_Ariablake` (`SK_AriaBlake_unreal_Skeleton`, 30 material slots all from `/Game/AriaBlake/Materials/Aria_Blake/MI_*`, ~191 cm tall) at capsule-local `(0, 0, -94.6)` with `-90°` yaw (feet at capsule bottom, mesh faces forward). Movement, camera boom (450 cm), capsule, HUD, feed, collision and the `Main` map are unchanged; `bOrientRotationToMovement`, `MaxWalkSpeed 500`, `JumpZVelocity 420` kept.
- Animation: `ABP_Ariablake`/`ABP_Manny` were abandoned at runtime because they pull in the Control Rig/PBIK `CR_Mannequin_BasicFootIK` graph; the pawn uses `AnimationSingleNode` with per-state `PlayAnimation(..., true)` for `AS_MF_Idle`, `AS_MF_Walk_Fwd`, `AS_MF_Run_Fwd`, `AS_MM_Jump`, selected in `Tick` from horizontal speed (`>350` run, `>10` walk) and falling state. Copying the engine MoverExamples `CR_Mannequin_BasicFootIK` failed (RigVM `FootTrace` host unresolvable, Blueprint compile errors), so the asset was fixed by duplicating `CR_Mannequin_FootIK` -> `CR_Mannequin_BasicFootIK` with editor Python and saving; `ABP_Manny` then compiled/cooked cleanly. The new `Content/Characters/Mannequins/Rigs/CR_Mannequin_BasicFootIK.uasset` (457,327 B) is part of this change.
- Verification: `Tools/verify_aria_character.py` (mesh/skeleton, bounds 170–200 cm tall × 90–150 cm wide, 30 material slots from `/Game/AriaBlake/Materials/`, 4 animation assets on the Aria skeleton, >400 Aria assets load, CDO checks) — `ARIA VERIFY PASS`, exit 0, zero blueprint errors. Editor build `Build.bat UnrealSampleEditor Win64 Development` exit 0. Headless editor `-game -nullrhi -nosound` smoke against the local server: `MCP SMOKE TEST PASS: 9 tools; echo -> hello from unreal`. `RunUAT.bat BuildCookRun` Win64 Shipping exit 0 (1028 packages; 232.70 MiB UAsset + 518.20 MiB UBulk -> `dist/unreal/Windows`). `UnrealPak -List` on `UnrealSample-Windows.utoc` shows **681 AriaBlake entries**, including `Meshes/SKM_Ariablake.uasset`, `SK_AriaBlake_unreal_Skeleton`, `AS_MF_Idle/Walk_Fwd/Run_Fwd`, `AS_MM_Jump`, `MI_*` materials and textures. `Config/DefaultEngine.ini` has no `AndroidFileServerRuntimeSettings` hunk after UAT.
- Visual proof: packaged `UnrealSample-Win64-Shipping.exe` (windowed 1280x720) captured with `PrintWindow` to `dist/aria-screenshot.png` (full window; the launcher exe has no window handle, so the child Shipping exe was targeted). Aria renders in the packaged build, but her unmodified dark outfit plus the HUD darkening overlay make her very low-contrast in a raw capture; `dist/aria-screenshot-enhanced.png` is a ×3 brightness copy where the standing silhouette (head, torso, legs, feet on the floor) is visible. The raw screenshot is the honest artifact; the enhanced copy is only for readability.
- Archives rebuilt (`*.pdb` excluded): `dist/MCP-Multipass-UnrealSample-Win64.zip` 276,650,877 -> **415,322,269 B** (+138,671,392 B, ~132.2 MiB; baseline Quinn zip 278,546,641 B, so +136,775,628 B vs pre-T13); `node scripts/standalone-windows-samples/build.mjs` rebuilt `dist/MCP-Multipass-Windows-Samples.zip` 404,657,923 -> **543,329,315 B** (+138,671,392 B). The growth is the Aria asset set (mostly 2048² textures); no textures were pruned.
- Docs updated: `examples/unreal-sample/README.md` (layout, scene paragraph, new Aria character section, packaging notes), `examples/unreal-sample/Tools/README.md` (`verify_aria_character.py` + Aria section), root `.gitignore` (`AriaBlake_Unreal/`), this entry.

## 2026-12-19 — Unreal Aria Blake recolor: orange hair, white shirt (T15)

- Recolored the packaged Aria Blake showcase character: **hair -> copper-orange**, **shirt -> white**, nothing else changed. Hair uses the existing `M_RL_Hair` `Activate Hair Color` dye path (no hair texture edits): updated `Root Color` (`#B85A18`), `End Color` (`#E07B2A`), `Highlight A Color` (`#EE9A4A`), `Highlight B Color` (`#9A4514`) and `Root End Blend Mode` (lerp) on the five LWHQ hair material instances used by `SKM_Ariablake` (`MI_Hair_Transparency_{0,1,2}_LWHQ_Inst`, `MI_Hair_Transparency_LWHQ_Inst`, `MI_BabyHair_Transparency_LWHQ_Inst`); hair diffuse/normal/ORM/opacity maps untouched. Shirt `T_Shirt_Diffuse` was recolored luminance-preservingly to near-white (`#FAFAF7` target, source p90 reference, output max 251 / zero 255-clipped pixels, fold shading kept); normal map untouched.
- New reproducible pipeline in `examples/unreal-sample/Tools/`: `export_aria_textures.py` (exports hair diffuses + shirt diffuse to PNG in system temp via `ARIA_TEXTURE_DIR`), `recolor_aria.py` (Pillow/numpy shirt recolor), `import_aria_recolor.py` (overwrites `T_Shirt_Diffuse` preserving import settings, applies hair dye parameters; honors `ARIA_RECOLOR_PNG_DIR`). No source PNGs were added to the repo.
- Verification: `verify_aria_character.py` -> `ARIA VERIFY PASS`; editor `-game -nullrhi -nosound -mcpsmoketest=http://127.0.0.1:8786/mcp` -> `MCP SMOKE TEST PASS: 9 tools; echo -> hello from unreal`; `RunUAT.bat BuildCookRun ... -archivedirectory="X:\MCP-Multipass\dist\unreal" -nocompileeditor` -> `BUILD SUCCESSFUL`; `UnrealPak -List` on `UnrealSample-Windows.utoc` has 681 AriaBlake entries including `SKM_Ariablake`, `T_Shirt_Diffuse`, `MI_Shirt_Inst` and the hair MIs. `Config/DefaultEngine.ini` had no injected `AndroidFileServerRuntimeSettings` hunk after UAT.
- Packaged visual proof: launched packaged `UnrealSample-Win64-Shipping.exe` windowed (no `-nullrhi`) and captured the real window with `PrintWindow` to `dist/aria-recolor-screenshot.png` (1296x759); `dist/aria-recolor-screenshot-enhanced.png` is a ×2.5 brightness copy. The HUD darkening overlay dims the raw frame: sampled raw hair orange pixels median RGB (88,40,11), enhanced (218,90,25); raw shirt pixels median RGB (70,72,74), enhanced (175,180,185), no channel clipped in the enhanced shirt (max < 255). Pixel analysis confirms the orange head region and neutral light/white torso region.
- Archives rebuilt (`*.pdb` excluded): `dist/MCP-Multipass-UnrealSample-Win64.zip` 415,322,269 -> **419,675,689 B**; `node scripts/standalone-windows-samples/build.mjs` rebuilt `dist/MCP-Multipass-Windows-Samples.zip` 543,329,315 -> **543,575,427 B**. Docs updated: `examples/unreal-sample/README.md`, `examples/unreal-sample/Tools/README.md`, `examples/unreal-sample/Tools/.gitignore`, this entry.

## 2026-12-20 — Unreal sample starts windowed; Windows sample zips rebuilt

- Added `examples/unreal-sample/Config/DefaultGameUserSettings.ini` so the sample starts in a 1280x720 window (`FullscreenMode=2`, `LastConfirmedFullscreenMode=2`, `PreferredFullscreenMode=2`). Documented windowed mode in `examples/unreal-sample/README.md` (`-windowed -ResX=1280 -ResY=720`, Alt+Enter/F11, `r.SetRes 1280x720w`, saved-override precedence).
- `scripts/standalone-windows-samples/build.mjs`: `Start-UnrealSample.bat` and `Start-All-Samples.bat` now launch `UnrealSample.exe` with `-windowed -ResX=1280 -ResY=720`.
- Rebuilt the Windows release artifacts: `RunUAT.bat BuildCookRun` Win64 Shipping exit 0 (141 s); the archive manifest lists `UnrealSample/Config/DefaultGameUserSettings.ini`. New sizes: `dist/MCP-Multipass-UnrealSample-Win64.zip` 415,571,782 B (`*.pdb` excluded, `McpServer/mcp-server.exe` included); `dist/MCP-Multipass-WebSample-Win64.zip` 70,794,233 B; `dist/MCP-Multipass-WpfRepos-Win64.zip` 57,215,826 B; `dist/MCP-Multipass-Windows-Samples.zip` 543,586,862 B. Publishing the release assets remains an owner decision.

## 2026-12-20 — Unreal sample frees the mouse in windowed play

- `examples/unreal-sample/Config/DefaultInput.ini`: `DefaultViewportMouseLockMode=LockOnCapture` -> `LockInFullscreen`, so the cursor is no longer confined to the game window while windowed.
- `McpNewsFeedHUD` (`Source/UnrealSample/McpNewsFeedHUD.{h,cpp}`): `Tab` toggles between mouse-look capture (`FInputModeGameOnly`, cursor hidden) and a free cursor (`FInputModeGameAndUI` with `SetHideCursorDuringCapture(false)` and `EMouseLockMode::DoNotLock`, cursor shown); the bottom HUD hint shows `TAB: free mouse` / `TAB: capture mouse`.
- `examples/unreal-sample/README.md`: documented the Tab toggle and the `LockInFullscreen` default.
- Verification: `RunUAT.bat BuildCookRun` Win64 Shipping exit 0 (0 errors, 0 warnings); `dist/MCP-Multipass-UnrealSample-Win64.zip` (415,571,563 B, `*.pdb` excluded) and `dist/MCP-Multipass-Windows-Samples.zip` (543,586,643 B) rebuilt.
