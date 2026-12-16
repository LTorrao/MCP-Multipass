# MCP Multipass — Architecture

Phase 0 component architecture. Grounded in `README.md` (authoritative brief) and the sprint task list in `odd/tasks/mvp-sprint.md`. This document describes the MVP sprint architecture; the README repository tree names the long-term target, of which only the sprint scope is built now.

## Design principles

- AI-independent by design: no AI model or AI service participates in any flow.
- Open-source, vendor-neutral (Apache 2.0).
- Native compatibility with existing MCP servers over Streamable HTTP.
- No mandatory centralized infrastructure; fully self-hosted.
- Security and privacy by design (see `docs/SECURITY_MODEL.md`).
- Minimal integration code for application developers; criterion 6 ("connect by URL, no provider-specific code") validates the core premise.

## Components

The framework is organized into the components below. Package names refer to the TypeScript monorepo (see Monorepo layout); the C# and C++ tiers implement the same conceptual components natively at reduced scope.

| Component | Responsibility |
|---|---|
| **Universal SDK** | Application-facing entry point (`Multipass`): `connect`, `tools.list`, `tools.call`; owns configuration (app name, callback URL) and orchestrates the other components. |
| **OAuth Engine** | Authorization discovery and flows: protected-resource metadata (`/.well-known/oauth-protected-resource`), authorization-server metadata, dynamic client registration where supported, pre-registered client fallback, authorization code + PKCE, callback handling, token exchange, refresh. |
| **Token Vault** | Encrypted storage of access/refresh tokens, keyed per resource server (per-user, per-application isolation); token lifecycle: refresh, expiry, revocation handling. |
| **Service Discovery** | Resolves an MCP server URL into its authorization requirements (no auth, discoverable auth, pre-registered client) and selects a supported registration method; resolves capability/tool listings once connected. |
| **Universal MCP Client** | MCP transport over Streamable HTTP, independent of any provider: session establishment, `tools/list`, `tools/call`, protocol-level error handling. |

The Universal SDK orchestrates: given `multipass.connect({ url })`, service discovery resolves authorization requirements, the OAuth engine runs the flow, the token vault stores credentials, and the universal MCP client establishes the session and lists tools.

## Three native SDK tiers

One conceptual architecture, three native implementations with explicit parity tiers (sprint decision S4, "Accept recommended split"):

| Tier | Language | Scope |
|---|---|---|
| **TypeScript reference SDK** | TypeScript on Node.js 24 | **Full scope — all six MVP criteria.** MCP transport (Streamable HTTP), OAuth discovery (protected-resource + authorization-server metadata), dynamic client registration where supported, pre-registered fallback, PKCE, token vault (encrypted, isolated), token refresh, tools list/call. |
| **C# SDK** | C# / .NET (9/10) | **Core subset.** Connect to a server URL, OAuth 2.1 authorization code + PKCE with a pre-registered client, token storage and refresh, tools list/call, implemented natively in .NET. |
| **C++ Unreal plugin** | C++ on Unreal Engine 5.7 | **Minimal credible subset.** Connect, OAuth PKCE with a pre-registered client, token storage and refresh, tools list/call, using Unreal's HTTP and JSON modules with a loopback callback. |

Rules:

- The TypeScript SDK is the reference: it defines the semantics, package boundaries, and test conformance baseline the other tiers reduce.
- The C# and C++ tiers are sprint sample SDKs proving native, non-AI, non-Node consumption — not the full Phase 10 SDK effort.
- No tier embeds another language runtime; each is native in its own toolchain.
- Shared semantics (authorization state machine, token isolation rules, PKCE requirements) are specified once in `docs/SPECIFICATION.md` and `docs/SECURITY_MODEL.md` and must not diverge between tiers.

## Browser applications: backend-for-frontend

Browser CORS restrictions and the need for server-side token security mean web samples do not hold tokens in the browser. A web application uses a **backend-for-frontend (BFF)**:

- The BFF owns the OAuth engine and token vault; it performs authorization-server discovery, client registration, token exchange, refresh, and encrypted token storage.
- The browser holds only a session with the BFF; MCP tool calls are proxied (`tools.list` / `tools.call`) through the BFF.
- The BFF applies the security model's network restrictions (SSRF, endpoint validation) because it is the component that talks to external MCP servers.
- Local and loopback callbacks are permitted for native samples (desktop, Unreal loopback callback); the BFF pattern applies to the web sample.

This keeps "fully self-hosted deployment without dependence on a centralized commercial gateway" (README technical choices).

## Monorepo layout

Sprint scope of the README's proposed monorepo structure (decision S6, "Monorepo as proposed"):

```
MCP-Multipass/
├── README.md
├── LICENSE                  # Apache 2.0
├── AGENTS.md
├── DEVLOG.md
├── docs/                    # ARCHITECTURE, SPECIFICATION, SECURITY_MODEL, CAPABILITY_SCHEMA (this set)
├── odd/tasks/mvp-sprint.md  # ODD feature task list (authoritative sprint scope)
├── packages/                # TypeScript reference SDK
│   ├── core/                # Shared types, config, orchestration primitives
│   ├── mcp-client/          # Universal MCP client (Streamable HTTP transport, tools list/call)
│   ├── oauth/               # OAuth engine (discovery, registration, PKCE, callback, refresh)
│   ├── discovery/           # Service/authorization discovery
│   ├── token-vault/         # Encrypted token storage and lifecycle
│   └── sdk-js/              # Public SDK entry point (@mcp-multipass/sdk)
├── providers/               # (post-sprint) provider registration guidance — no provider-specific code in the SDK
├── examples/
│   ├── web/                 # TypeScript web sample (proves all six criteria end-to-end)
│   ├── csharp/              # C# sample app (core subset)
│   ├── unreal/              # Unreal C++ sample game (minimal subset)
│   └── custom-mcp-server/   # Local custom MCP server for deterministic tests
├── tests/
│   ├── unit/
│   ├── integration/
│   ├── conformance/
│   ├── interoperability/    # GitHub, Notion, local custom server
│   └── security/
└── infrastructure/          # (post-sprint) docker/deployment
```

Not in this sprint: `oidc`, `registry`, `capability-schema`, `gateway`, `sdk-python`, `react/vue/angular` components, and other Phase 5–10 packages from the README tree. The C# SDK + sample and Unreal plugin + sample live outside `packages/` (they are not npm packages); their exact locations are decided by tasks T6/T7.

## Relation to the roadmap

This architecture covers Phases 1–4 (MCP client, universal authorization, token vault, JS SDK) at MVP fidelity, plus the cross-language tier split. `docs/CAPABILITY_SCHEMA.md` outlines Phase 9; the hosted registry (Phase 6) and OIDC federation (Phase 8) are explicitly out of sprint scope.
