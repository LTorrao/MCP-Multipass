# MCP Multipass

An open, embeddable, AI-independent application connectivity framework that uses the growing MCP ecosystem as its native integration infrastructure. Rather than making external services accessible to AI agents, we make the same services accessible to any software developer.

If MCP is the USB-C of AI, why shouldn't it be the USB-C of application connectivity? MCP-Multipass brings standardized service discovery, authorization and interoperability to websites, applications and games through a single SDK. No AI required.

<p align="center">
<img width="1536" height="1024" alt="image" src="https://github.com/user-attachments/assets/5b388860-f66d-4409-8164-468d82f00899" />
  <br>
  <em>Inspired by Luc Besson’s visionary universe and Leeloo’s Multipass in The Fifth Element, with full respect for the intellectual property rights of their respective owners. An independent project of a fan, with no official affiliation or endorsement.</em>
</p>

Integrating external services into websites, applications and games can be tedious. MCP-Multipass simplifies this process by leveraging the Model Context Protocol (MCP). A single SDK handles service discovery, authorization, secure token storage and refresh, and tool discovery and invocation across compatible MCP servers.

**Connect anything. Authorize anywhere. No AI required.**

MCP was designed to give AI applications a universal interface to external services. Our insight is that this universal interface need not be exclusive to AI applications, and may become infrastructure that connects the entire software ecosystem.

An AI model is merely one possible consumer of the protocol. A conventional website, mobile application, desktop application, game engine or enterprise application can also act as an MCP host. MCP Multipass repurposes the infrastructure being developed for AI interoperability into a universal service connectivity and authorization framework for conventional software.

<p align="center">
  <img width="1199" height="1312" alt="image" src="https://github.com/user-attachments/assets/ee40b71d-dcaf-4cb6-a05d-f498998856f0" />
  <br>
  <em></em>
</p>

## Status and submission sprint

MCP Multipass is at **Phase 0 (concept formalization)** moving into an MVP sprint.

| Item | Value |
|---|---|
| Submission deadline | Sunday, December 20, 2026, 11:59 PM PST (Monday, December 21, 2026, 07:59 UTC) |
| Internal ready-by target | Saturday, December 19, 2026, 12:00 PM PST (20:00 UTC) |
| Submission deliverable | Public repository + recorded demo video showing the working MVP and its sample applications |
| Evaluation | Video demo plus a repository that reviewers can clone and run locally following the README |

The submission is a **working MVP demo and public repository**. The demo video is the primary presentation; the repository must be reproducible locally without a hosted service.

## Run the MVP locally

Requirements: Node.js v24+ (no `npm install` needed — the TypeScript code has zero external dependencies), the .NET 9/10 SDK for the C# sample, and Unreal Engine 5.9 for the Unreal sample. All commands run from the repository root.

### Windows one-click downloads (judges)

No Node.js, .NET SDK, Unreal Engine, or environment variables are needed. From the [latest release](https://github.com/LTorrao/MCP-Multipass/releases/latest):

| Download | What you get | Run |
|---|---|---|
| `MCP-Multipass-Windows-Samples.zip` | All three samples in one folder | Extract, double-click `Start-All-Samples.bat` |
| `MCP-Multipass-WebSample-Win64.zip` | Blog website (`WebSample.exe`) | Extract, double-click `WebSample.exe` |
| `MCP-Multipass-WpfRepos-Win64.zip` | WPF desktop app (`WpfRepos.exe`) | Extract, double-click `WpfRepos.exe` |
| `MCP-Multipass-UnrealSample-Win64.zip` | Unreal Engine 5.9 sample game | Extract, run `Windows/UnrealSample.exe` |

The all-in-one bundle also contains `Start-WebSample.bat`, `Start-WpfRepos.bat`, and `Start-UnrealSample.bat` to launch one sample at a time. The web and WPF packages and the all-in-one bundle include a `README.txt`. Build scripts live under `scripts/standalone-web-sample/`, `scripts/standalone-wpf-sample/`, `scripts/standalone-windows-samples/`, and `scripts/standalone-mcp-server/`.

### macOS one-click download (web sample)

The TypeScript web sample is also packaged for macOS (`MCP-Multipass-WebSample-macOS-arm64.zip` and `-x64.zip`) by the `macOS web sample` GitHub Actions workflow (`.github/workflows/macos-web-sample.yml`, run via **Actions → macOS web sample → Run workflow**; optionally pass a release tag to attach the zips). Extract the zip for your Mac's architecture and double-click `WebSample.command`; no Node.js is needed. The launcher removes macOS's download quarantine flag from its own folder before starting, so no `xattr`/`chmod` terminal steps are required; if Finder still warns, right-click `WebSample.command` and choose Open once. The Apple Silicon package is a single-file `WebSample` executable; the Intel package is a folder with a bundled Node runtime (`node-runtime`), the server bundle (`server.cjs`) and the same `WebSample` / `WebSample.command` launchers, because Node single-executable apps crash at startup on Intel macOS (upstream `nodejs/node#62893`). The WPF desktop app and the Unreal game remain Windows-only.

### TypeScript web sample — proves all six criteria

```bash
# Optional deterministic MCP server (no auth)
node examples/custom-mcp-server/src/server.ts

# The web sample: open http://127.0.0.1:8800
node examples/web-sample/src/server.ts
```

Prebuilt Windows download (no Node.js needed): `MCP-Multipass-WebSample-Win64.zip` from GitHub Releases — extract it, double-click `WebSample.exe`, and the blog opens in your browser (build: `scripts/standalone-web-sample/`).

In the browser: connect the local server by URL, use the GitHub/Notion presets, add any compatible MCP server by URL, list and call tools. The GitHub box signs in with the GitHub OAuth device flow (RFC 8628) using the public client id `Ov23li5CgFAjcmhmVZXf` — click **Sign in with GitHub**, open `https://github.com/login/device`, enter the shown code, and approve; no OAuth App registration or client secret is needed (`GITHUB_CLIENT_ID` overrides the public client id). Notion uses dynamic client registration — no credentials to configure.

**Servers vs. the SDK:** MCP Multipass is the client half of MCP (discovery, OAuth, vault, tool calls). MCP is client–server, so tools always live on an MCP server — remote or local. The web sample starts **no local MCP servers by default**: the GitHub, Notion, Hugging Face, Bluesky and Stack Overflow presets are hosted remote MCP servers, the home page shows four MCP-loaded boxes in one row under the site logo — top 3 Hugging Face papers (anonymous), GitHub repositories, Bluesky trending topics and Stack Overflow activity — and nothing is spawned. Set `WEB_SAMPLE_START_LOCAL_SERVERS=1` to opt into the local example servers (offline blog feed, Gmail, Mastodon). See `examples/web-sample/README.md`.

### C# samples (.NET native SDK)

Prebuilt Windows desktop app (no .NET SDK or Node.js needed): `MCP-Multipass-WpfRepos-Win64.zip` from GitHub Releases — extract it and double-click `WpfRepos.exe`; sign in with GitHub from the Integrations panel to list your repositories (build: `scripts/standalone-wpf-sample/`).

```bash
# Start the local custom MCP server first (command above), then:
dotnet run --project examples/dotnet-sample/DotnetSample.csproj -- --url http://127.0.0.1:8786/mcp --no-browser --message "hello from dotnet"
```

See `examples/dotnet-sample/README.md` for GitHub/Notion/generic-URL options.

### Unreal Engine 5.9 sample

```bash
# Build (from the repository root)
"X:/UnrealEngine-5.9.0-preview-1/Engine/Build/BatchFiles/Build.bat" UnrealSampleEditor Win64 Development -project="X:/MCP-Multipass/examples/unreal-sample/UnrealSample.uproject" -waitmutex

# Headless smoke run against the local custom MCP server
"X:/UnrealEngine-5.9.0-preview-1/Engine/Binaries/Win64/UnrealEditor.exe" "X:/MCP-Multipass/examples/unreal-sample/UnrealSample.uproject" -game -nullrhi -nosound -stdout -unattended -log -mcpsmoketest=http://127.0.0.1:8786/mcp
```

Expected: `MCP SMOKE TEST PASS: 9 tools; echo -> hello from unreal`. See `examples/unreal-sample/README.md` and `examples/unreal-sample/Plugins/MCPMultipass/README.md`.

Prebuilt Windows game (no Unreal Engine or Node.js needed): download `MCP-Multipass-UnrealSample-Win64.zip` from the [latest release](https://github.com/LTorrao/MCP-Multipass/releases/latest), extract it, and run `Windows/UnrealSample.exe`. The game opens the GitHub repositories feed by default (device flow at `github.com/login/device` with the embedded public client ID) over a small playable showcase scene; `-mcpfeedmode=posts` uses the bundled local MCP server instead.

### Tests and smoke checks

```bash
node --test examples/web-sample/test/*.test.ts              # web sample tests
dotnet run --project packages/sdk-dotnet/tests/McpMultipass.Sdk.Tests/McpMultipass.Sdk.Tests.csproj --no-build  # C# SDK tests (build first)
node packages/sdk-js/scripts/integration.ts                 # SDK end-to-end integration check
node examples/custom-mcp-server/scripts/smoke.ts            # custom MCP server smoke check
node tests/fixtures/oauth-test-server/scripts/smoke.ts      # OAuth fixture smoke check
```

## What the MVP proves

The first MVP must demonstrate that:

1. A conventional website can connect to multiple independent MCP servers.
2. The same SDK handles their authorization flows.
3. No AI model or AI service is involved.
4. The website can discover and invoke MCP tools programmatically.
5. Tokens are stored, refreshed and isolated securely.
6. A compatible new MCP server can be connected by providing its URL, without writing provider-specific integration code.

Criterion 6 is the one that validates the core premise of the project.

**Definition of "compatible MCP server" (for this MVP):** an MCP server reachable over Streamable HTTP that either requires no authorization, advertises OAuth protected-resource metadata that resolves to an authorization server with a supported client registration method (dynamic registration or a pre-registered client), or accepts a pre-registered OAuth client configured for that server. Provider-specific code is not written for it.

### Sprint scope (by December 19, 12:00 PM PST)

| Component | Scope |
|---|---|
| **TypeScript reference SDK** | Full six MVP criteria: MCP transport, OAuth discovery (protected-resource and authorization-server metadata), dynamic client registration where supported, pre-registered client fallback, PKCE, token vault (encrypted, isolated), token refresh, tools list/call |
| **C# SDK + sample app** | Core subset: connect to a server URL, OAuth 2.1 authorization code + PKCE with a pre-registered client, token storage and refresh, tools list/call, implemented natively in .NET |
| **C++ Unreal plugin + sample game** | Minimal credible subset: connect, OAuth PKCE with a pre-registered client, token storage and refresh, tools list/call, using Unreal's HTTP and JSON modules with a loopback callback |
| **Interoperability targets** | GitHub (GitHub OAuth App, pre-registered client) and Notion (MCP-native service), plus a local custom MCP server |
| **Sample projects** | Exactly three: a TypeScript web app (proves all six criteria end-to-end), a C# application, and an Unreal Engine C++ game — each connects, authorizes, lists tools and calls a tool |
| **Documentation** | This README, `docs/ARCHITECTURE.md`, `docs/SPECIFICATION.md`, `docs/SECURITY_MODEL.md`, `docs/CAPABILITY_SCHEMA.md`, `AGENTS.md`, `DEVLOG.md` |
| **Demo** | Recorded video plus README instructions that reproduce each sample locally |

### Out of scope for this sprint

React/Vue/Angular components (Phase 5), the hosted open service registry (Phase 6), full OpenID Connect federation (Phase 8), a production Universal Capability Schema implementation (Phase 9), and the broader Python, C++, .NET and mobile SDKs (Phase 10). The C# and C++ deliverables above are sprint sample SDKs, not the full Phase 10 effort.

## Design principles

- AI-independent by design.
- Open-source and vendor-neutral.
- Native compatibility with existing MCP servers.
- No mandatory centralized infrastructure.
- Security and privacy by design.
- Support for deterministic programmatic execution.
- Progressive integration with existing OAuth and OIDC infrastructure.
- Minimal integration code for application developers.

The principal unresolved question is real-world interoperability across providers with different registration and authorization policies; that is tested early in the MVP against GitHub, Notion and a local custom MCP server.

## The three fundamental pillars

| Pillar | Purpose |
|---|---|
| **Universal Authorization** | Connect users to external services |
| **Universal Connectivity** | Discover and invoke external service operations |
| **Universal Capabilities** | Allow applications to operate independently of specific service providers |

The first two can leverage existing MCP standards. The third can become an original contribution of MCP Multipass.

## Automatic discovery

Instead of a developer manually configuring every authorization endpoint, the application can discover the authorization requirements from the MCP server itself.

The official MCP maintainers have explicitly identified the difficulty of registering every MCP client with every possible authorization server as a problem that does not scale. They have been developing client registration mechanisms to address precisely this issue.

## Use cases

### Use case A — Connect an external service

A user is already logged into a website and wants to connect their GitHub account so that the application can retrieve repositories.

This is directly compatible with MCP's existing authorization model.

### Use case B — Sign into a website

A user wants to use their Microsoft or Google identity to create an account or log into a website.

This requires a trusted identity mechanism, such as OpenID Connect. The framework can discover and integrate that mechanism where supported.

An MCP access token alone should not be treated as proof of the user's identity.

Both use cases are supported, implemented as distinct operations.

## Proposed architecture

```bash
┌─────────────────────────────────────────────┐
│            ANY WEBSITE OR APP               │
│                                             │
│    React / Angular / Vue / Native / C++     │
└──────────────────────┬──────────────────────┘
                       │
                       ▼
┌─────────────────────────────────────────────┐
│               MCP MULTIPASS                 │
│                                             │
│  ┌─────────────────┐ ┌───────────────────┐  │
│  │ Universal SDK   │ │ UI Components     │  │
│  └─────────────────┘ └───────────────────┘  │
│                                             │
│  ┌─────────────────┐ ┌───────────────────┐  │
│  │ OAuth Engine    │ │ Identity Manager  │  │
│  └─────────────────┘ └───────────────────┘  │
│                                             │
│  ┌─────────────────┐ ┌───────────────────┐  │
│  │ Token Vault     │ │ Service Discovery │  │
│  └─────────────────┘ └───────────────────┘  │
│                                             │
│  ┌───────────────────────────────────────┐  │
│  │        Universal MCP Client           │  │
│  └───────────────────────────────────────┘  │
└──────────────────────┬──────────────────────┘
                       │
                MCP / HTTPS / OAuth
                       │
       ┌───────────┬───┴──────┬───────────┐
       ▼           ▼          ▼           ▼
   ┌────────┐ ┌────────┐ ┌────────┐ ┌────────┐
   │ GitHub │ │ Google │ │ Slack  │ │ Custom │
   │  MCP   │ │  MCP   │ │  MCP   │ │  MCP   │
   └────────┘ └────────┘ └────────┘ └────────┘
```

## Developer experience

Imagine publishing an open-source npm package.

```bash
npm install @mcp-multipass/sdk
```

The developer initializes the framework:

```typescript
import { Multipass } from "@mcp-multipass/sdk";

const multipass = new Multipass({
    appName: "My Application",
    callbackUrl: "https://myapp.com/auth/callback"
});
```

Connecting an external service could become as simple as:

```typescript
await multipass.connect("github");
```

Or, for any compatible MCP server:

```typescript
await multipass.connect({
    url: "https://service.example.com/mcp"
});
```

Internally, the framework discovers the authorization server, selects a supported client registration method, initiates the OAuth flow, handles the callback, securely stores the credentials and establishes the MCP connection.

The developer can then discover the service capabilities:

```typescript
const tools = await multipass.tools.list("github");

console.log(tools);
```

And invoke an available operation directly:

```typescript
const result = await multipass.tools.call(
    "github",
    "list_repositories",
    {
        perPage: 20
    }
);
```

The application decides which operation to execute. No AI is involved.

These are illustrative APIs for the proposed framework, not existing packages or verified provider tool signatures.

## Universal authorization flow

The framework implements a generic authorization state machine:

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

Much of this is already supported by official MCP client SDKs. For example, the PHP SDK documents automatic authorization discovery, client registration, PKCE, token refresh and incremental scope authorization. MCP Multipass encapsulates these mechanisms behind a consistent, application-oriented developer experience.

## The universal service registry

This could become one of the most valuable components of the project.

An open registry of MCP-enabled services contains their endpoints, supported authentication mechanisms and capability classifications.

An illustrative registry entry:

```json
{
    "id": "example-storage",
    "name": "Example Cloud Storage",
    "category": "cloud-storage",
    "protocol": "mcp",
    "endpoint": "https://storage.example.com/mcp",
    "authorization": {
        "discovery": "automatic",
        "protocol": "oauth2.1"
    },
    "identity": {
        "openidConnect": false
    },
    "capabilities": [
        "files.read",
        "files.write",
        "files.search"
    ]
}
```

Developers could query the registry:

```typescript
const services = await multipass.discover({
    capability: "files.read"
});
```

The application would not necessarily need to know in advance which cloud storage provider the user prefers.

This takes the project beyond OAuth simplification and towards capability-based software interoperability.

## Going beyond authorization: universal capability interfaces

This is where we see the greatest long-term potential in the idea.

Suppose a document editor needs to save files to cloud storage. Today it would normally implement separate integrations for each storage provider.

With MCP Multipass, the developer could instead request a generic capability:

```typescript
const storage = await multipass.requestCapability(
    "cloud-storage",
    {
        permissions: ["read", "write"]
    }
);
```

The user selects their preferred provider. The application then executes:

```typescript
await storage.saveFile({
    name: "document.pdf",
    content: documentData
});
```

The framework translates that generic operation into the appropriate provider-specific MCP tool invocation.

| Universal capability | Potential providers |
|---|---|
| Cloud storage | Google Drive, OneDrive, Dropbox |
| Email | Gmail, Outlook |
| Calendar | Google Calendar, Outlook Calendar |
| Source control | GitHub, GitLab, Bitbucket |
| Messaging | Slack, Teams, Discord |
| Task management | Jira, Asana, Trello |
| Documents | Notion, Google Docs |
| Design | Figma |
| Payments | Compatible payment service providers |
| Databases | Compatible database MCP servers |

This requires an additional semantic abstraction layer because MCP standardizes how tools are discovered and invoked, but does not guarantee that different providers expose equivalent tools with identical names or schemas.

MCP Multipass can introduce a Universal Capability Schema (UCS) as an optional extension. The application depends on capabilities rather than individual vendors:

```
Traditional:

Application ──► Provider-specific API


MCP:

Application ──► Standard protocol ──► Provider tools


MCP Multipass + UCS:

Application ──► Universal capability
                       │
                       ▼
                 Standard protocol
                       │
             ┌─────────┼─────────┐
             ▼         ▼         ▼
          Provider A Provider B Provider C
```

This brings the USB-C analogy closer to reality.

## Technical limitations and challenges

The idea is feasible, but there are several important limitations.

| Challenge | Severity | Proposed solution |
|---|---|---|
| Providers requiring manual OAuth registration | High | Registration fallbacks and provider configuration |
| Different OAuth implementations | Medium | Compatibility adapters |
| Different MCP tool schemas | High | Universal Capability Schema |
| Missing OpenID Connect support | High for login | Separate identity adapters |
| Browser CORS restrictions | Medium | Backend-for-frontend architecture |
| Token security | Critical | Encrypted server-side token vault |
| Malicious MCP endpoints | Critical | Endpoint validation and trust policies |
| SSRF through service discovery | Critical | Network restrictions and URL validation |
| Excessive permissions | High | Least-privilege scope management |
| Provider API limitations | Medium | Capability detection |
| Revoked or expired tokens | Medium | Automatic lifecycle management |
| Provider terms of service | Medium | Compatibility and compliance registry |
| Services without MCP support | Medium | Optional REST and OAuth adapters |

One of the most significant limitations is that an MCP server supporting OAuth does not necessarily accept arbitrary third-party OAuth clients. Some providers may require pre-registration, application verification, administrative approval or specific contractual arrangements.

Consequently, a universal interface is achievable, but universal permission to access every service cannot be guaranteed.

The framework must also avoid token passthrough: an access token issued for one MCP resource must not simply be forwarded to another service or treated as a general-purpose credential.

## Feasibility assessment

| Dimension | Assessment |
|---|---|
| Technical feasibility | Very high |
| Compatibility with existing MCP architecture | Very high |
| Ability to operate without AI | Very high |
| OAuth implementation simplification | High |
| Potential developer value | High |
| Potential for open-source adoption | High |
| Universal authentication without provider cooperation | Limited |
| Universal capability abstraction | Feasible, but requires additional standardization |
| Need to modify the core MCP specification | Low for the MVP |
| Long-term strategic potential | High |

## Proposed repository structure

MCP Multipass is implemented as a modular monorepository. The tree below is the long-term target; the sprint scope above names what is built now.

```
MCPMultipass/
│
├── README.md
├── LICENSE
├── AGENTS.md
├── DEVLOG.md
│
├── docs/
│   ├── MASTER_PLAN.md
│   ├── ARCHITECTURE.md
│   ├── SPECIFICATION.md
│   ├── SECURITY_MODEL.md
│   └── CAPABILITY_SCHEMA.md
│
├── packages/
│   ├── core/
│   ├── mcp-client/
│   ├── oauth/
│   ├── oidc/
│   ├── discovery/
│   ├── registry/
│   ├── token-vault/
│   ├── capability-schema/
│   ├── gateway/
│   ├── sdk-js/
│   ├── sdk-python/
│   ├── sdk-dotnet/
│   ├── sdk-cpp/
│   ├── react/
│   ├── vue/
│   └── angular/
│
├── providers/
│   ├── github/
│   ├── google/
│   ├── microsoft/
│   └── generic-mcp/
│
├── examples/
│   ├── vanilla-javascript/
│   ├── react-web-app/
│   ├── desktop-app/
│   └── custom-mcp-server/
│
├── tests/
│   ├── unit/
│   ├── integration/
│   ├── conformance/
│   ├── interoperability/
│   └── security/
│
└── infrastructure/
    ├── docker/
    └── deployment/
```

## Development roadmap

| Phase | Objective | Deliverable |
|---|---|---|
| 0 | Formalize the concept | Architecture and technical specification |
| 1 | Generic MCP connectivity | AI-independent MCP client |
| 2 | Universal authorization | OAuth discovery and authorization engine |
| 3 | Credential management | Secure token vault |
| 4 | Developer experience | JavaScript SDK |
| 5 | Frontend integration | React components |
| 6 | Service discovery | Open service registry |
| 7 | Interoperability | Multiple real-world MCP integrations |
| 8 | Identity federation | Optional OpenID Connect support |
| 9 | Capability abstraction | Universal Capability Schema |
| 10 | Broader adoption | Python, C++, .NET and mobile SDKs |
| 11 | Standardization | Open interoperability specification |

## Technical choices

- **License:** Apache 2.0 (`LICENSE`).
- **Reference implementation:** TypeScript on Node.js (Node 24, npm) for the initial SDK, plus the web sample.
- **Cross-language samples:** native C# SDK + app (.NET 9/10 SDK installed) and native C++ Unreal Engine plugin + game (Unreal Engine 5.9 installed).
- **Architecture:** fully self-hosted deployment without dependence on a centralized commercial gateway; browser applications use a backend-for-frontend for sensitive token management.
- **AI independence:** no AI model or AI service is required anywhere in the MVP flows.
