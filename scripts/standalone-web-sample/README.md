# Standalone web sample (Windows and macOS packages)

Builds the TypeScript web sample (`examples/web-sample/`) with a bundled local MCP server. The packages do not require a separate Node.js installation.

| Target | Zip under `dist/` | Launch from the extracted folder |
| --- | --- | --- |
| Windows x64 | `MCP-Multipass-WebSample-Win64.zip` | `WebSample.exe` |
| Apple Silicon preview | `MCP-Multipass-WebSample-macOS-arm64.zip` | `WebSample.command` |
| Mac Intel preview | `MCP-Multipass-WebSample-macOS-x64.zip` | `WebSample.command` |

The macOS previews are **not notarized**; macOS Gatekeeper may block them. Executable permissions are set at build time. The launcher does not change quarantine or permissions.

## Workflow

Run **Actions → Standalone web sample → Run workflow** (`.github/workflows/macos-web-sample.yml`). Node 24 jobs run on `windows-2022`, `macos-15`, and `macos-15-intel`. Each job smoke-tests a fresh extraction of its zip, then uploads it as `web-sample-windows-x64`, `web-sample-macos-arm64`, or `web-sample-macos-x64`. Leave `release_tag` blank for an artifact-only run. With an existing `release_tag`, the workflow attaches the two labeled macOS previews only after all three smoke jobs pass. Select `replace_assets` explicitly to overwrite matching files. Windows publication is separate and manual.

## macOS build

For Apple Silicon, the build removes the copied Node binary's signature with `codesign --remove-signature`, injects the SEA blob with postject's `--macho-segment-name NODE_SEA`, and ad-hoc signs the result with `codesign --sign -`. Both macOS builds use `zip -r -y` so executable permissions survive extraction. `WebSample.command` runs `./WebSample --open` and forwards arguments, including `--no-open` to suppress the browser.

### macOS Intel (x64) folder mode

Node SEA binaries crash at startup on macOS x64 (`dyld: failed to set up thread local variables ... unsupported thread-local, larger than 4GB`; upstream `nodejs/node#62893`, `#59553` — Node skips its own SEA tests on x64 macOS and pnpm dropped its darwin-x64 SEA artifact for the same reason). On `darwin` + `x64` both build scripts therefore skip SEA and emit a folder-mode package instead: `server.cjs` (the esbuild bundle), `node-runtime` (a copy of the Node binary used for the build), a bash `WebSample` launcher that runs `./node-runtime server.cjs`, and the usual `WebSample.command`; `McpServer/mcp-server` is likewise a bash launcher beside `mcp-server.cjs` that resolves the sibling/parent `node-runtime`. Judges still need no Node.js installation. Apple Silicon keeps the single-file SEA `WebSample`; `WEB_SAMPLE_FORCE_NODE_FOLDER=1` and `MCP_SERVER_FORCE_NODE_FOLDER=1` force folder mode on any platform for local testing.

## Build

Requires Node.js 24 on the target OS and architecture and dependencies installed in both standalone script directories (`scripts/standalone-mcp-server` builds the bundled MCP server):

```bash
cd scripts/standalone-mcp-server && npm ci
cd ../standalone-web-sample && npm ci
npm run build
```

Dependencies (`esbuild`, `postject`) are pinned in `package.json` / `package-lock.json`, following the same pattern as `scripts/standalone-mcp-server/`. Generated `build/`, `dist/` and `node_modules/` are gitignored.

On Windows, the build:

1. Bundles `examples/web-sample/src/server.ts` with esbuild into a single CommonJS file. One esbuild plugin embeds `examples/web-sample/public/` (`index.html`, `app.js`, `styles.css`) as a base64 map in `embedded-assets.ts`. No GitHub credentials are baked at build time: the web sample signs in with the GitHub OAuth device flow using the public client id `Ov23li5CgFAjcmhmVZXf` (override with `GITHUB_CLIENT_ID` at runtime; no client secret is needed).
2. Generates a Node SEA preparation blob and injects it into a copy of the host `node.exe` with `postject` → `WebSample.exe`.
3. Runs `scripts/standalone-mcp-server/build.mjs --out dist/web-sample/McpServer/mcp-server.exe` for the bundled local MCP server.
4. Stages `WebSample.exe`, `McpServer/mcp-server.exe` and `README.txt` under `dist/web-sample/` and zips them to `dist/MCP-Multipass-WebSample-Win64.zip` (PowerShell `Compress-Archive`).

Default launcher output: `scripts/standalone-web-sample/dist/WebSample.exe` on Windows or `scripts/standalone-web-sample/dist/WebSample` on macOS; use `node build.mjs --out <path>` to write it elsewhere. The staged package and zip still go under the repository root's `dist/`.

## Verify

```bash
node --test scripts/standalone-web-sample/test/launcher.test.mjs
node scripts/standalone-web-sample/smoke.mjs <path-to-extracted-launcher>
```

Pass the extracted `WebSample.exe` (Windows) or `WebSample.command` (macOS) for a package smoke test. Without an explicit path, `npm run smoke` from this directory checks the staged `WebSample.exe` or `WebSample` instead. The smoke test uses `--no-open`, `SMOKE_PORT` (default `8792`), `SMOKE_MCP_PORT` (default `8793`), and a temporary vault. It checks integration presets, embedded assets, the home page's papers section, and that no bundled server starts by default. It then relaunches with `WEB_SAMPLE_START_LOCAL_SERVERS=1` to check that the bundled MCP server starts, renders the offline posts and `/posts/connect-anything`, and stops when the web sample exits.

## Runtime behavior of the packaged exe

- Serves the blog on `http://127.0.0.1:8800`; if the port was not set explicitly and is taken, tries the next 9 ports.
- Opens the default browser when launched via `WebSample.exe` or `WebSample.command`. `--no-open` or `WEB_SAMPLE_NO_OPEN=1` suppresses it even when `--open` is present.
- Starts **no local MCP server** by default: the home page shows four MCP-loaded boxes in one row — top 3 Hugging Face papers over MCP from `https://huggingface.co/mcp` (`HF_MCP_URL` overrides the endpoint; `HF_TOKEN` in the environment raises the anonymous rate limits), GitHub repositories, Bluesky trending-topics (anonymous) and Stack Overflow activity. The home page's "Your GitHub repositories" box signs in with the GitHub OAuth device flow (RFC 8628) using the public client id `Ov23li5CgFAjcmhmVZXf`; open `https://github.com/login/device`, enter the code shown on the sign-in page, and approve — no client secret or runtime environment variable is required (`GITHUB_CLIENT_ID` overrides the public client id; `GITHUB_MCP_URL` overrides the endpoint). `BLUESKY_MCP_URL` and `STACKOVERFLOW_MCP_URL` override the Bluesky and Stack Overflow hosted endpoints; `NOTION_MCP_URL` overrides the Notion preset endpoint (Integrations only). Gmail, Mastodon and Notion add no box to the home page.
- With `WEB_SAMPLE_START_LOCAL_SERVERS=1`, auto-starts the bundled `McpServer/mcp-server.exe` (Windows) or `McpServer/mcp-server` (macOS) when nothing is listening on the local MCP port (`8786` by default, `LOCAL_MCP_PORT`/`LOCAL_MCP_URL` still honored) and stops it on graceful shutdown.
- Reads no `.env.local` (there is none in the package); set `PORT`, `HOST`, `LOCAL_MCP_URL`, `LOCAL_MCP_PORT`, `WEB_SAMPLE_VAULT_DIR`, `WEB_SAMPLE_START_LOCAL_SERVERS`, `HF_MCP_URL`, `HF_TOKEN`, `GITHUB_CLIENT_ID`, `GITHUB_MCP_URL`, `BLUESKY_MCP_URL`, `STACKOVERFLOW_MCP_URL`, `NOTION_MCP_URL` in the environment to override.
- GitHub sign-in needs no secret: the device flow uses the public client id `Ov23li5CgFAjcmhmVZXf` embedded in the server code, and the user enters the code at `https://github.com/login/device`. `GITHUB_CLIENT_ID` overrides the public client id.
