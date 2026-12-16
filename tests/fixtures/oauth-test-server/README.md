# OAuth 2.1 Test Server (local deterministic fixture)

A minimal OAuth 2.1 authorization server fixture built on `node:http` and `node:crypto` only, with zero external dependencies. It implements the authorization code flow with PKCE (S256) for loopback redirect URIs and refresh token rotation.

## Run

```bash
npm run start:oauth-test-server
# or with a custom port/host:
PORT=8792 node tests/fixtures/oauth-test-server/src/server.ts
```

Environment variables:

- `PORT` / `OAUTH_TEST_PORT`: listening port (default `8787`; `OAUTH_TEST_PORT` wins if both are set)
- `OAUTH_TEST_HOST`: listening host (default `127.0.0.1`)

## Deterministic public clients

Both clients are public PKCE clients and have no client secret:

- `mcp-multipass-test-client`
- `mcp-multipass-cli`

Allowed redirect URIs are loopback URIs of the form `http://127.0.0.1:<port>/callback`.

## Endpoints

- `GET /authorize` — validates `response_type=code`, registered `client_id`, loopback `redirect_uri`, and PKCE `code_challenge` with `code_challenge_method=S256`; issues an authorization code via a `302` redirect to the loopback callback.
- `POST /token` — accepts `application/x-www-form-urlencoded` or `application/json`:
  - `grant_type=authorization_code` with `code`, `redirect_uri`, `client_id`, and `code_verifier` (S256 verification; codes are single-use).
  - `grant_type=refresh_token` with `refresh_token` and `client_id` (rotates both access and refresh tokens).
- `GET /.well-known/oauth-authorization-server` — RFC 8414 authorization server metadata.
- `GET /health` — `{ "status": "ok", ... }`.

All OAuth responses are JSON with `Cache-Control: no-store`. Tokens and codes are random per run; no credentials or secrets are stored in this repository.

## Smoke check

```bash
node tests/fixtures/oauth-test-server/scripts/smoke.ts
```

Starts the fixture on `SMOKE_PORT` (default `8792`), runs the PKCE authorization code flow, verifies code replay and wrong-verifier rejection, exercises refresh token rotation, prints `PASS` or `FAIL`, and exits `0` or non-zero.
