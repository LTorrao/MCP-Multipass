# Tests

Top-level test suite for MCP Multipass (sprint task T8, specs S3–S5).

All tests are deterministic and runnable offline with Node 24+, `node:test`, native TypeScript type stripping, and zero external npm dependencies. Servers use ephemeral loopback ports; vault and other scratch state live in fresh system temp directories outside the worktree and are removed by the tests.

## Requirements

- Node.js 24 or newer (`.ts` files run directly via type stripping).
- No `npm install` is required for the top-level suite.

## Run everything

```bash
node tests/scripts/run-all.ts
```

This runs the unit, integration, conformance, security, and interop categories sequentially and exits non-zero if any category fails.

## Run one category

```bash
# Unit: all package unit test files in one runner with a combined summary
node tests/scripts/run-unit.ts

# Integration: local custom MCP server + OAuth fixture end-to-end flows
node --test tests/integration/local-fixtures.test.ts

# Conformance: MCP protocol behavior against the local custom server
node --test tests/conformance/mcp-conformance.test.ts

# Security: vault, OAuth, redirect, secret-scan, and web sample response checks
node --test tests/security/security.test.ts

# Interoperability: deterministic GitHub/Notion local stand-ins
node --test tests/interop/interop.test.ts
```

If your shell does not expand globs (for example Windows `cmd`), use the exact file commands above or `node tests/scripts/run-all.ts`.

## What each category covers

| Category | Location | Coverage |
| --- | --- | --- |
| Unit | `tests/scripts/run-unit.ts` | Runs `discovery`, `oauth`, `token-vault`, `mcp-client`, `core`, and `sdk-js` package unit tests in a single `node --test` invocation with a combined summary and exit code. |
| Integration | `tests/integration/` | End-to-end against local fixtures on ephemeral ports: URL connection to `examples/custom-mcp-server`, protected-resource and authorization-server discovery, PKCE, pre-registered client and dynamic client registration, authorization code exchange, vault storage/refresh rotation/connection isolation, tools list and call. |
| Conformance | `tests/conformance/` | MCP initialize handshake and version negotiation, notification acceptance, `MCP-Protocol-Version` header on follow-up requests, JSON-RPC errors (unknown method, unknown tool, parse error, invalid request), SSE response parsing with event framing and id matching, and `401` + `WWW-Authenticate` resource-metadata signaling. |
| Security | `tests/security/` | Vault encryption (no plaintext tokens on disk), key/vault file permissions, per-connection isolation and AAD binding, state/issuer validation of tampered callbacks, loopback-only `redirect_uri` and `callbackUrl` validation, PKCE verifier/challenge correctness and single-use code replay rejection, repository secret scan, and web sample API responses never returning token values. |
| Interoperability | `tests/interop/` | Deterministic local stand-ins proving the generic SDK drives both a GitHub-style provider (pre-registered client, non-standard AS metadata path) and a Notion-style provider (DCR, required `resource` parameter on authorize and token) without provider-specific application code. |

## Optional live interoperability check

`tests/interop/live-interop.ts` performs metadata discovery only against the real GitHub and Notion MCP endpoints. It does not start a browser, complete authorization, or store tokens.

It is skipped unless explicitly enabled:

```bash
# Both providers
MCP_MULTIPASS_LIVE_INTEROP=1 node tests/interop/live-interop.ts

# Or one provider at a time
MCP_MULTIPASS_LIVE_GITHUB=1 node tests/interop/live-interop.ts
MCP_MULTIPASS_LIVE_NOTION=1 node tests/interop/live-interop.ts
```

The live check requires network access. Deterministic offline tests never enable it.
