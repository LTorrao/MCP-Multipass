# MCPMultipass — Unreal Engine 5.9 plugin (C++)

Minimal credible C++ subset of the MCP Multipass SDK for Unreal Engine 5.9 (see `odd/tasks/mvp-sprint.md` T7 / S3–S5). It mirrors the TypeScript reference SDK behavior: connect to MCP servers over Streamable HTTP, OAuth 2.1 authorization code + PKCE S256 with a loopback callback, encrypted per-connection token storage with refresh, and `tools/list` / `tools/call` using Unreal's HTTP and JSON modules.

The plugin lives inside the sample project at `examples/unreal-sample/Plugins/MCPMultipass` so Unreal packages it into the game. The former `packages/unreal-plugin` directory is now only a pointer.

## Layout

```
MCPMultipass.uplugin
Source/MCPMultipass/
  MCPMultipass.Build.cs          # Core, CoreUObject, Engine, HTTP, Json, JsonUtilities, Sockets, Networking
  Public/
    McpTypes.h                   # errors, token set, profile, tool, call result, metadata
    McpProfiles.h                # github / notion / URL-only profiles
    McpDiscovery.h               # URL policy, RFC 9728 + RFC 8414 discovery, WWW-Authenticate
    McpOAuth.h                   # PKCE S256, state, authorization URL, token exchange/refresh, DCR
    McpLoopbackCallbackServer.h  # 127.0.0.1 loopback HTTP callback listener
    McpTokenVault.h              # AES-256-GCM encrypted per-connection vault
    McpJsonRpcClient.h           # Streamable HTTP JSON-RPC 2.0 (+ SSE responses)
    McpMultipass.h               # connect / list / call / refresh / disconnect facade
    McpHttp.h, McpJson.h, McpPlatform.h, McpSecureRandom.h, McpAesGcm.h, McpSha256.h
  Private/*.cpp
```

## Build

Requires Unreal Engine 5.9 (`X:/UnrealEngine-5.9.0-preview-1` on this machine; adjust otherwise). The plugin is built as part of the sample project in `examples/unreal-sample`:

```bat
"X:\UnrealEngine-5.9.0-preview-1\Engine\Build\BatchFiles\Build.bat" UnrealSampleEditor Win64 Development -Project="X:\MCP-Multipass\examples\unreal-sample\UnrealSample.uproject" -WaitMutex
```

Game target:

```bat
"X:\UnrealEngine-5.9.0-preview-1\Engine\Build\BatchFiles\Build.bat" UnrealSample Win64 Development -Project="X:\MCP-Multipass\examples\unreal-sample\UnrealSample.uproject" -WaitMutex
```

Verified on this machine against UE 5.9.0-preview-1: both `UnrealSampleEditor Win64 Development` and `UnrealSample Win64 Development` compile and link with exit code 0. UE 5.9 compatibility changes: `BuildSettingsVersion.V8` and `EngineIncludeOrderVersion.Unreal5_9`, `FCoreDelegates::GetOnPostEngineInit()`, and `FJsonObject::Values` iteration that works with UE 5.9's shared-string keys.

## Usage

```cpp
#include "McpMultipass.h"
#include "McpProfiles.h"

// Blocking API: run on a background thread, never on the game thread.
Async(EAsyncExecution::Thread, []()
{
    FMcpMultipassOptions Options;
    Options.AppName = TEXT("MyGame");
    Options.OnAuthorizationUrl = [](const FString& Url)
    {
        UE_LOG(LogTemp, Display, TEXT("Open this URL to authorize: %s"), *Url);
    };
    FMcpMultipass Multipass(Options);

    FMcpConnectionProfile Profile;
    FMcpError Error;
    if (!McpResolveProfile(TEXT("https://example.com/mcp"), Profile, Error)) { /* handle */ }

    FString ConnectionId;
    if (!Multipass.Connect(Profile, ConnectionId, Error)) { /* handle */ }

    TArray<FMcpTool> Tools;
    if (Multipass.ListTools(ConnectionId, Tools, Error)) { /* use Tools */ }

    FMcpCallResult Result;
    if (Multipass.CallTool(ConnectionId, TEXT("echo"), nullptr, Result, Error)) { /* use Result */ }

    Multipass.Disconnect(ConnectionId);
});
```

Profiles:

- `McpResolveProfile(TEXT("github"))` — pre-registered client from `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`.
- `McpResolveProfile(TEXT("notion"))` — dynamic client registration when the authorization server advertises `registration_endpoint`.
- `McpResolveProfile(Url)` — generic URL-only profile; any compatible Streamable HTTP MCP server works without provider-specific code.

## OAuth and token storage

- Flow: 401 challenge → protected-resource metadata (RFC 9728, honoring `WWW-Authenticate resource_metadata`) → authorization server metadata (RFC 8414) → dynamic client registration when advertised, otherwise pre-registered client → PKCE S256 + random `state` → loopback callback (`http://127.0.0.1:<port>/callback`, ephemeral port unless `CallbackUrl` sets one) → token exchange with `resource` (RFC 8707).
- Callback validation: OAuth errors surfaced, `state` checked, optional `iss` binding (RFC 9207), `code` required.
- Refresh: tokens within 60 s of expiry are refreshed before a call; a 401 triggers one refresh-and-retry; a second 401 deletes the stored tokens.
- Vault: JSON document (`~/.mcp-multipass/vault.json` by default) with one AES-256-GCM entry per connection id. The connection id is bound as GCM additional authenticated data, so entries cannot be swapped between connections. Key resolution order: explicit key override → `MCP_MULTIPASS_VAULT_KEY` env var → `~/.mcp-multipass/vault.key` (generated as base64 of 32 random bytes, restricted permissions where supported). Material that is base64 of exactly 32 bytes is used directly; anything else is hashed with SHA-256. Keys and plaintext tokens are never written to the vault file or logs.
- AES-256-GCM and SHA-256 are self-contained (`McpAesGcm.h`, `McpSha256.h`, no OpenSSL or platform-hash dependency; `FPlatformMisc::GetSHA256Signature` is a stub that asserts "No SHA256 Platform implementation" in UE 5.7). Both were verified standalone with the MSVC compiler against Node `crypto` vectors (AES-GCM: encrypt, decrypt, tag tamper, AAD tamper; SHA-256: empty, `abc`, 448-bit, one million `a`, streaming).

## Notes and limitations

- Blocking calls use `FHttpModule`; completions are delivered on the game thread, so `FMcpMultipass` must be called from a background thread while the engine tick loop runs. Game-thread calls fail fast with code `game_thread_blocked`.
- Responses support `application/json` and `text/event-stream` (SSE `data:` blocks) and MCP session headers (`mcp-session-id`, `mcp-protocol-version`).
- Not implemented (out of the minimal subset): server-initiated SSE streams, sampling/roots/prompts/resources, tool schema validation.
- Unverified: live interactive OAuth consent against GitHub/Notion in a running editor session (the full flow was verified against the local OAuth fixture and auth-gated MCP server).
