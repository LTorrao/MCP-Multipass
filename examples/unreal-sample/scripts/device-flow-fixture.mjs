// Copyright contributors to the MCP Multipass project (Apache 2.0).
//
// Local deterministic OAuth 2.0 Device Authorization Grant (RFC 8628) fixture plus an
// auth-gated MCP endpoint, used by the Unreal sample device-flow smoke test.
//
// Usage:
//   PORT=8893 node examples/unreal-sample/scripts/device-flow-fixture.mjs
//   UnrealSample.exe -mcpsmoketest=http://127.0.0.1:8893/mcp -mcpdeviceflow \
//     -mcpclientid=local-device-client -mcpoauthhost=http://127.0.0.1:8893
//
// Poll behavior per device_code: 1st = authorization_pending, 2nd = slow_down,
// 3rd = access token. The access token has no refresh token, matching GitHub's
// device flow behavior.

import { createServer } from "node:http";
import { randomBytes } from "node:crypto";

const PORT = Number(process.env.PORT ?? process.env.OAUTH_TEST_PORT ?? "8893");
const HOST = process.env.OAUTH_TEST_HOST ?? "127.0.0.1";
const SERVICE_NAME = "unreal-device-flow-fixture";
const DEVICE_CODE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

const deviceCodes = new Map();
const accessTokens = new Set();

function randomToken() {
  return randomBytes(32).toString("base64url");
}

function sendJson(res, status, payload, extra = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    pragma: "no-cache",
    ...extra,
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function parseForm(req) {
  const raw = await readBody(req);
  const contentType = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType === "application/json") {
    const parsed = JSON.parse(raw || "{}");
    const result = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") result[key] = value;
    }
    return result;
  }
  return Object.fromEntries(new URLSearchParams(raw));
}

async function handleRequest(req, res) {
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? `${HOST}:${PORT}`}`);

  if (method === "GET" && url.pathname === "/health") {
    sendJson(res, 200, { status: "ok", service: SERVICE_NAME });
    return;
  }

  if (method === "POST" && url.pathname === "/login/device/code") {
    const params = await parseForm(req);
    if (!params.client_id) {
      sendJson(res, 400, { error: "invalid_request", error_description: "client_id is required" });
      return;
    }
    const deviceCode = randomToken();
    const userCode = "WDJB-MJHT";
    deviceCodes.set(deviceCode, { clientId: params.client_id, polls: 0, expiresAt: Date.now() + 600_000 });
    const base = `http://${HOST}:${PORT}`;
    console.log(
      `[device-fixture] device authorization request: client_id=${params.client_id} scope="${params.scope ?? ""}" -> user_code=${userCode}`,
    );
    sendJson(res, 200, {
      device_code: deviceCode,
      user_code: userCode,
      verification_uri: `${base}/device`,
      verification_uri_complete: `${base}/device?user_code=${userCode}`,
      expires_in: 600,
      interval: 0.5,
    });
    return;
  }

  if (method === "GET" && url.pathname === "/device") {
    const userCode = url.searchParams.get("user_code") ?? "(none)";
    res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
    res.end(`Device authorization fixture page. User code: ${userCode}\n`);
    return;
  }

  if (method === "POST" && url.pathname === "/login/oauth/access_token") {
    const params = await parseForm(req);
    if (params.grant_type !== DEVICE_CODE_GRANT) {
      sendJson(res, 400, { error: "unsupported_grant_type", error_description: "Expected device_code grant" });
      return;
    }
    if (!params.client_id || !params.device_code) {
      sendJson(res, 400, { error: "invalid_request", error_description: "client_id and device_code are required" });
      return;
    }
    const record = deviceCodes.get(params.device_code);
    if (!record || record.clientId !== params.client_id || record.expiresAt <= Date.now()) {
      sendJson(res, 400, { error: "expired_token", error_description: "device_code is invalid or expired" });
      return;
    }
    record.polls += 1;
    if (record.polls === 1) {
      console.log("[device-fixture] token poll 1: authorization_pending");
      sendJson(res, 400, { error: "authorization_pending", error_description: "User has not authorized yet" });
      return;
    }
    if (record.polls === 2) {
      console.log("[device-fixture] token poll 2: slow_down");
      sendJson(res, 400, { error: "slow_down", error_description: "Polling too fast" });
      return;
    }
    deviceCodes.delete(params.device_code);
    const accessToken = randomToken();
    accessTokens.add(accessToken);
    console.log("[device-fixture] token poll 3: access_token issued (no refresh_token)");
    sendJson(res, 200, {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: 3600,
      scope: params.scope ?? "repo read:user",
    });
    return;
  }

  if (url.pathname === "/mcp") {
    if (method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (method !== "POST") {
      sendJson(res, 405, { error: "method_not_allowed" });
      return;
    }
    const authorization = req.headers.authorization;
    const token = typeof authorization === "string" && authorization.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : "";
    if (!token || !accessTokens.has(token)) {
      res.writeHead(401, {
        "content-type": "application/json",
        "www-authenticate": `Bearer resource_metadata="http://${HOST}:${PORT}/.well-known/oauth-protected-resource/mcp"`,
      });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const message = JSON.parse((await readBody(req)) || "{}");
    if (!Object.prototype.hasOwnProperty.call(message, "id")) {
      res.writeHead(202);
      res.end();
      return;
    }
    const id = message.id;
    const methodName = message.method;
    let payload;
    if (methodName === "initialize") {
      payload = {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-03-26",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "device-flow-fixture-mcp", version: "1.0.0" },
        },
      };
    } else if (methodName === "tools/list") {
      payload = {
        jsonrpc: "2.0",
        id,
        result: {
          tools: [
            {
              name: "echo",
              description: "Echo a message back",
              inputSchema: { type: "object", properties: { message: { type: "string" } } },
            },
          ],
        },
      };
    } else if (methodName === "tools/call") {
      const params = message.params ?? {};
      if (params.name !== "echo") {
        payload = { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${String(params.name)}` } };
      } else {
        const text = String((params.arguments ?? {}).message ?? "");
        payload = { jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } };
      }
    } else {
      payload = { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${String(methodName)}` } };
    }
    sendJson(res, 200, payload);
    return;
  }

  sendJson(res, 404, { error: "not_found", message: `No route for ${method} ${url.pathname}` });
}

const server = createServer((req, res) => {
  handleRequest(req, res).catch((error) => {
    console.error("[device-fixture] unhandled request error:", error);
    if (!res.headersSent) {
      sendJson(res, 500, { error: "server_error", error_description: "Internal error" });
    } else {
      res.end();
    }
  });
});

server.listen(PORT, HOST, () => {
  console.log(`${SERVICE_NAME} listening on http://${HOST}:${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
