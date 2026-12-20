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

## Tasks

T1 | S1, S3 | done | Establish and verify the hosted browser-session boundary without changing the existing local app | commit: 382c892
T2 | S1, S2, S3 | done | Bind GitHub repositories and Stack Overflow MCP search to each judge; test ownership and sign-out with isolated accounts or fixtures | commit: 7c56c82
T3 | S1, S2, S3 | verification | Validate production-compatible HTTPS authorization, storage and two-browser behavior before asking to publish | commit: pending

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
