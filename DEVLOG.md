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

### Automated demo video and submission-ready verification

- `scripts/demo-video/record.ts` generates a deterministic, offline narrated demo video (`demo.mp4`, `demo.srt`, `narration.md` under gitignored `scripts/demo-video/out/`) using the local custom MCP server, the OAuth test fixture, headless Chromium and PowerShell speech synthesis. Documented in `README.md` and `docs/DEMO_SCRIPT.md`.
- Live presentation shot list and narration: `docs/DEMO_SCRIPT.md`; the live presentation itself remains a human step.
- Submission-ready checks re-run: `node tests/scripts/run-all.ts` 50/50 pass (unit 32, integration 3, conformance 5, security 8, interop 2); C# SDK runner 8/8 pass.
- GitHub and Notion live OAuth flows verified end-to-end (token stored/refreshable, tools listed and called); loopback callback wait raised to 10 minutes (`59fd695`).
