# MCP Multipass — Security Model

Security and privacy by design (README design principles; README challenge table). This document defines the security requirements for the MVP and applies to all three SDK tiers.

## Token storage, isolation, and refresh

- **Encrypted vault.** Tokens (access and refresh) are stored in an encrypted token vault, never in plaintext files, browser storage, or logs. In the web sample the vault lives in the backend-for-frontend; the browser never receives access or refresh tokens.
- **Isolation.** Tokens are keyed by resource server (MCP server identity / resource URL) and scoped to user and application. A token issued for one MCP resource is never readable by, or usable for, another resource. Isolation boundaries are enforced by the vault, not by callers.
- **Refresh and lifecycle.** The vault handles expiry and refresh using the stored refresh token; revoked or expired tokens are detected and drive re-authorization rather than silent failure. Refresh must not leak tokens across resource-server boundaries.
- **No token exposure.** Tokens are excluded from logs, error messages, telemetry, and API responses to the browser. Diagnostics redact authorization headers and token fields.

## No token passthrough

The framework must avoid token passthrough: **an access token issued for one MCP resource must not be forwarded to another service or treated as a general-purpose credential.**

- Each outgoing MCP request uses only the token stored for that exact resource server.
- Tokens are never forwarded from the BFF to the browser, or from one MCP connection to another.
- An MCP access token is not proof of user identity (see README use case B); identity is a distinct operation (OpenID Connect), out of sprint scope.
- The authorization engine rejects using a token whose audience/resource does not match the target server.

## SSRF and malicious-endpoint mitigations

Service discovery and MCP connection take user-supplied URLs; both are untrusted input.

- **URL validation.** Only `https://` endpoints are accepted for remote servers, with an explicit allowlist exception for loopback (`http://localhost` / `127.0.0.1` / `[::1]`) used by local tests and native loopback callbacks.
- **Network restrictions.** Outbound requests from the BFF/discovery must block private, link-local, and metadata address ranges (e.g. RFC 1918, `169.254.169.254`) for remote endpoints; no redirect-following to disallowed hosts. Redirects are validated against the same rules.
- **Endpoint validation and trust policy.** Metadata documents (protected-resource metadata, authorization-server metadata) are validated: issuer/authorization-server URLs must satisfy the same URL policy; metadata is fetched only from the validated origin; discovery responses are not trusted to redirect to arbitrary hosts.
- **Malicious endpoints.** Treat server-supplied tool schemas and metadata as untrusted data: no code execution from server responses, bounded response sizes/timeouts, and TLS verification enforced. A server that fails validation is rejected with a clear error rather than silently connected.
- **Local test fallback.** Loopback hosts are permitted only for the local custom MCP server and local OAuth test fallback, and are configurable/togglable so production configurations can disallow them.

## Least-privilege scopes

- Request only the scopes required for the operations the application actually uses (least-privilege scope management; README challenge table).
- Prefer minimal scope sets at connect time and support incremental scope authorization where the authorization server allows it.
- No wildcard or "all access" scope requests by default; any scope expansion is explicit and user-consented.

## PKCE everywhere

- PKCE (S256) is mandatory for **every** authorization code flow in every tier — TypeScript, C#, and Unreal C++ — including confidential/pre-registered clients and the local test fallback. There is no non-PKCE code path.
- A random, single-use `state` value is generated per authorization request and validated on callback; a missing or mismatched `state` aborts the flow.
- Authorization responses and tokens are validated before exchange (exact redirect URI match, response validation).

## Secrets never committed

- No credentials, client secrets, tokens, private keys, or `.env` files are ever committed to the repository.
- Local secrets live in gitignored local environment files (`.env`, `.env.*`, `*.local` are ignored; `.env.example` is the committed template with placeholder values only).
- Sample apps and docs reference environment-variable names and placeholder templates, never real values.
- OAuth client secrets for pre-registered clients (e.g. GitHub OAuth App) are supplied at runtime via environment/config data and never embedded in source, tests, or the vault's plaintext.
- CI and test fixtures use only the local test fallback with throwaway values; real provider credentials are never required for tests.

## Threat summary

| Challenge (README) | Severity | Mitigation in this model |
|---|---|---|
| Token security | Critical | Encrypted server-side token vault, isolation, no exposure |
| Malicious MCP endpoints | Critical | Endpoint validation and trust policies, untrusted-response handling |
| SSRF through service discovery | Critical | Network restrictions and URL validation |
| Excessive permissions | High | Least-privilege scope management |
| Revoked or expired tokens | Medium | Automatic lifecycle management (refresh/re-auth) |
| Browser CORS restrictions | Medium | Backend-for-frontend architecture (keeps tokens server-side) |
