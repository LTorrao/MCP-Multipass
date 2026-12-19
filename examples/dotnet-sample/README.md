# MCP Multipass C# sample app

Console app demonstrating the native C# SDK (S4): connect to an MCP server URL, authorize with OAuth 2.1 PKCE when required, list tools, and call a tool. No AI model or AI service is involved.

## Run against the local custom MCP server (no authorization)

Terminal 1 — start the deterministic local fixture from the repository root:

```bash
node examples/custom-mcp-server/src/server.ts
```

Terminal 2 — run the sample from the repository root:

```bash
dotnet run --project examples/dotnet-sample
```

Default behavior connects to `http://127.0.0.1:8786/mcp`, lists the `echo`, `time`, and `list_files` tools, and calls `echo` with `hello from dotnet sample`. Use `--message` to change the echo text:

```bash
dotnet run --project examples/dotnet-sample -- --message "hello from C#"
```

To use a different server URL, vault location, or tool:

```bash
dotnet run --project examples/dotnet-sample -- \
  --url http://127.0.0.1:8786/mcp \
  --vault-dir "$TMPDIR/mcp-multipass-vault" \
  --tool list_files \
  --args '{"path":"."}'
```

## Run against GitHub MCP with zero configuration (device flow)

No client secret and no loopback callback are needed: the sample uses the GitHub OAuth App device authorization grant (RFC 8628) with the public client id embedded in the sample.

```bash
dotnet run --project examples/dotnet-sample -- --github-device
```

The sample prints `https://github.com/login/device` and a short user code, opens the browser unless `--no-browser` is set, waits for approval, stores the token encrypted in the vault (connection id `github`), then lists the GitHub tools and calls one. Subsequent runs reuse the stored token until it expires. The OAuth App must have **Enable Device Flow** turned on in its GitHub settings. Set `GITHUB_CLIENT_ID` to override the embedded public client id (no secret is ever required for this path).

## Run against GitHub MCP (pre-registered OAuth App loopback flow)

Create a GitHub OAuth App with a loopback callback (`http://127.0.0.1:<port>/callback`; the loopback port is chosen at runtime) and supply its credentials through the environment. Do not commit secrets.

```bash
export GITHUB_CLIENT_ID="your-client-id"
export GITHUB_CLIENT_SECRET="your-client-secret"
dotnet run --project examples/dotnet-sample -- --github
```

The sample discovers GitHub's protected-resource metadata, starts a loopback callback listener, prints the authorization URL (and attempts to open it in the default browser unless `--no-browser` or `MCP_NO_BROWSER=1`), exchanges the code server-side with PKCE, stores encrypted tokens in the vault, lists the GitHub tools, and calls a tool. Choose a specific tool from the listed output:

```bash
dotnet run --project examples/dotnet-sample -- --github --tool <tool_name> --args '{"owner":"octocat","repo":"hello-world"}'
```

By default it calls `echo` if present, otherwise the first listed tool with `{}` arguments; pass `--tool` and `--args` for real provider tools.

## Run against any compatible OAuth MCP server

Supply the pre-registered client as environment data; no provider-specific code is needed:

```bash
export MCP_CLIENT_ID="your-client-id"
export MCP_CLIENT_SECRET="your-client-secret"
dotnet run --project examples/dotnet-sample -- --url https://service.example.com/mcp
```

Optional `MCP_SCOPES` (space/comma separated), `MCP_RESOURCE`, and `MCP_CONNECTION_ID` are also honored. Notion is available with `--notion` (dynamic client registration where supported).

## Options and environment

| Option | Purpose |
|---|---|
| `--url <url>` | Generic MCP server URL (default `MCP_SERVER_URL` or `http://127.0.0.1:8786/mcp`). |
| `--github` / `--notion` | Use the built-in `github` / `notion` profile. |
| `--github-device` | Connect to GitHub MCP with the device flow (public client id, no secret). |
| `--connection <id>` | Override connection id (vault isolation key). |
| `--tool <name>` | Tool to call. |
| `--message <text>` | Echo tool message. |
| `--args <json>` | JSON object arguments for the tool call. |
| `--vault-dir <dir>` | Store `vault.key` and `vault.json` in this directory. |
| `--no-browser` | Print the authorization URL without opening a browser. |
| `--help` | Print usage. |

| Environment variable | Purpose |
|---|---|
| `MCP_SERVER_URL`, `MCP_PROFILE` | Default target selection. |
| `MCP_CLIENT_ID`, `MCP_CLIENT_SECRET`, `MCP_SCOPES`, `MCP_RESOURCE` | Pre-registered OAuth client data. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub OAuth App credentials for `--github`. |
| `MCP_MULTIPASS_VAULT_KEY` | Vault key material (base64 32 bytes or passphrase hashed with SHA-256). |
| `MCP_VAULT_DIR`, `MCP_VAULT_FILE`, `MCP_VAULT_KEY_FILE` | Vault storage locations. |
| `MCP_NO_BROWSER=1` | Do not auto-open the browser. |

The default vault lives at `~/.mcp-multipass/vault.json` with its key at `~/.mcp-multipass/vault.key` (mode `0600` on POSIX). Tokens are encrypted at rest with AES-256-GCM and are never printed by the sample.
