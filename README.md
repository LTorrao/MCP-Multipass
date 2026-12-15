# MCP Multipass

An open, embeddable, AI-independent application connectivity framework that uses the growing MCP ecosystem as its native integration infrastructure. Rather than making external services accessible to AI agents, we make the same services accessible to any software developer.

**Connect anything. Authorize anywhere. No AI required.**

MCP was designed to give AI applications a universal interface to external services. Our insight is that this universal interface need not be exclusive to AI applications, and may become infrastructure that connects the entire software ecosystem.

An AI model is merely one possible consumer of the protocol. A conventional website, mobile application, desktop application, game engine or enterprise application can also act as an MCP host. We are proposing to repurpose the infrastructure being developed for AI interoperability into a universal service connectivity and authorization framework for conventional software.

<img width="1536" height="1024" alt="image" src="https://github.com/user-attachments/assets/5b388860-f66d-4409-8164-468d82f00899" />

## Automatic discovery

Instead of a developer manually configuring every authorization endpoint, the application could discover the authorization requirements from the MCP server itself.

The official MCP maintainers have explicitly identified the difficulty of registering every MCP client with every possible authorization server as a problem that does not scale. They have been developing client registration mechanisms to address precisely this issue.

## The three fundamental pillars:

| Pillar | Purpose |
|---|---|
| **Universal Authorization** | Connect users to external services |
| **Universal Connectivity** | Discover and invoke external service operations |
| **Universal Capabilities** | Allow applications to operate independently of specific service providers |


The first two can leverage existing MCP standards. The third can become an original contribution of MCP Multipass.

We establish the following design principles from the beginning:
- AI-independent by design.
- Open-source and vendor-neutral.
- Native compatibility with existing MCP servers.
- No mandatory centralized infrastructure.
- Security and privacy by design.
- Support for deterministic programmatic execution.
- Progressive integration with existing OAuth and OIDC infrastructure.
- Minimal integration code for application developers.

The principal unresolved question is real-world interoperability across providers with different registration and authorization policies; that should be tested early in the MVP.


## Proposed open-source project structure
I would implement this as a modular monorepository.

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

## Choices

Apache 2.0 licence, TypeScript for the initial implementation, and an architecture that permits fully self-hosted deployment without dependence on a centralized commercial gateway.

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

## Minimum viable product
The first MVP should demonstrate that:
1. A conventional website can connect to multiple independent MCP servers.
2. The same SDK handles their authorization flows.
3. No AI model or AI service is involved.
4. The website can discover and invoke MCP tools programmatically.
5. Tokens are stored, refreshed and isolated securely.
6. A compatible new MCP server can be connected by providing its URL, without writing provider-specific integration code.
The sixth criterion is particularly important. It is the one that validates your original insight.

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



### Use case A — Connect an external service
A user is already logged into your website and wants to connect their GitHub account so that your application can retrieve repositories.

This is directly compatible with MCP's existing authorization model.

### Use case B — Sign into a website
A user wants to use their Microsoft or Google identity to create an account or log into your website.

This requires a trusted identity mechanism, such as OpenID Connect. Your framework could discover and integrate that mechanism where supported.

An MCP access token alone should not be treated as proof of the user's identity.

I would support both use cases, but implement them as distinct operations.

## Proposed project: MCP Multipass
A suitable working name for this concept would be MCP Multipass.
An open, AI-independent framework for universal service authorization, discovery and connectivity, powered by the Model Context Protocol.

The objective would be to allow developers to integrate external services with minimal provider-specific code.

Conceptually, MCP Multipass would be to application connectivity what a database abstraction layer is to database connectivity.

### Proposed architecture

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




### What the developer experience could look like
Imagine publishing an open-source npm package.

```bash
npm install @mcp-multipass/sdk
```


The developer initializes the framework:

```TypeScript

import { Multipass } from "@mcp-multipass/sdk";

const multipass = new Multipass({
    appName: "My Application",
    callbackUrl: "https://myapp.com/auth/callback"
});

```

Connecting an external service could become as simple as:

```TypeScript
await multipass.connect("github");
```

Or, for any compatible MCP server:

```TypeScript
await multipass.connect({
    url: "https://service.example.com/mcp"
});
```

Internally, the framework would discover the authorization server, select a supported client registration method, initiate the OAuth flow, handle the callback, securely store the credentials and establish the MCP connection.

The developer could then discover the service capabilities:

```TypeScript
const tools = await multipass.tools.list("github");

console.log(tools);
```

And invoke an available operation directly:

```TypeScript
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
### Frontend integration
You could also distribute ready-made UI components:

```JavaScript
<MultipassConnect provider="github" />

<MultipassConnect provider="google" />

<MultipassConnect provider="microsoft" />

<MultipassConnect provider="custom"
    serverUrl="https://example.com/mcp"
/>
```
Or a universal service selector:

```JavaScript

<MultipassServiceSelector
    onConnected={handleConnection}
/>

```

The user could select a service, authorize the application and return to the website with an established connection.

For web applications, these frontend components would communicate with a secure backend responsible for sensitive token management.


### Example: How the universal authorization flow would work

The framework could implement a generic authorization state machine.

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

Much of this is already supported by official MCP client SDKs. For example, the PHP SDK documents automatic authorization discovery, client registration, PKCE, token refresh and incremental scope authorization. Our framework would encapsulate these mechanisms behind a consistent, application-oriented developer experience.

## The universal service registry

This could become one of the most valuable components of the project.

Imagine an open registry of MCP-enabled services, containing their endpoints, supported authentication mechanisms and capability classifications.

An illustrative registry entry might look like this:

``` JSON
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

```
const services = await multipass.discover({
    capability: "files.read"
});
```

The application would not necessarily need to know in advance which cloud storage provider the user prefers.

This takes the project beyond OAuth simplification and towards capability-based software interoperability.

## Going beyond authorization: universal capability interfaces

This is where we see the greatest long-term potential in our idea.

Suppose you are developing a document editor that needs to save files to cloud storage.

Currently, you would normally implement separate integrations for each storage provider.

With MCP Multipass, the developer could instead request a generic capability:

``` TypeScript
const storage = await multipass.requestCapability(
    "cloud-storage",
    {
        permissions: ["read", "write"]
    }
);
```

The user selects their preferred provider.

The application then executes:

``` TypeScript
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

This would require an additional semantic abstraction layer because MCP standardizes how tools are discovered and invoked, but does not guarantee that different providers expose equivalent tools with identical names or schemas.

We could introduce a Universal Capability Schema (UCS) as an optional extension to MCP Multipass.

The application would depend on capabilities rather than individual vendors.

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

This would bring the USB-C analogy even closer to reality.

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

One of the most significant limitations is that an MCP server supporting OAuth does not necessarily accept arbitrary third-party OAuth clients.

Some providers may require pre-registration, application verification, administrative approval or specific contractual arrangements.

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
