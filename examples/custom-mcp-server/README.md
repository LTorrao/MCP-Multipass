# Custom MCP Server (local deterministic fixture)

A minimal MCP server over Streamable HTTP built on `node:http` only, with zero external dependencies. It requires no authorization and exposes a fixed tool set so clients can be tested deterministically.

## Run

```bash
npm run start:custom-server
# or with a custom port/host:
PORT=8791 node examples/custom-mcp-server/src/server.ts
```

Environment variables:

- `PORT` / `MCP_PORT`: listening port (default `8786`; `MCP_PORT` wins if both are set)
- `MCP_HOST`: listening host (default `127.0.0.1`)

## Endpoints

- `POST /mcp` — JSON-RPC 2.0 over Streamable HTTP. Supports `initialize`, `notifications/initialized`, `ping`, `tools/list`, and `tools/call`. Responses are `application/json`.
- `GET /mcp` — `405` (this stateless fixture does not open a server-initiated SSE stream).
- `DELETE /mcp` — `204` (stateless session termination).
- `GET /health` — `{ "status": "ok", ... }`.

## Tools

- `echo` (`{ "message": string }`) — returns the message unchanged.
- `time` (`{}`) — returns the current server time as an ISO 8601 string.
- `list_files` (`{ "path"?: string }`) — lists files under the bundled `sample-files/` directory; rejects absolute paths and `..` traversal.

## Smoke check

```bash
node examples/custom-mcp-server/scripts/smoke.ts
```

Starts the server on `SMOKE_PORT` (default `8791`), runs the MCP initialize handshake, `tools/list`, and `tools/call` over Streamable HTTP, asserts the results, prints `PASS` or `FAIL`, and exits `0` or non-zero.
