# MCP Multipass — Newcomer Guide

A complete walkthrough from cloning the repository to running all three platforms (TypeScript web sample, C# sample, Unreal Engine sample).

## 0. Get the code

```bash
git clone https://github.com/LTorrao/MCP-Multipass.git
cd MCP-Multipass
git checkout main
```

Everything described in the README lives on the **`main`** branch. Note: the sample commands in the repo docs use `X:\MCP-Multipass` as an example path — replace it with your clone path.

## 1. Understand the mental model (10 minutes of reading)

Read in this order:

1. `README.md` — top sections ("What is MCP Multipass", "Run the MVP locally", "What the MVP proves"). It is the authoritative brief.
2. `docs/ARCHITECTURE.md` — how the pieces fit.
3. `docs/SECURITY_MODEL.md` — how the token vault and OAuth protections work.
4. `docs/SPECIFICATION.md` and `docs/CAPABILITY_SCHEMA.md` — deeper detail, optional at first.

**The one idea:** MCP is normally used by AI agents; MCP Multipass uses the same MCP protocol and OAuth stack from ordinary software (a website, a C# app, a game), with **no AI involved**. A single SDK does discovery, authorization, token storage/refresh, and tool listing/calling for any compatible MCP server.

**The repo layout:**

| Path | What it is |
|---|---|
| `packages/core`, `discovery`, `oauth`, `mcp-client`, `token-vault`, `sdk-js` | TypeScript reference SDK (the full six MVP criteria) |
| `packages/sdk-dotnet` | Native C# SDK (core subset) |
| `examples/unreal-sample/Plugins/MCPMultipass` | Native Unreal C++ plugin (minimal subset) |
| `examples/web-sample` | TypeScript web sample (browser page + tiny Node server) |
| `examples/dotnet-sample` | C# console sample |
| `examples/unreal-sample` | Unreal Engine 5.9 C++ sample project |
| `examples/custom-mcp-server` | Deterministic local MCP server (no auth) used by tests and demos |
| `tests/fixtures/oauth-test-server` | Local OAuth 2.1 test server (PKCE, DCR, refresh) |
| `tests/` | unit, integration, conformance, security, interop suites |
| `docs/DEMO_SCRIPT.md`, `REHEARSAL.md` | Live presentation script and presenter materials |

**The flow every sample follows:** give it an MCP server URL → it discovers the protected-resource/authorization-server metadata → runs OAuth 2.1 authorization code + PKCE with a loopback callback (dynamic client registration where supported, or a pre-registered client from env) → stores tokens encrypted in a per-connection vault → calls `tools/list` and `tools/call` with the stored token, refreshing it when needed.

## 2. Prerequisites

- **Node.js v24+** — required for the TypeScript SDK, web sample, local servers, and test suites. No `npm install` needed for the TypeScript code (zero external dependencies).
- **.NET SDK 9 or 10** — for the C# sample and SDK tests.
- **Unreal Engine 5.9** (Windows) — only for the Unreal sample.
- Optional: a **GitHub OAuth App** (Client ID + Secret) if you want to try the real GitHub MCP server; **Notion** needs no credentials (dynamic client registration).

## 3. Platform 1 — TypeScript web sample (start here)

This is the most complete demonstration of the six MVP criteria.

```bash
# Terminal 1: deterministic local MCP server, no auth
PORT=8786 node examples/custom-mcp-server/src/server.ts

# Terminal 2: the web sample
node examples/web-sample/src/server.ts
```

Open **http://127.0.0.1:8800** in your browser. Then:

1. In **Connect by URL**, enter `http://127.0.0.1:8786/mcp` → connect. It needs no auth; the card shows connected.
2. Click **Tools** on that connection → you should see `echo`, `time`, `list_files`.
3. Run `echo` with a message → the result comes back unchanged (no AI in the loop).
4. Click **Disconnect** to see the connection teardown.

**Try real OAuth providers (optional but recommended):**

- **GitHub (pre-registered client):** create a GitHub OAuth App with callback `http://127.0.0.1:8765/callback`. Create `examples/web-sample/.env.local` (gitignored, never commit) containing the `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` values from that app — see `examples/web-sample/README.md` for the exact keys.
  Restart the web sample, click the **GitHub** preset → browser goes to GitHub consent → approve → you land back on the callback → the connection shows token *stored + refreshable* (never the token value). List tools (about 49) and call e.g. `get_me`.
- **Notion (dynamic client registration, no credentials):** click the **Notion** preset → the SDK discovers Notion's OAuth metadata and registers itself → sign in and approve in the browser → about 75 tools, e.g. `notion-get-self`. The loopback callback waits up to 10 minutes for you to finish signing in.

**Offline checks for this platform:**

```bash
node examples/web-sample/scripts/smoke.ts          # end-to-end API smoke check
node --test examples/web-sample/test/*.test.ts     # web sample tests
```

Vault note: the web sample stores tokens in `~/.mcp-multipass/web-sample/` (`vault.key` + encrypted `vault.json`).

## 4. Platform 2 — C# sample (native .NET SDK)

Keep the local custom MCP server from step 3 running (port 8786), then in another terminal:

```bash
dotnet run --project examples/dotnet-sample
```

Default behavior: connects to `http://127.0.0.1:8786/mcp`, lists `echo`/`time`/`list_files`, calls `echo`.

Try variations:

```bash
dotnet run --project examples/dotnet-sample -- --message "hello from C#"
dotnet run --project examples/dotnet-sample -- --tool list_files --args '{"path":"."}'
```

Real providers:

```bash
# GitHub with zero configuration: device flow, public client id only (no secret)
# Open the printed github.com/login/device URL and enter the short code.
dotnet run --project examples/dotnet-sample -- --github-device

# GitHub with a pre-registered OAuth App loopback flow (set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET)
dotnet run --project examples/dotnet-sample -- --github

# Notion
dotnet run --project examples/dotnet-sample -- --notion

# Any compatible OAuth MCP server with a pre-registered client (set MCP_CLIENT_ID and MCP_CLIENT_SECRET)
dotnet run --project examples/dotnet-sample -- --url https://service.example.com/mcp
```

Use `--no-browser` to just print the authorization URL. The full option/env table is in `examples/dotnet-sample/README.md`. C# SDK tests:

```bash
dotnet run --project packages/sdk-dotnet/tests/McpMultipass.Sdk.Tests/McpMultipass.Sdk.Tests.csproj
# expect: 9/9 tests passed
```

## 5. Platform 3 — Unreal Engine 5.9 sample (native C++ plugin)

**Quickest check — headless smoke test.** Keep the custom MCP server running on 8786, then:

```bat
"X:\UnrealEngine-5.9.0-preview-1\Engine\Build\BatchFiles\Build.bat" UnrealSampleEditor Win64 Development -Project="<your clone>\examples\unreal-sample\UnrealSample.uproject" -WaitMutex

"X:\UnrealEngine-5.9.0-preview-1\Engine\Binaries\Win64\UnrealEditor.exe" "<your clone>\examples\unreal-sample\UnrealSample.uproject" -game -nullrhi -nosound -stdout -unattended -log -mcpsmoketest=http://127.0.0.1:8786/mcp
```

Expected in the log: `MCP SMOKE TEST PASS: 9 tools; echo -> hello from unreal`.

**Interactive run:** open `examples/unreal-sample/UnrealSample.uproject` in Unreal Editor 5.9, place an **MCP Multipass Sample Actor** in the level, set its `Target` to `github`, `notion`, or `http://127.0.0.1:8786/mcp`, then use its Blueprint-callable functions: `Connect` → `ListTools` → `CallTool` → `Disconnect`. Results arrive on the game thread via `OnConnectCompleted` / `OnListToolsCompleted` / `OnCallToolCompleted`.

Caveats from `examples/unreal-sample/README.md`: `AdditionalPluginDirectories` is honored only in editor builds, so run the sample through `UnrealEditor.exe ... -game` rather than the standalone game binary; the headless smoke path is verified, while the interactive editor/Blueprint walkthrough was not exercised on the build machine.

## 6. Run the whole test suite

```bash
node tests/scripts/run-all.ts
```

Expected: **50 tests passing** (unit 32, integration 3, conformance 5, security 8, interop 2), all offline against local fixtures — no real credentials or network required. The C# suite (step 4) adds 8 more.

## 7. Optional extras

- **Live presentation script:** `docs/DEMO_SCRIPT.md` has the shot list, narration, and expected outputs for a live demo.
- **Presenter materials (rehearsal recording):** see `REHEARSAL.md`.

## Troubleshooting

- **"Address already in use"** — a previous local server is still running on 8786/8787/8800; stop it or set `PORT`.
- **GitHub preset says not configured** — `examples/web-sample/.env.local` is missing or the server wasn't restarted after creating it.
- **Callback page fails** — make sure the OAuth App callback URL matches the loopback URL the SDK uses (`http://127.0.0.1:8765/callback`, or set `WEB_SAMPLE_CALLBACK_URL`).
- **Unreal build can't find the plugin** — use the editor target/smoke command above; ensure the `-Project=` path points to your clone.
- **Never commit** `.env.local`, `vault.key`, `vault.json`, or any tokens — all are gitignored.
