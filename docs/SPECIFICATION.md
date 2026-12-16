# MCP Multipass — Specification

Normative specification for the MVP sprint, grounded in `README.md` and `odd/tasks/mvp-sprint.md` (specs S1–S8). Where this document quotes the README or the specs, those quotes are exact and authoritative.

## Submission and delivery (S1, S2)

- Deliverable: a working MVP demo and public repository; demo form is a recorded video plus a repository that reviewers can clone and run locally following the README, without a hosted service.
- Submission deadline: Sunday, December 20, 2026, 11:59 PM PST (Monday, December 21, 2026, 07:59 UTC).
- Internal ready-by target: Saturday, December 19, 2026, 12:00 PM PST (20:00 UTC) — one day of buffer.
- `README.md` is the authoritative starting brief for the project.

## MVP acceptance criteria (S3)

The first MVP must demonstrate all six criteria:

| # | Criterion | Acceptance check |
|---|---|---|
| S3.1 | A conventional website can connect to multiple independent MCP servers. | The TypeScript web sample connects two or more distinct MCP servers (e.g. GitHub, Notion, local custom) within one application session. |
| S3.2 | The same SDK handles their authorization flows. | One SDK (`@mcp-multipass/sdk`) drives authorization for every connected server, including no-auth servers, with no per-provider branching in application code. |
| S3.3 | No AI model or AI service is involved. | Every MVP flow (connect, authorize, list tools, call tool) executes deterministically with no model or AI service call anywhere in the path. |
| S3.4 | The website can discover and invoke MCP tools programmatically. | The application calls `tools.list` and `tools.call` directly and uses the returned tool schemas/results programmatically, with the application deciding which operation to execute. |
| S3.5 | Tokens are stored, refreshed and isolated securely. | Tokens live in an encrypted vault isolated per resource server (and per user/application), refresh works, and no token is exposed to the browser or logged (see `docs/SECURITY_MODEL.md`). |
| S3.6 | A compatible new MCP server can be connected by providing its URL, without writing provider-specific integration code. | Connecting an additional compatible server requires only a URL (and, where applicable, pre-registered client config supplied as data, not code); no provider-specific integration code is written. |

Criterion 6 is the one that validates the core premise of the project.

## Definition of "compatible MCP server" (S3.6)

An MCP server reachable over Streamable HTTP that either:

1. requires no authorization, or
2. advertises OAuth protected-resource metadata that resolves to an authorization server with a supported client registration method (dynamic registration or a pre-registered client), or
3. accepts a pre-registered OAuth client configured for that server.

No provider-specific code is written for it.

## Universal authorization state machine

The framework implements one generic authorization state machine, identical in semantics across all three SDK tiers (C# and C++ implement the subset they support through the same states):

```
User selects a service
          │
          ▼
Resolve MCP server URL
          │
          ▼
Connect to MCP server
          │
          ▼
Authorization required? ── No ──► Connected
          │
         Yes
          │
          ▼
Discover resource metadata
          │
          ▼
Discover authorization server
          │
          ▼
Resolve client registration
          │
          ▼
Generate PKCE challenge and state
          │
          ▼
Redirect user to authorization server
          │
          ▼
User authenticates and grants consent
          │
          ▼
Receive authorization callback
          │
          ▼
Validate response and exchange code
          │
          ▼
Securely store tokens
          │
          ▼
Establish MCP session
          │
          ▼
Discover available capabilities
          │
          ▼
Service ready for application use
```

State requirements:

- **Connect to MCP server**: Streamable HTTP transport. A 401/authorization-required response drives the flow into metadata discovery.
- **Discover resource metadata**: OAuth protected-resource metadata per MCP authorization. If the server requires no authorization, skip to Connected.
- **Resolve client registration**: select a supported method in order — dynamic client registration where the authorization server supports it; otherwise a pre-registered client supplied as configuration data for that server.
- **Generate PKCE challenge and state**: PKCE (`S256`) is mandatory in every authorization flow (see `docs/SECURITY_MODEL.md`). State parameter is random and validated on callback.
- **Validate response and exchange code**: validate `state`, verify the callback, exchange the authorization code with the PKCE verifier.
- **Securely store tokens**: store in the token vault isolated per resource server. Refresh uses the stored refresh token; expired/revoked tokens trigger lifecycle handling.
- **Establish MCP session / discover capabilities**: session over Streamable HTTP, then tool discovery (`tools/list`) and invocation (`tools/call`).

## Native SDK tiers (S4)

| Tier | Required scope |
|---|---|
| **TypeScript reference SDK** | Full six criteria: MCP transport, OAuth discovery, dynamic client registration where supported, pre-registered fallback, PKCE, token vault (encrypted, isolated), refresh, tools list/call. |
| **C# SDK + sample app** | Core subset: connect to a server URL, OAuth 2.1 authorization code + PKCE with a pre-registered client, token storage and refresh, tools list/call, implemented natively in .NET. |
| **C++ Unreal plugin + sample game** | Minimal credible subset: connect, OAuth PKCE with a pre-registered client, token storage and refresh, tools list/call, using Unreal's HTTP and JSON modules with a loopback callback. |

Sample projects are exactly three: TypeScript web app, C# application, Unreal Engine C++ game — each connects, authorizes, lists tools, and calls a tool.

## Interoperability targets (S5)

| Target | Path | Role |
|---|---|---|
| **GitHub** | GitHub OAuth App (recommended): user creates an OAuth App (Client ID + Secret + loopback callback) and the framework runs the real OAuth flow. | Real OAuth provider with pre-registered client. |
| **Notion** | Notion remote MCP server (MCP-native service; user has a Notion account). | MCP-native service with discoverable authorization. |
| **Local custom MCP server** | Repo-local custom MCP server (task T3). | Deterministic testing of no-auth and OAuth paths without external dependencies. |

Real-world interoperability across providers with different registration and authorization policies is the principal unresolved question; the MVP tests it early against these three targets.

## Local test fallback

External providers are not reliable test dependencies. For deterministic tests (unit, integration, conformance, security):

- The local custom MCP server (T3) runs locally over Streamable HTTP and exercises: no-auth connection, tools list/call, and error paths.
- A local OAuth test fallback (T3) provides a local authorization server supporting discovery metadata, authorization code + PKCE, and (where exercised) dynamic client registration, so the full state machine runs offline against `localhost`.
- Interoperability tests against GitHub and Notion are separate from deterministic tests and must not be required for the local deterministic suite to pass.
- Network restrictions in the security model must explicitly allow loopback for local tests while blocking non-allowed hosts (see `docs/SECURITY_MODEL.md`).

## Technical environment (S7)

Observed toolchain: Node v24.15.0, npm 11.12.1; .NET SDK 9.0.320 and 10.0.403; Unreal Engine 5.7 at `C:/Program Files/Epic Games/UE_5.7`; Python 3.14.4; git 2.52.0. No standalone `g++`, `cl`, or `cmake` on PATH — the C++ build path uses Unreal's bundled toolchain and must be verified (task T7).

## Out of scope for the sprint

React/Vue/Angular components (Phase 5), hosted open service registry (Phase 6), full OpenID Connect federation (Phase 8), production Universal Capability Schema implementation (Phase 9), broader Python/C++/.NET/mobile SDKs (Phase 10). The C# and C++ deliverables are sprint sample SDKs, not the full Phase 10 effort.
