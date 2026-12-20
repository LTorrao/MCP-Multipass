# Hosted judge sign-in

Feature: build and verify an online-capable judge edition of the existing web sample. Local sample behavior remains governed by `odd/tasks/mvp-sprint.md`.

## Specs

S1 — Hosted judge experience.
“Ok. Now I need to find a way to make this webpage available to the judges online. I am thinking about publishing it free with vercel. What ois your take on this, please?”
“judges need to sign in with their own accounts and see their own data,”

S2 — Provider scope.
“but i need to demonstrate the integrations of github and Stack overflow to the judges”
“Keep both integrations strictly MCP-only”
“ok, lets keep it signed-in search”

S3 — Implementation and delivery boundary.
“Start building the hosted judge version”
“Implement isolated judge sessions and test both sign-in flows. Keep the current local app working and don’t publish until the hosted flows are verified.”

S4 — Stateless browser-held token architecture.
“But if we are doing GitHub login with device flow, why would we need Vercel to keep a login session or a token? Cant this be simpler?”
Selected option: “Browser-held token, stateless on Vercel” — device flow and provider tokens live in the browser; Vercel functions stay stateless and store nothing.

## Tasks

T1 | S1, S3 | done | Establish and verify the hosted browser-session boundary without changing the existing local app | commit: 382c892
T2 | S1, S2, S3 | done | Bind GitHub repositories and Stack Overflow MCP search to each judge; test ownership and sign-out with isolated accounts or fixtures | commit: 7c56c82
T3 | S1, S2, S3 | verification | Validate production-compatible HTTPS authorization, storage and two-browser behavior before asking to publish | commit: pending
T4 | S4, S1, S2, S3 | done | Implement browser-held-token stateless hosted handler (GitHub device start/poll, per-request GitHub repos and Stack Overflow MCP search via bearer token) plus Vercel function entrypoint; test offline with fake providers | commit: 659dc67
T5 | S1, S2, S4 | done | Add a neutral hosted user page (GitHub device sign-in, repos, Stack Overflow search with browser-held tokens) served at the deployment root, plus stateless Stack Overflow token-acquisition endpoint with offline fake-provider tests; keep the local app page unchanged | commit: be22ad4

## Log

L1 — “Ok. Now I need to find a way to make this webpage available to the judges online. I am thinking about publishing it free with vercel. What ois your take on this, please?”

L2 — “but i need to demonstrate the integrations of github and Stack overflow to the judges”

L3 — “judges need to sign in with their own accounts and see their own data,”

L4 — Selected “Keep both integrations strictly MCP-only”. “ok, lets keep it signed-in search” narrows Stack Overflow to authenticated search of public results, not account-owned questions; GitHub remains personalized.

L5 — Selected “Start building the hosted judge version”: “Implement isolated judge sessions and test both sign-in flows. Keep the current local app working and don’t publish until the hosted flows are verified.”

L6 — T1 implementation started on `feat/hosted-judge-sign-in`, in a separate hosted module. Classic Stack Overflow MCP anonymous initialize returned 401 Bearer without an advertised metadata URL; three standard root metadata requests returned 404. This does not prove a hosted sign-in is impossible, but official HTTPS authorization is not verified. No registration, provider login, deployment, or credentials used.

L7 — T1 implementation commit `382c892` adds `examples/web-sample/src/hosted/session.ts` and `examples/web-sample/test/hosted-session.test.ts`. It is an opt-in Fetch handler, not mounted in the local server. Worker observed 8 RED then 8 GREEN tests. Parent observed 20 combined session/GitHub device/service-grid tests passing, the original web smoke passing, and `git diff --check` passing. Native review `review-d7de3c3ae54449a3` approved and acknowledged; independent verification subsequently passed: 8/8 focused tests and scoped diff checks, no T1 blocker. Real browser cookies, deployed HTTPS origins, production store behavior, and both provider sign-ins remain unverified.

L8 — “ok. but I am almost out of my 5 hour limit in Codex. Can we save state and continue in my PC Gentle, where I have Rireworks Nexus, please?” The next session should start from `feat/hosted-judge-sign-in`, read this file, verify current state, finish T1 verification if needed, then continue T2. No Vercel deployment or external credential setup was started; do not copy credentials between machines or share them in chat.

L9 — Non-blocking native follow-ups for the hosted integration: require production store record expiry/reclamation and operation deadlines; `available` only means a valid browser session, not a provider login; keep cookie expiry aligned with backing-store expiry; distinguish unrelated cookies from malformed/duplicate judge cookies; test that sign-out during in-flight bootstrap or provider polling never restores provider grants. Preserve the existing local app. Verify GitHub with two isolated browser sessions; Stack Overflow remains signed-in MCP search of public results, with hosted OAuth metadata/callback and exact `so_search` schema not verified. Do not publish without separate authorization and hosted verification.

L10 — T2 implementation on `feat/hosted-judge-sign-in`, commit `7c56c82` (single work-unit commit; ~1300 authored lines, above the ~400-line review slice — T2 stays one provider-integration commit and T3 is a separate slice). Adds `examples/web-sample/src/hosted/judge.ts` (opt-in `createHostedJudgeHandler`, not mounted; routes under `/api/judge/*`), an additive `judgeSessionDigest` export in `session.ts`, and `examples/web-sample/test/hosted-judge-providers.test.ts`. Per-judge state is keyed by session digest: vault namespace `judge/<digest>/<connectionId>`, per-judge Multipass, GitHub device flows, Stack Overflow attempts, repo/search caches. Sign-out clears session + tokens + flows + caches, and in-flight GitHub poll or Stack Overflow connect completing after sign-out removes any restored grant. Local app files (app.ts, server.ts, blog.ts, github.ts, stackoverflow.ts) unchanged. Worker observed RED then GREEN; parent observed 14/14 hosted-provider + hosted-session tests and `git diff --check` passing after adding verifier probes. Full-suite runs hit a moving spawned-server startup flake in untouched tests (gmail, then mastodon); each passes focused. Independent verification passed S1-S3 with no blockers (independent probe script over fake localhost providers confirmed isolation, cookie/origin guards, sign-out revocation). Known advisories, not T2 blockers: expired (non-signed-out) sessions do not reclaim in-memory judge records or scoped tokens (L9 follow-up); repo tracks `scratch-vault2/vault.key`, a pre-existing secrets-policy issue outside T2 scope. Real provider hosted flows, deployed HTTPS, and real-browser checks remain T3.

L11 — Native ordinary review `review-14e24633cc3067e2` of commit range `89192d5..7c56c82` (lenses risk, resilience, reliability; security escalation item 2) approved and was acknowledged; authority burned. Non-blocking advisory findings, recorded for T3 rather than reopening this candidate: expired (non-signed-out) sessions never reclaim per-judge in-memory records or scoped vault tokens (R1-judge-record-retention, R3-1, R4-judge-record-leak); per-judge repo/post caches have no TTL (R1-provider-cache-lifetime, R4-provider-cache-no-ttl); Stack Overflow sign-in attempts have no deadline and accumulate live loopback listeners and map entries (R3-2, R3-5); sign-out awaits disconnectAll before deleting scoped tokens and swallows rejection, so a hanging provider disconnect can leave tokens behind (R3-3); the hosted Multipass is built with allowLoopback unconditionally, which weakens the production boundary (R3-4).

L12 — User challenged the server-session complexity and selected “Browser-held token, stateless on Vercel”. Adds S4 and T4: a stateless hosted module where the browser carries the GitHub device_code across polls and holds provider tokens in browser storage, sending them as Authorization: Bearer per request; the hosted function stores no session, tokens, flows, or caches. T1/T2 server-session module and the local app remain unchanged.

L13 — T4 implementation on `feat/hosted-judge-sign-in`, commit `659dc67`. Adds `examples/web-sample/src/hosted/stateless.ts` (zero per-user server state; per-request in-memory vault; browser carries GitHub device_code and holds provider tokens as Bearer), `examples/web-sample/api/judge/[...path].ts`, `examples/web-sample/vercel.json`, and `examples/web-sample/test/hosted-stateless.test.ts` (6 tests). T1/T2 modules and local app unchanged. Worker observed RED then GREEN; parent observed 6/6 stateless and 32/32 combined focused tests plus `git diff --check`. Independent verification passed S1-S4 with no blockers and added probes for provider-rejected token (401 provider_unauthorized, no vault dir), poll missing Origin 403, and suffix-spoofed origin 403 (all applied and passing). Open before publishing: no hosted front-end page yet (`public/app.js` still calls local endpoints), no Stack Overflow token-acquisition endpoint in the stateless module, and Vercel deployment wiring is unverified (project root/workspace imports, catch-all rewrite, Web fetch export, HOSTED_JUDGE_ORIGIN env). T3 remains: verify real provider flows, Vercel deploy, and two-browser behavior before asking to publish.

L14 — Native ordinary review `review-54b9ccee8ec913f8` of `ca47a42..659dc67` (risk, resilience, reliability; security escalation item 2) approved and acknowledged; authority burned. Non-blocking advisories for later work: zero-key EphemeralVault should carry an explicit marker comment; device poll maps non-JSON upstream bodies to a generic "error" status and drops upstream codes; outbound provider fetches have no timeout/abort (platform 30s cutoff instead of a graceful 502); no test covers provider-failure paths of device endpoints (non-JSON, 5xx, slow_down pacing); Vercel entrypoint rebuilds the handler per request and collapses construction errors into one 500 payload. User requested neutral naming: replace "judge" with "user" in code, routes, env, and tests ("please dont specify judge, just say user otherwise it will feel weirdly ad hoc for the judges").

L15 — Neutral naming rename applied: routes `/api/judge/*` → `/api/user/*`, cookie `__Host-user-session`, env `HOSTED_USER_ORIGIN`/`HOSTED_USER_VAULT_DIR`, files `src/hosted/user.ts`, `api/user/[...path].ts`, `test/hosted-user-providers.test.ts`, identifiers and fixtures judge→user. Parent observed no remaining "judge" matches in hosted sources/api/vercel config/hosted tests, 32/32 focused tests passing, `git diff --check` clean, and no local app files touched. Commit recorded below.

L16 — T5 implemented in be22ad4: `public/user.html`/`user.js`/`user.css` served at `/` via vercel rewrite; stateless Stack Overflow sign-in start/token endpoints with PKCE S256 + state, env overrides or metadata discovery, 503 `stackoverflow_signin_unavailable`, 401 `provider_unauthorized`. Independent verification passed S1/S2/S4 with no blockers; parent applied two advisories inline (href scheme allowlist in user.js; redirect_uri must equal `<origin>/user.html`). Observed: 39/39 focused tests pass, `node --check public/user.js` exit 0, grep no "judge", local app untouched. Remaining advisories: SO provider rejection classification on non-JSON 400 maps to 401 instead of 502; `allowLoopback: true` unconditional; `/index.html` local page remains reachable on deployment; SO OAuth metadata unverified against live provider (T3).

L17 — Native ordinary review `review-8d73df8c7caa9abc` of `b67a1ec..cbb6e07` (risk, readability, reliability; security escalation item 2) approved and acknowledged; authority burned. Non-blocking advisories: local `/index.html` app surface remains reachable on the hosted deployment; `allowLoopback: true` unconditional in SO OAuth config/discovery; token endpoint returns refresh token to browser even though UI uses only access token; server reads but never verifies OAuth `state` (checked only client-side); repeated sign-in start performs unbounded metadata fetches; GitHub poll stops on transient 5xx instead of continuing; no user-visible message when sessionStorage is unavailable; minor readability items.

L18 — Deployed to Vercel production at https://mcp-multipass-web.vercel.app (project mcp-multipass-web, root examples/web-sample, env HOSTED_USER_ORIGIN set). First deploy exposed an unbundled API function (`Cannot find module '../../src/hosted/stateless.ts'`); fixed by moving the entry source to `src/vercel/entry.ts` and committing a self-contained esbuild bundle at `api/user/[...path].js` (build script in `examples/web-sample/package.json`). Root `/` initially served local `index.html`; fixed by switching `vercel.json` from `rewrites` to `routes` (`^/$` → `/user.html`, `^/api/user/(.*)$` → `/api/user/[...path]`). Observed live: root/user.js 200 with hosted user page; `POST /api/user/github/device/start` returns a real GitHub device code (200); `POST /api/user/stackoverflow/signin/start` returns 503 `stackoverflow_signin_unavailable` (no SO OAuth metadata/env configured yet). Remaining T3: real GitHub sign-in + repos in browser, SO provider configuration, two-browser check.
