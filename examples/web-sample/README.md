# TypeScript Web Sample — MCP Multipass Blog

A conventional blog website plus a tiny zero-dependency Node HTTP server (Node 24 runs `.ts` directly via type stripping). Posts, feedback and integrations all flow through the existing `@mcp-multipass/sdk-js` SDK for authorization, token vault operations, tool discovery, and tool invocation. **No AI model or AI service is involved.**

## Run the packaged build (Windows, no Node.js)

For a zero-setup demo, download `MCP-Multipass-WebSample-Win64.zip` from the GitHub Releases page (see the root `README.md` for the current release link), extract it, and double-click `WebSample.exe`. It serves the site on `http://127.0.0.1:8800` (next free port if busy), opens the browser automatically, and starts **no local MCP server**: the home page loads the top 3 Hugging Face papers over MCP from the hosted Hugging Face MCP server, and you can connect GitHub, Bluesky, Stack Overflow, Notion, or any MCP server by URL. The home page also has a "Your recent Notion projects" box (sign in / sign out, your 10 most recent projects). No Node.js, npm, terminal, or environment variables are needed: packaged builds sign in with the GitHub OAuth device flow using the public client id `Ov23li5CgFAjcmhmVZXf`, so the home page's GitHub sign-in box works out of the box — open `https://github.com/login/device`, enter the code shown on the sign-in page, and approve (runtime `GITHUB_CLIENT_ID` still overrides the public client id). To opt into the bundled local example servers (`McpServer/mcp-server.exe` for the offline blog feed, Gmail, Mastodon), set `WEB_SAMPLE_START_LOCAL_SERVERS=1` in the environment before launching. Pass `--no-open` to skip opening the browser. Build instructions: `scripts/standalone-web-sample/README.md`.

## Run the packaged build (macOS, no Node.js)

The `macOS web sample` GitHub Actions workflow builds `MCP-Multipass-WebSample-macOS-arm64.zip` and `-x64.zip` (see `.github/workflows/macos-web-sample.yml`). Extract the zip for your Mac's architecture and double-click `WebSample.command` (or run `./WebSample` in Terminal). The launcher clears the download quarantine flag from its own folder and restores the executable bit before starting, so judges need no `xattr`/`chmod` steps; if Finder still warns, right-click `WebSample.command` and choose Open once. The Apple Silicon zip contains a single-file `WebSample` executable; the Intel zip is a folder with the same launchers plus a bundled Node runtime (`node-runtime`) and `server.cjs`, because Node single-executable apps crash at startup on Intel macOS (upstream `nodejs/node#62893`) — no Node.js installation is needed either way. It behaves like the Windows package: serves on `http://127.0.0.1:8800`, opens the browser, starts no local MCP server by default, includes build-time baked GitHub sign-in credentials (runtime env still overrides), and accepts the same environment variables and `--no-open`.

## Run locally

From the repository root (Node 24, no npm install required), one command:

```bash
node examples/web-sample/src/server.ts
# open http://127.0.0.1:8800
```

By default the web server starts no local MCP processes: it offers the remote presets (GitHub, Notion, Hugging Face, Bluesky, Stack Overflow) and generic **Connect by URL**, and the home page loads up to three papers from the hosted Hugging Face MCP server (Daily Papers first) plus a Bluesky trending-topics box (anonymous) and GitHub, Stack Overflow and Notion sign-in boxes. With `WEB_SAMPLE_START_LOCAL_SERVERS=1`, when `LOCAL_MCP_URL` is unset or points at the default `http://127.0.0.1:8786/mcp` and nothing is listening there, it auto-starts the bundled local custom MCP server (`examples/custom-mcp-server/src/server.ts`) on that port as a child process, waits for it to be ready, and stops it when the web server exits (same for the Gmail and Mastodon example servers). If a server is already listening, the web sample reuses it; non-default URLs are never auto-spawned.

Optional: run the local custom MCP server yourself (or on a different port) when you want a separate terminal:

```bash
# Manual local custom MCP server (no auth)
PORT=8786 node examples/custom-mcp-server/src/server.ts

# Optional: local OAuth test fixture and an auth-gated MCP server
PORT=8787 node tests/fixtures/oauth-test-server/src/server.ts
# (the smoke script starts its own in-process auth-gated MCP server)
```

Environment variables are read from the process environment and `examples/web-sample/.env.local` (process env wins). Create `examples/web-sample/.env.local` locally for secrets; never commit it.

- `GITHUB_CLIENT_ID` (optional): overrides the public GitHub OAuth client id `Ov23li5CgFAjcmhmVZXf` embedded for the device flow (same client as the .NET sample and Unreal plugin; it is a public id, not a secret). The home page always shows the **Your GitHub repositories** box: **Sign in with GitHub** starts the GitHub OAuth device flow (RFC 8628) — the sign-in page shows a user code and the verification link `https://github.com/login/device`; open that link, enter the code, and approve. The page auto-refreshes while waiting (`authorization_pending`), slows down by 5s on `slow_down`, and shows retry-able error pages on `expired_token` / `access_denied`. On approval the tokens are stored in the vault under connection id `github` and the home page lists your 10 most recently pushed repositories (via the hosted MCP server's `get_me` and `search_repositories` tools, `user:<login> sort:updated`), with **Sign out** clearing the stored session. No client secret is needed. `GITHUB_MCP_URL` overrides the GitHub MCP endpoint (used by tests and self-hosted proxies); `GITHUB_DEVICE_CODE_URL` / `GITHUB_DEVICE_TOKEN_URL` override the device-flow endpoints.
- `BLUESKY_MCP_URL` (optional): hosted Bluesky MCP server for the home page's **Trending topics on Bluesky** box (anonymous read; shows the 10 current trending topics). Defaults to the hosted server `https://bluesky.caseyjhand.com/mcp`; override for tests and self-hosted proxies.
- `STACKOVERFLOW_MCP_URL` (optional): hosted Stack Overflow MCP server for the **Recent Stack Overflow activity** box (sign in / sign out; lists the 10 most recently active posts). Defaults to `https://mcp.stackoverflow.com/`; override for tests and self-hosted proxies.
- `NOTION_MCP_URL` (optional): official hosted Notion MCP server for the Notion preset, connected from the Integrations page (lists your 10 most recent projects via `notion-list-pages {source: "recent"}`). Notion adds no box to the home page. Defaults to `https://mcp.notion.com/mcp`; override for tests and self-hosted proxies.
- `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`: Google Cloud OAuth client credentials (client type **Desktop app**) for the presenter-only Gmail preset. Enable the **Gmail API** in the Google Cloud project, configure the OAuth consent screen (External, Testing, add the presenter's Google account as a test user), and create an OAuth client ID of type Desktop app (loopback redirect `http://127.0.0.1:<port>/callback` is accepted). When both variables are set, the app auto-starts the Gmail MCP server (`examples/custom-mcp-server/src/gmail-server.ts`, port `GMAIL_MCP_PORT` default `8787`, or reuses an already-running one; `GMAIL_MCP_URL` overrides the MCP URL) and the Gmail preset is offered on the Integrations page (the home page keeps its four service boxes; Gmail message pages render at `/mail/:id` after connecting). Scopes: `gmail.readonly`, `openid`, `email`; the SDK requests `access_type=offline` and `prompt=consent` so a refresh token is stored. Without these variables the Gmail preset is not offered. See `examples/web-sample/.env.example` for placeholder keys.
- `MASTODON_INSTANCE` (default `https://mastodon.social`), `MASTODON_CALLBACK_URL` (default `http://127.0.0.1:8765/callback`), `MASTODON_MCP_PORT` (default `8788`), `MASTODON_MCP_URL`: judge-usable Mastodon preset. No credentials are needed: the web sample auto-starts the Mastodon MCP server (`examples/custom-mcp-server/src/mastodon-server.ts`, or reuses one on the port), which lazily registers an OAuth app with the instance (`POST /api/v1/apps`, scopes `read:statuses read:accounts`) using the loopback callback and serves the client to the web sample over loopback `/oauth-client`. Any Mastodon account can sign in (no app review); set `MASTODON_INSTANCE` to use another instance. The SDK discovers the instance's RFC 8414 authorization server metadata, runs PKCE S256 with the pre-registered client and the fixed loopback callback, and stores tokens in the vault. See `examples/web-sample/.env.example` for placeholder keys.
- Notion uses dynamic client registration discovered from the Notion MCP server; no credentials are configured in code.
- Hugging Face preset: the hosted remote MCP server `https://huggingface.co/mcp` (override with `HF_MCP_URL`). Anonymous read-only access works; set `HF_TOKEN` in the server environment for higher rate limits (never commit it). The home page calls the generic `hf_fs` tool with `operations: [{cmd: "ls", args: ["hf://papers/daily/latest", "--limit", "3"]}]` and renders up to three papers with title, upvotes, and link. Only when the daily operation succeeds with an empty structured entries array does it call `hf_fs` again on the same connection for `hf://papers/trending`, with the same limit. The home page labels trending results when shown; if both feeds are empty, it keeps the existing empty message. The SDK handles the server's `Mcp-Session-Id` header generically over Streamable HTTP.
- `WEB_SAMPLE_START_LOCAL_SERVERS=1`: opt back into the local example servers (local custom blog feed, Gmail and Mastodon). By default the sample starts **no local MCP servers at all**: it offers the remote presets (GitHub, Notion, Hugging Face, Bluesky, Stack Overflow) plus generic **Connect by URL**, and the home page loads the top 3 Hugging Face papers over MCP from the hosted server. The Gmail and Mastodon presets are rejected with HTTP 400 unless their server is enabled or explicitly configured (`GMAIL_*` credentials, `MASTODON_MCP_URL`).
- `PORT` (default `8800`), `HOST` (default `127.0.0.1`), `LOCAL_MCP_URL` (default `http://127.0.0.1:8786/mcp`), `LOCAL_MCP_PORT` (optional override for the default local server port used when `LOCAL_MCP_URL` is unset), `WEB_SAMPLE_VAULT_DIR`, `WEB_SAMPLE_CALLBACK_URL`.
- Notion CMS sync: `NOTION_POSTS_TOOL` (optional database query/search tool name from the connected Notion tools list) and `NOTION_POSTS_ARGUMENTS` (optional JSON object of arguments). If unset, the adapter looks for a connected Notion tool whose name/description queries a database; otherwise the blog falls back to the local server.
- GitHub feedback: `GITHUB_ISSUE_TOOL` (optional issue-creation tool name from the connected GitHub tools list), `GITHUB_ISSUE_ARGUMENTS` (optional JSON object merged into the call), and `GITHUB_REPO` (`owner/repo`, used when the tool schema asks for owner/repo). If `GITHUB_ISSUE_TOOL` is unset, the adapter picks a connected tool whose name/description creates issues.

The token vault defaults to `~/.mcp-multipass/web-sample/` (`vault.key` + encrypted `vault.json`). Token values are never returned by the API or exposed to the browser.

## Blog flow

| Route | Behavior |
|---|---|
| `/` | Server-rendered home page listing posts (title, date, summary) newest first (default source: the local custom MCP server's `posts_list` when `WEB_SAMPLE_START_LOCAL_SERVERS=1`, otherwise the Notion adapter when connected, falling back to bundled content). A neon Multipass logo sits next to the site title (also served as the favicon at `/icon.png`), and a single 4x1 service grid shows the four MCP-loaded boxes: **Top 3 papers on Hugging Face** (anonymous), **Your GitHub repositories** (sign in / sign out via the device flow), **Trending topics on Bluesky** (anonymous) and **Recent Stack Overflow activity** (sign in / sign out). Gmail, Mastodon and Notion add no box to the home page; they are connected from the Integrations page. |
| `/github/signin` | Starts a GitHub OAuth device flow (RFC 8628) with the public client id and redirects to `/github/signin/:flowId`, which shows the user code and `https://github.com/login/device` link, auto-refreshes every `interval` seconds while pending, and redirects to `/` once approved. `expired_token` / `access_denied` render error pages with a retry link. |
| `/status/:id` | Mastodon post page rendering author, date and plain-text body via `mastodon_get_post`. The id is validated and never reflected; errors are generic (404 missing, 401 auth cleared, 502 upstream). |
| `/mail/:id` | Presenter-only Gmail message page rendering from/subject/date and the plain-text body via `gmail_get_message`. |
| `/posts/:id` | Post page rendering the markdown body from `posts_get` (or the Notion page record). Safe minimal markdown: headings, paragraphs, bold/italic, links; raw HTML is escaped. |
| `/feedback` | Reader feedback form. With a connected GitHub connection, `POST /feedback` files a GitHub issue through the connected GitHub tool. Without GitHub, the page explains how to connect the GitHub preset under Integrations. |
| `/integrations` | The MCP Multipass demo panel: connect by URL, GitHub/Notion presets, connection and token status (stored/refreshable), tools list, and a small tool-call form. Existing `/api/...` endpoints remain available. |

### Servers vs. the SDK

The SDK is the **client** half of MCP: discovery, OAuth, token vault and tool calls inside your app. MCP is client-server, so every tool call goes to some MCP server — the question is only whether that server is **remote** (hosted by a provider or by you) or **local** (a process on the user's machine).

The sample auto-starts local servers only because the services it demonstrates have no hosted MCP endpoint:

| Process | Why it exists | Needed by the SDK? |
|---|---|---|
| local custom MCP server (`8786`) | Offline demo content (`posts_list`/`posts_get`) so the blog works with no accounts or network | No — it is an example MCP server |
| Gmail MCP server (`8787`) | Gmail has no hosted MCP server; wraps the Gmail REST API and OAuth (presenter-only, starts only when Google client credentials are set) | No — example server |
| Mastodon MCP server (`8788`) | Mastodon has no hosted MCP server; wraps app registration, token verification and the Mastodon REST API | No — example server |

The GitHub (`api.githubcopilot.com/mcp`), Notion and Hugging Face (`https://huggingface.co/mcp`) presets are hosted remote MCP servers: connecting them starts no local process. **Zero local servers is the default**: `node examples/web-sample/src/server.ts` spawns nothing and offers GitHub, Notion, Hugging Face, Bluesky, Stack Overflow and generic **Connect by URL**. Hugging Face allows anonymous read-only access (set `HF_TOKEN` in the server environment for higher limits; `HF_MCP_URL` overrides the endpoint), and the home page renders the top 3 daily papers fetched through the generic `hf_fs` tool. To bring back the offline local blog feed, Gmail and Mastodon example servers, set `WEB_SAMPLE_START_LOCAL_SERVERS=1`. The Unreal sample's default GitHub feed is the same zero-local-server pattern (device flow against the remote GitHub MCP server).

### Offline default vs live provider proof

- **Offline default (deterministic):** the bundled local custom MCP server exposes `posts_list`/`posts_get`; no credentials or network are needed. Tests use this path.
- **Notion live proof:** connect the Notion preset under Integrations. The Notion adapter calls the connected Notion database query/search tool via the SDK, maps each page's title, date, summary and body to a blog post, and falls back to local posts with a visible notice if Notion is absent or the tool is unavailable. The repository docs only verified `notion-get-self` live, so database query tool names are discovered or supplied via `NOTION_POSTS_TOOL` rather than invented in code.
- **Mastodon live proof (judge-usable):** connect the Mastodon preset under Integrations; the SDK discovers the instance's RFC 8414 metadata, runs PKCE with the app the local Mastodon MCP server registered, and stores tokens in the vault. Mastodon post pages render at `/status/:id` through `mastodon_get_post`. **Sign out** under Integrations disconnects and clears the stored tokens. Each judge signs in with their own Mastodon account; there is no provider app-review gate.
- **Gmail live proof (presenter-only):** with `GMAIL_CLIENT_ID`/`GMAIL_CLIENT_SECRET` set, connect the Gmail preset under Integrations; the SDK discovers Google's RFC 8414 authorization server metadata, runs PKCE with the pre-registered desktop client, and stores tokens in the vault. Gmail message pages render at `/mail/:id` through `gmail_get_message`. **Sign out** under Integrations disconnects and clears the stored tokens. Judges do not need this: without the env vars the Gmail preset is not offered.
- **GitHub feedback live proof:** connect the GitHub preset under Integrations and submit `/feedback`. The adapter uses the connected GitHub tool that creates issues (discovered or supplied via `GITHUB_ISSUE_TOOL`). The repository docs verified `get_me` live; issue tool names are not hardcoded.

## Screens and MVP criteria

| Screen / flow | Criteria demonstrated |
|---|---|
| **Blog pages** — home, post, feedback | S4 blog skin; content and feedback delivered over MCP, no provider-specific SDK code in the UI |
| **Integrations — connect MCP servers** — presets (local custom, GitHub, Notion, Gmail, Mastodon) plus generic **Connect by URL** | S3.1 multiple independent MCP servers; S3.2 one SDK handles every authorization flow; S3.6 any compatible server connects by URL with optional client data |
| **Authorization panel** — opens the SDK-generated authorization URL and polls the local loopback callback | S3.2 PKCE/discovery/DCR/pre-registered flow driven by the same SDK; S3.5 tokens stay server-side |
| **Connected servers and token status** — stored/refreshable status and **Refresh token** | S3.5 encrypted vault storage, refresh, per-connection isolation; no token values in browser responses |
| **Discover and call tools** — tool list with schemas, JSON arguments form, result viewer | S3.4 programmatic `tools/list` and `tools/call`; S3.3 deterministic, no AI |
| **No AI anywhere** — banner, `/health` reports `aiInvolved: false` | S3.3 no AI model or AI service |

## Smoke check (offline, deterministic)

Starts the local custom MCP server, the local OAuth test fixture, an in-process auth-gated MCP server, a GitHub issue stand-in, and the web sample server, then exercises the app end-to-end without network access:

```bash
node examples/web-sample/scripts/smoke.ts
```

It verifies the blog home/post pages from the local custom server, the Integrations page, feedback blocked without GitHub and filed through a connected GitHub stand-in, generic URL connect, `tools/list`, `tools/call`, OAuth discovery/PKCE through the API, encrypted vault storage with no token leakage in API responses, token refresh rotation, and disconnect. Prints `PASS` or `FAIL` and exits `0` or non-zero.

## Tests

```bash
node --test examples/web-sample/test/*.test.ts
```

Deterministic `node:test` tests use the same local fixtures and a temporary vault directory outside the worktree. They cover the local blog flow, Notion adapter + safe markdown + fallback, feedback connected/unconnected, Integrations endpoints, the Mastodon preset (signed-out button, 30-post list, post page, sign-out, token rejection and error redaction), and the original OAuth/vault/tool flows.
