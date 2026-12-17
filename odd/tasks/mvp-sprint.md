# MCP Multipass — MVP sprint

Feature: deliver the MCP Multipass MVP and submission package by the internal ready-by target. Source brief: `README.md` (rewritten as the crisp starting prompt). Specs quote the user's exact words verbatim.

## Specs

S1 — Submission package and deadline.
"Working MVP demo + public repo"
"Video + repo"
"my deadline is Sunday, December 20, 2026 at 11:59 PM PST (Monday, December 21 at 07:59 UTC) but I need to have my submission ready sooner, so that I do not miss the deadline, please."
Internal ready-by target chosen by the user: "Sat Dec 19, 12:00 PST" ("One day of buffer before the deadline").

S2 — README as the starting prompt.
"the text in README.md to be the staring prompt"
README treatment chosen by the user: "Rewrite as crisp project brief" ("Fix duplication, voice, and ambiguities; make README the authoritative starting spec").

S3 — The six MVP criteria (verbatim from the README starting prompt):
1. A conventional website can connect to multiple independent MCP servers.
2. The same SDK handles their authorization flows.
3. No AI model or AI service is involved.
4. The website can discover and invoke MCP tools programmatically.
5. Tokens are stored, refreshed and isolated securely.
6. A compatible new MCP server can be connected by providing its URL, without writing provider-specific integration code.

S4 — Sprint scope and sample usage projects.
"MVP with sample usage projects (one for web like typescript, one for c++ unreal game, one for c#app, etc)"
"Exactly 3: web, C#, Unreal" — "TypeScript web app, C# app, Unreal C++ game — all three connect, authorize, list and call tools"
"Native SDK per language"
Native scope chosen by the user: "Accept recommended split":
- TypeScript reference SDK: full six MVP criteria (MCP transport, OAuth discovery, dynamic client registration where supported, pre-registered fallback, PKCE, token vault, refresh, tools list/call).
- C# SDK + sample: core subset (connect to server URL, OAuth 2.1 authorization code + PKCE with pre-registered client, token storage and refresh, tools list/call natively in .NET).
- C++ Unreal plugin + sample: minimal credible subset (connect, OAuth PKCE with pre-registered client, token storage and refresh, tools list/call using Unreal HTTP/JSON modules, loopback callback).
Definition of "compatible MCP server" (S3.6): an MCP server reachable over Streamable HTTP that either requires no authorization, advertises OAuth protected-resource metadata resolving to an authorization server with a supported client registration method, or accepts a pre-registered OAuth client configured for that server; no provider-specific code is written for it.

S5 — Interoperability targets.
"Both GitHub + MCP-native"
GitHub path: "GitHub OAuth App (recommended)" ("You create a GitHub OAuth App (Client ID + Secret + loopback callback) and we run the real OAuth flow").
MCP-native service: "Notion" ("Notion remote MCP server (I have a Notion account)").
Plus the local custom MCP server used for deterministic testing.

S6 — Repository layout.
"Monorepo as proposed" ("packages/*, examples/*, tests/* in this repo as README proposes").

S7 — Technical environment observed.
Node v24.15.0, npm 11.12.1; .NET SDK 9.0.320 and 10.0.403; Unreal Engine 5.7 at `C:/Program Files/Epic Games/UE_5.7`; Python 3.14.4; git 2.52.0. No standalone `g++`, `cl`, or `cmake` on PATH (Unreal bundles its own toolchain; verify the C++ build path).

S8 — Interactive browser steps.
"Yes, now" — "I can create app registrations and log in / grant consent in a browser right away".

## Tasks

T1 | S2 | inline | Phase 0 docs: `docs/ARCHITECTURE.md`, `docs/SPECIFICATION.md`, `docs/SECURITY_MODEL.md`, `docs/CAPABILITY_SCHEMA.md`, `AGENTS.md`, `DEVLOG.md` | commit: 69b72ea
T2 | S3, S4 | worker | TypeScript reference SDK: `packages/core`, `packages/mcp-client`, `packages/oauth`, `packages/discovery`, `packages/token-vault`, `packages/sdk-js` | commit: e9f32a2..23e6c0c
T3 | S3, S5 | inline | Local custom MCP server + local OAuth test fallback for deterministic tests | commit: 0854bae, 1281488
T4 | S3, S4, S5 | worker | TypeScript web sample proving all six criteria end-to-end against GitHub, Notion, and the custom server | commit: 26c8867
T5 | S5, S8 | inline | Verify GitHub and Notion MCP endpoints/auth; guide OAuth App registration and interactive consent | commit: 59fd695, dcb7698, 7a17c77
T6 | S4 | worker | C# SDK (core subset) + C# sample app | commit: b701712
T7 | S4 | worker | C++ Unreal plugin (minimal subset) + Unreal C++ sample game | commit: e40d3e4
T8 | S3, S4 | worker | Tests: unit, integration, conformance, interoperability, security | commit: 7243a0d
T9 | S1, S2 | inline | README run instructions and final docs | commit: 7179649
T10 | S1 | inline | Record demo video; verify submission-ready state by Sat Dec 19 12:00 PST | commit: b3e842e, cd96e8b

## Log

L1 — User's original request verbatim:
"I would like to start this MCP-Multipass ODD project. I want the text in README.md to be the staring prompt, however I am not sure if the text is already in a good state for starting. Could you please ask me all necessary questions and make all necessary changes before we start to ODD? Aditional information: my deadline is Sunday, December 20, 2026 at 11:59 PM PST (Monday, December 21 at 07:59 UTC) but I need to have my submission ready sooner, so that I do not miss the deadline, please."

L2 — Decisions, round 1: submission "Working MVP demo + public repo"; ready-by "Sat Dec 19, 12:00 PST"; deadline scope "MVP with sample usage projects (one for web like typescript, one for c++ unreal game, one for c#app, etc)"; README "Rewrite as crisp project brief".

L3 — Decisions, round 2: non-TypeScript consumption "Native SDK per language"; samples "Exactly 3: web, C#, Unreal"; interoperability "Real OAuth provider + custom"; demo form "Video + repo".

L4 — Decisions, round 3: OAuth provider "Both GitHub + MCP-native"; native parity "Advise me" (recommendation later accepted); credentials "Need guidance"; layout "Monorepo as proposed".

L5 — Decisions, round 4: native scope "Accept recommended split"; MCP-native service "Notion"; GitHub path "GitHub OAuth App (recommended)"; browser access "Yes, now".

L6 — README.md rewritten as crisp project brief (duplicate feasibility table removed, voice normalized, sprint scope/deadline/targets/technical decisions added). ODD tracking opened on feature branch.

L7 — T5 research evidence (verified live via metadata fetches): GitHub remote MCP `https://api.githubcopilot.com/mcp/` (Streamable HTTP); PRM at `https://api.githubcopilot.com/.well-known/oauth-protected-resource/mcp` (AS `https://github.com/login/oauth`; scopes repo, read:org, read:user, user:email, gist, notifications, …); DCR NOT supported → pre-registered GitHub OAuth App client required; AS metadata only at `https://github.com/.well-known/oauth-authorization-server/login/oauth` (non-standard path — plain RFC 8414 insertion 404s); loopback redirect port need not match registered callback; code exchange must be server-side (no CORS preflight); `offline_access` opts into expiring tokens + refresh. Notion MCP `https://mcp.notion.com/mcp`; DCR supported at `https://mcp.notion.com/register` (also CIMD); PKCE S256 mandatory; `resource=https://mcp.notion.com/mcp` required on authorize AND token exchange; scope `default`; validate `iss` and `state`. No Copilot subscription required for GitHub MCP; Notion needs any workspace.

L8 — Evidence: T1 docs written and committed (69b72ea; secret-pattern scan clean; S1-S8 coverage reported). T3 fixtures written test-first (RED exit 1 observed before implementation, GREEN exit 0 after) and committed (0854bae, 1281488); parent re-observed both smoke checks passing (`node examples/custom-mcp-server/scripts/smoke.ts`, `node tests/fixtures/oauth-test-server/scripts/smoke.ts`, both exit 0).

L9 — Evidence: T2 TypeScript reference SDK written test-first by worker (six package test files RED exit 1 ERR_MODULE_NOT_FOUND, then GREEN exit 0); parent re-observed 32/32 unit tests passing across discovery (8), oauth (8), token-vault (5), mcp-client (3), core (6), sdk-js (2) and `node packages/sdk-js/scripts/integration.ts` printing `PASS: MCP Multipass SDK integration check` exit 0. RDD note: candidate review started while T2 worker was writing untracked files -> intended-untracked selection binding went stale (binding-mismatch, no mutation); review deferred until worktree stable.

L10 — Evidence/Decision: RDD review START over the whole feature branch stopped at native preflight with `lens_context_budget_exceeded` (48 files, ~5211 lines; no authority created, no mutation). Native continuation: split into smaller reviewable commits. Rebuilt local feature/mvp-sprint into 12 per-unit slices (backup ref backup/mvp-sprint-preslice preserves the old history; tree verified identical to backup): README 627fce8, root config c4aedb3, ODD tracking 84e0cb3, Phase 0 docs 69b72ea, custom MCP fixture 0854bae, OAuth fixture 1281488, discovery e9f32a2, oauth 91edf88, token-vault 3820d5a, mcp-client 81de68e, core 1d2728a, sdk-js 23e6c0c. Each slice is a reviewable candidate (≤ ~660 lines) to be reviewed with `--base-ref <parent> --committed-only`.

L11 — Evidence: T4 TypeScript web sample delivered by worker mxqchn68-1-6bcb under examples/web-sample (9 files, 1885 lines) and committed 26c8867: HTTP API + UI using @mcp-multipass/sdk-js for connect-by-URL/profile, OAuth discovery/PKCE/DCR/pre-registered flows, vault storage/refresh/isolation, tools list/call. Worker observed RED (exit 1, missing src/server.ts) then GREEN; parent re-observed `node --test examples/web-sample/test/*.test.ts` 2/2 pass exit 0 and `node examples/web-sample/scripts/smoke.ts` printing `PASS: MCP Multipass web sample smoke check` exit 0. Secret scan clean. Live GitHub/Notion OAuth flows not exercised offline (pending T5 client id).

L12 — Evidence: T6 C# core SDK + console sample delivered by worker mxqchn7s-2-pkk8 under packages/sdk-dotnet and examples/dotnet-sample (17 files, 4584 lines), committed b701712: Streamable HTTP MCP (JSON+SSE), OAuth 2.1 PKCE with pre-registered + dynamic registration, PRM/AS discovery, AES-256-GCM per-connection vault with refresh rotation, profiles, and xUnit-free console test runner (8 tests). No RED captured (greenfield, no prior C# implementation); parent re-observed `dotnet build` exit 0 (0 warnings, 0 errors) and test runner `8/8 tests passed` exit 0. Secret scan clean. Live GitHub/Notion interop not executed (pending T5 credentials/consent).

L13 — Evidence: T7 UE 5.7 plugin + Unreal C++ sample delivered by worker mxqchn91-3-mxrd under packages/unreal-plugin and examples/unreal-sample (38 files, 5414 lines), committed e40d3e4. Worker fixed a real runtime bug (FPlatformMisc::GetSHA256Signature is a stub in UE 5.7; replaced by self-contained McpSha256.h verified against Node vectors). Parent re-observed the headless smoke test: UnrealEditor -game -nullrhi -mcpsmoketest=http://127.0.0.1:8786/mcp printed `MCP SMOKE TEST PASS: 3 tools; echo -> hello from unreal` exit 0. Worker also observed UE 5.7 Build.bat UnrealSampleEditor/UnrealSample Win64 Development exit 0, standalone SHA-256 and AES-GCM vector tests pass, and OAuth fixture headless smoke pass. Secret scan clean; scratch vault under Saved/McpSmokeTest removed. Live GitHub/Notion consent and interactive editor/Blueprint flow not run.

L14 — Evidence/Decision: T9 README run instructions added (7179649): "Run the MVP locally" section with requirements and exact commands for the TypeScript web sample, C# sample, Unreal sample, and test/smoke checks. RDD note: whole-branch review candidate `sha256:8075fd06…` (115 files, base origin/main) stopped at native preflight `lens_context_budget_exceeded` — no review authority created, no mutation; native continuation is to review smaller candidates (the per-unit commits already on the branch), not to retry this exact candidate.

L15 — Evidence: T8 top-level suites added (7243a0d) under `tests/` (worker mxqdo798-4-hmc3): unit runner, integration against local MCP + OAuth stand-ins, MCP conformance (initialize, protocol header, JSON-RPC errors, SSE, 401 + WWW-Authenticate), security (vault encryption/key permissions, AAD isolation, state/iss validation, loopback checks, PKCE replay, tracked-file secret scan, no token leak in web sample responses), interop (GitHub pre-registered + non-standard AS metadata path; Notion DCR + required resource) plus optional live metadata-only script (skipped without env flags). Parent re-observed `node tests/scripts/run-all.ts` → exit 0, 50 tests passing (unit 32, integration 3, conformance 5, security 8, interop 2).

L16 — Evidence (T5, live GitHub): after the user created `examples/web-sample/.env.local`, the web sample was restarted and `/api/profiles` reported `github.configured=true`. Live browser flow (shared profile): GitHub preset → GitHub OAuth authorize/consent → loopback callback `http://127.0.0.1:8765/callback` → `/api/connections` shows `github` connected with `tokenStatus {stored:true, refreshable:true, expiresAt:…}`. `POST /api/tools/list` returned 49 GitHub MCP tools; `POST /api/tools/call` with `get_me` returned `{"login":"LTorrao",…}`. Notion preset: discovery + DCR completed and the browser reached `https://app.notion.com/login`; Notion sign-in/consent is a human step and remains pending.

L17 — Evidence: after T8/T9 commits the whole-branch candidate (`sha256:be83d416…`, base 7a930fa) was inspected and started once with a single `risk` lens; native preflight again returned `lens_context_budget_exceeded` (no lineage authority created, no mutation). Native continuation remains per-commit review of smaller slices (e.g. base-ref HEAD~1, committed-only); the whole-branch candidate must not be retried.

L18 — Evidence: per-slice review attempt on `26c8867` (baseRef `aa69800d25a2f3d328abfcc3d71df5954f81998f`, committed-only, lenses risk+reliability, with and without request-context) also stopped at native preflight `lens_context_budget_exceeded`; the reported candidate still listed the full branch tree, so the budget was exceeded regardless of lens count or request context. No lineage authority created, no mutation. Conclusion: native review cannot run on this branch at this size from this host; record as unreviewed-by-native, not as approved.

L21 — Evidence: RDD reminder on the post-T10 candidate `sha256:556b15b9…` (base `7a930fa`, committed-only, whole branch incl. demo video): inspect offered review.start; START with lenses risk+reliability+resilience stopped at native preflight `lens_context_budget_exceeded` (lineage `review-13e06647071621c7`, no review authority created, no mutation, `next_action: stop`). Same terminal stop as L10/L14/L17/L18. Native continuation is smaller candidates (chained per-commit review); the branch remains recorded as unreviewed-by-native, not approved. No retry of this exact candidate.

L20 — Evidence: T10 scripted offline narrated rehearsal video built (scripts/demo-video/record.ts, cd96e8b): deterministic offline recorder using the local custom MCP server, OAuth test fixture, headless Chromium and PowerShell speech synthesis; produces gitignored scripts/demo-video/out/demo.mp4 (133.9s, 1280x720, h264+aac), demo.srt and narration.md (9 shots). Live presentation shot list and narration in docs/DEMO_SCRIPT.md (b3e842e); presenter materials and recorder docs in PRESENTING.md. Parent re-observed submission-ready checks: `node tests/scripts/run-all.ts` exit 0 (50 tests: unit 32, integration 3, conformance 5, security 8, interop 2) and C# runner `8/8 tests passed` exit 0. T5 closed: GitHub and Notion live OAuth verified (L16, L19) with loopback timeout fix 59fd695. Live presentation/recording remains a human step.

L19 — Evidence (T5, live Notion + combined page): first Notion attempt failed at the redirect because the loopback callback wait timeout was 2 minutes and expired while the user signed in (browser showed `127.0.0.1 refused to connect`). Fix `59fd695` raised the default callback wait to 10 minutes in `packages/oauth` and `packages/sdk-js` (oauth + sdk-js tests 10/10 pass). Fresh Notion attempt: DCR registered a client with redirect `http://127.0.0.1:8765/callback`, user signed in and approved, callback reached, `/api/connections` shows `notion` with `{stored:true, refreshable:true}`. `POST /api/tools/list` returned 75 Notion tools; `POST /api/tools/call` `notion-get-self` returned workspace "My workspace" and user `luistorrao`. GitHub reconnected live after restart, and the local custom server was connected by URL: all three servers connected in one page; local `tools/list` returned echo/time/list_files and `echo` returned `hello live demo`. Note: the web sample connection registry is in-memory only; a server restart clears the UI connection list even though vault entries persist on disk.
