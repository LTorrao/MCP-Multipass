# MCP Multipass — Universal Capability Schema (UCS)

Conceptual outline only. The Universal Capability Schema is a future extension (Phase 9 in the README roadmap) and is **out of scope for the MVP sprint** — no implementation is required or planned in this sprint.

## Motivation

MCP standardizes how tools are discovered and invoked, but does not guarantee that different providers expose equivalent tools with identical names or schemas. That gap blocks capability-based interoperability: an application that wants "cloud storage" should not implement a separate integration per provider.

UCS adds an optional semantic abstraction layer so an application depends on capabilities rather than individual vendors:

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

## Conceptual model

- **Capability**: a vendor-neutral operation category and interface (e.g. `cloud-storage`, `email`, `calendar`, `source control`, `messaging`, `task management`, `documents`, `design`, `payments`, `databases`), with generic operations (e.g. `storage.saveFile({ name, content })`) and a declared permission set (e.g. `read`, `write`).
- **Provider mapping**: a mapping from a universal capability operation to the provider-specific MCP tool invocation, including argument/result translation and schema reconciliation. This is the layer MCP does not provide.
- **Capability request**: the application requests a capability with permissions (`multipass.requestCapability("cloud-storage", { permissions: ["read", "write"] })`); the user selects a preferred provider; the framework translates generic operations into provider MCP tool calls.
- **Registry relationship**: the future open service registry (Phase 6) classifies services by capability and authorization profile so applications can discover providers for a capability without knowing them in advance.

Illustrative capability-to-provider pairs from the README:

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

## Status and boundaries

- **Out of MVP sprint scope** (Phase 9). The MVP proves criteria S3.1–S3.6 using direct MCP tool discovery and invocation only.
- No `packages/capability-schema` implementation exists in this sprint.
- The MVP's `packages/core` and tool listing should not preclude a future optional UCS layer, but must not build one now.
- UCS requires additional standardization beyond the current MCP specification; it is proposed as an original, optional contribution of MCP Multipass, not a change to core MCP.
