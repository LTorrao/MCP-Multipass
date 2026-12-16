# MCP Multipass C# SDK (core subset)

Native .NET SDK implementing the C# sprint subset (S4, S3-S5) with zero NuGet dependencies:

- Streamable HTTP MCP client (`initialize`, `tools/list`, `tools/call`, `ping`) with both `application/json` and `text/event-stream` response parsing, session and protocol headers.
- OAuth 2.1 authorization code flow with PKCE (`S256`), random single-use `state`, loopback callback listener, server-side code exchange, refresh token rotation, and protected-resource / authorization-server metadata discovery.
- Pre-registered client support (`ClientConfig`) plus dynamic client registration where the authorization server advertises `registration_endpoint`.
- Encrypted token vault using AES-256-GCM with AAD-bound per-connection isolation and atomic refresh rotation persistence.
- Generic URL connections with no provider-specific code; GitHub and Notion profiles are data in `ProfileResolver`.

Target framework: `net9.0`. Uses only `System.Net.Http`, `System.Text.Json`, and `System.Security.Cryptography` (`AesGcm`).

## Layout

```
packages/sdk-dotnet/
  src/McpMultipass.Sdk/     SDK library (namespace McpMultipass)
  tests/McpMultipass.Sdk.Tests/  console test runner (no xUnit/NuGet)
```

## Build and test

Run from the repository root:

```bash
dotnet build packages/sdk-dotnet/src/McpMultipass.Sdk/McpMultipass.Sdk.csproj
dotnet run --project packages/sdk-dotnet/tests/McpMultipass.Sdk.Tests/McpMultipass.Sdk.Tests.csproj
```

The test runner prints `PASS`/`FAIL` per test and exits `0` only when all tests pass. It spawns the repo-local Node fixtures (`examples/custom-mcp-server` and `tests/fixtures/oauth-test-server`) on free loopback ports and creates all vault scratch files under the system temp directory, deleting them in teardown. Node must be available on `PATH`.

## Quick usage

```csharp
using System.Text.Json.Nodes;
using McpMultipass;

var multipass = new Multipass(new MultipassOptions
{
    AppName = "My App",
    VaultOptions = new TokenVaultOptions
    {
        KeyFilePath = "/path/outside/repo/vault.key",
        VaultFilePath = "/path/outside/repo/vault.json",
    },
});

// No-auth server: connect by URL only.
var connectionId = await multipass.ConnectAsync(new ConnectionTarget
{
    Url = "http://127.0.0.1:8786/mcp",
});

// OAuth server with a pre-registered client supplied as data.
// var oauthId = await multipass.ConnectAsync(
//     new ConnectionTarget { Url = "https://api.githubcopilot.com/mcp/" },
//     new ConnectOptions { Client = new ClientConfig { ClientId = "...", ClientSecret = "..." } });

var tools = await multipass.Tools.ListAsync(connectionId);
var result = await multipass.Tools.CallAsync(
    connectionId,
    "echo",
    new JsonObject { ["message"] = "hello" });
Console.WriteLine(result.Content?.FirstOrDefault()?.Text);
```

## Configuration

| Setting | Purpose |
|---|---|
| `MCP_MULTIPASS_VAULT_KEY` | Vault key material. A base64 32-byte value is used directly; other text is hashed with SHA-256. |
| `MCP_VAULT_KEY_FILE` / `TokenVaultOptions.KeyFilePath` | Vault key file fallback (default `~/.mcp-multipass/vault.key`, generated with mode `0600` on POSIX). |
| `MCP_VAULT_FILE` / `TokenVaultOptions.VaultFilePath` | Encrypted vault JSON file (default `~/.mcp-multipass/vault.json`). |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Pre-registered GitHub OAuth App credentials for the `github` profile. Never commit real values. |
| `MultipassOptions.Env` | Injectable environment dictionary for profiles and vault key lookup. |

Tokens are never written to logs or error messages; vault entries are encrypted with AES-256-GCM and bound to the connection id via AAD. Each connection only uses the token stored for that exact resource server.

## Errors

- `AuthRequiredException`: MCP endpoint returned HTTP 401 (carries `WWW-Authenticate` and extracted `ResourceMetadataUrl`).
- `DiscoveryException`: invalid/disallowed endpoint URL, missing protected-resource metadata, or unavailable authorization-server metadata.
- `OAuthException`: callback validation, token exchange, refresh, or registration failure.
- `MultipassException`: unsupported registration configuration (for example, no dynamic registration and no pre-registered client), unknown connection, or MCP protocol failure.
- `TokenVaultException`: vault key/file or decryption failure.

## Scope

This is the sprint C# core subset. Browser/UI components, OIDC identity federation, a hosted registry, and the Universal Capability Schema are out of scope for this sprint. See `docs/SPECIFICATION.md` and `docs/SECURITY_MODEL.md`.
