# Feature: Standalone web sample download (double-click to run)

Goal: package the TypeScript web sample as a self-contained Windows download that a judge can extract and double-click, like the Unreal sample zip.

## Specs

- S1 — "I would like to improve the webpage sample. I want to make it as simple for the judges as the unreal sample... double click, download, play": the web sample ships as a Windows zip (`MCP-Multipass-WebSample-Win64.zip`) containing `WebSample.exe` and `McpServer/mcp-server.exe`; extracting and double-clicking `WebSample.exe` runs the blog with no Node.js, npm, terminal, or environment variables.
- S2 — The exe serves the blog on `http://127.0.0.1:8800` (falling back to the next free port if 8800 is taken), opens the default browser automatically, auto-starts the bundled `McpServer/mcp-server.exe` when nothing is listening on the local MCP port, and stops it on exit. `--no-open` (or `WEB_SAMPLE_NO_OPEN=1`) suppresses the browser launch.
- S3 — Existing development workflow is unchanged: `node examples/web-sample/src/server.ts` and the existing tests behave exactly as before (embedded static assets are used only inside the packaged exe).
- S4 — Reproducible build under `scripts/standalone-web-sample/` (`npm run build`, `npm run smoke`), following the `scripts/standalone-mcp-server/` pattern (esbuild + Node SEA + postject).

## Tasks

- T1 — Runtime changes: `local-mcp.ts` spawns the sibling `McpServer/mcp-server.exe` when running as a Node SEA; `server.ts` adds port fallback and auto-open browser; `app.ts` serves embedded static assets when bundled. Route: inline. Commit: 39de401
- T2 — Build script `scripts/standalone-web-sample/` (build.mjs, smoke.mjs, package.json, README.md): bundles the web server with embedded `public/` assets, builds `WebSample.exe` (SEA), builds the bundled `mcp-server.exe` via the existing standalone script, assembles the zip. Route: inline. Commit: f7c0acf
- T3 — Verify: existing JS suite + web sample tests green, new smoke passes against the built exe. Docs updated (examples/web-sample/README.md, root README). Route: inline. Commit: pending docs commit
- T4 — User tests the zip; publish GitHub release on explicit go. Route: user decision.

## Log

L1 — User request (verbatim): "ok, now I would like to improve the webpage sample. I want to make it as simple for the judges as the unreal sample... double click, download, play"

L2 — Implemented T1 (39de401): `examples/web-sample/src/embedded-assets.ts` exports `embeddedAssets = null` (build replaces with base64 map); `app.ts` serves embedded assets when present and skips `new URL("../public/", import.meta.url)` under SEA; `local-mcp.ts` uses `isSea()` to spawn sibling `McpServer/mcp-server.exe` and computes the TS server path lazily; `server.ts` skips dotenv under SEA, adds `listenWithFallback` (default port 8800, next 9 free ports only when `PORT` unset), and `openBrowser` (auto when SEA or `--open`; disabled by `--no-open` or `WEB_SAMPLE_NO_OPEN=1`).
L3 — Implemented T2 (f7c0acf): `scripts/standalone-web-sample/{build.mjs,smoke.mjs,package.json,package-lock.json,README.md}`. Build produced `dist/web-sample/{WebSample.exe (91,943,936 bytes), McpServer/mcp-server.exe, README.txt}` and `dist/MCP-Multipass-WebSample-Win64.zip` (68,537,834 bytes). `npm run smoke` PASS (home 3 posts, post page, integrations, embedded styles/app.js, bundled MCP server auto-start/stop on 8793). Port fallback verified live: with 8800 occupied, exe listened on 8801 and auto-started mcp-server.exe on 8786.
L4 — T3 evidence: `node tests/scripts/run-all.ts` exit 0 (all groups pass, 0 fail). Docs updated: `examples/web-sample/README.md` packaged-build section, root `README.md` download note. T4 waits for user zip test and explicit go to publish the release.
