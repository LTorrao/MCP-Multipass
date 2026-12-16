# TypeScript Web Sample (MCP Multipass MVP)

A conventional local web page plus a tiny zero-dependency Node HTTP server (Node 24 runs `.ts` directly via type stripping). The browser talks only to the local backend; the backend uses the existing `@mcp-multipass/sdk-js` SDK for every authorization flow, token vault operation, tool discovery, and tool invocation. **No AI model or AI service is involved.**

## Run locally

From the repository root (Node 24, no npm install required):

```bash
# 1. Start the deterministic local custom MCP server (no auth)
PORT=8786 node examples/custom-mcp-server/src/server.ts

# 2. Optional: start the local OAuth test fixture and an auth-gated MCP server
PORT=8787 node tests/fixtures/oauth-test-server/src/server.ts
# (the smoke script starts its own in-process auth-gated MCP server)

# 3. Start the web sample
node examples/web-sample/src/server.ts
# open http://127.0.0.1:8800
```

Environment variables are read from the process environment and `examples/web-sample/.env.local` (process env wins). Create `examples/web-sample/.env.local` locally for secrets; never commit it.

- `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`: GitHub OAuth App credentials for the pre-registered GitHub MCP path. Create a GitHub OAuth App with a loopback callback (`http://127.0.0.1:<port>/callback`); the SDK uses an ephemeral loopback port by default, or set `WEB_SAMPLE_CALLBACK_URL` to a fixed one.
- Notion uses dynamic client registration discovered from the Notion MCP server; no credentials are configured in code.
- `PORT` (default `8800`), `HOST` (default `127.0.0.1`), `LOCAL_MCP_URL`, `WEB_SAMPLE_VAULT_DIR`, `WEB_SAMPLE_CALLBACK_URL`.

The token vault defaults to `~/.mcp-multipass/web-sample/` (`vault.key` + encrypted `vault.json`). Token values are never returned by the API or exposed to the browser.

## Screens and MVP criteria

| Screen / flow | Criteria demonstrated |
|---|---|
| **1. Connect MCP servers** — presets (local custom, GitHub, Notion) plus a generic **Connect by URL** form | S3.1 multiple independent MCP servers; S3.2 one SDK handles every authorization flow; S3.6 any compatible server connects by URL with optional client data, no provider-specific code |
| **Authorization panel** — opens the SDK-generated authorization URL and polls the local loopback callback | S3.2 PKCE/discovery/DCR/pre-registered flow driven by the same SDK; S3.5 tokens stay server-side |
| **2. Connected servers and token status** — shows stored/refreshable status and **Refresh token** | S3.5 encrypted vault storage, refresh, per-connection isolation; no token values in browser responses |
| **3. Discover and call tools** — tool list with schemas, JSON arguments form, result viewer | S3.4 programmatic `tools/list` and `tools/call`; S3.3 deterministic, no AI |
| **No AI anywhere** — banner, `/health` reports `aiInvolved: false` | S3.3 no AI model or AI service |

## Smoke check (offline, deterministic)

Starts the local custom MCP server, the local OAuth test fixture, an in-process auth-gated MCP server, and the web sample server, then exercises the API end-to-end without network access:

```bash
node examples/web-sample/scripts/smoke.ts
```

It verifies generic URL connect, `tools/list`, `tools/call`, OAuth discovery/PKCE through the API, encrypted vault storage with no token leakage in API responses, token refresh rotation, and disconnect. Prints `PASS` or `FAIL` and exits `0` or non-zero.

## Tests

```bash
node --test examples/web-sample/test/*.test.ts
```

Deterministic `node:test` tests use the same local fixtures and a temporary vault directory outside the worktree.
