# Standalone web sample (Windows package)

Builds the self-contained Windows package of the TypeScript web sample (`examples/web-sample/`): a double-clickable `WebSample.exe` plus the bundled local MCP server (`McpServer/mcp-server.exe`), zipped as `dist/MCP-Multipass-WebSample-Win64.zip`. Judges need no Node.js, npm, terminal, or environment variables.

## Build

Requires Node.js 24 on Windows x64 and dependencies installed in both standalone script directories (`scripts/standalone-mcp-server` builds the bundled `mcp-server.exe`):

```bash
cd scripts/standalone-mcp-server && npm ci
cd ../standalone-web-sample && npm ci
npm run build
```

Dependencies (`esbuild`, `postject`) are pinned in `package.json` / `package-lock.json`, following the same pattern as `scripts/standalone-mcp-server/`. Generated `build/`, `dist/` and `node_modules/` are gitignored.

The build:

1. Bundles `examples/web-sample/src/server.ts` with esbuild into a single CommonJS file. An esbuild plugin embeds `examples/web-sample/public/` (`index.html`, `app.js`, `styles.css`) as a base64 map in `embedded-assets.ts`.
2. Generates a Node SEA preparation blob and injects it into a copy of the host `node.exe` with `postject` → `WebSample.exe`.
3. Runs `scripts/standalone-mcp-server/build.mjs --out dist/web-sample/McpServer/mcp-server.exe` for the bundled local MCP server.
4. Stages `WebSample.exe`, `McpServer/mcp-server.exe` and `README.txt` under `dist/web-sample/` and zips them to `dist/MCP-Multipass-WebSample-Win64.zip` (PowerShell `Compress-Archive`).

Default exe output: `scripts/standalone-web-sample/dist/WebSample.exe`; use `node build.mjs --out <path>` to write elsewhere.

## Verify

```bash
cd scripts/standalone-web-sample
npm run smoke
```

`smoke.mjs` starts the staged `dist/web-sample/WebSample.exe` with `--no-open` on `SMOKE_PORT` (default `8792`) and `SMOKE_MCP_PORT` (default `8793`) with a temp vault, then checks `/health`, the home page (3 posts from the auto-spawned bundled MCP server), `/posts/connect-anything`, `/integrations`, the embedded `/styles.css` and `/app.js`, and that the bundled MCP server stops when the exe exits.

## Runtime behavior of the packaged exe

- Serves the blog on `http://127.0.0.1:8800`; if the port was not set explicitly and is taken, tries the next 9 ports.
- Opens the default browser automatically (`cmd /c start` on Windows). `--no-open` or `WEB_SAMPLE_NO_OPEN=1` suppresses it; `--open` forces it in a source run.
- Auto-starts `McpServer/mcp-server.exe` next to the exe when nothing is listening on the local MCP port (`8786` by default, `LOCAL_MCP_PORT`/`LOCAL_MCP_URL` still honored) and stops it on exit.
- Reads no `.env.local` (there is none in the package); set `PORT`, `HOST`, `LOCAL_MCP_URL`, `LOCAL_MCP_PORT`, `WEB_SAMPLE_VAULT_DIR` in the environment to override.
