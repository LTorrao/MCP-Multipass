import test from "node:test";
import assert from "node:assert/strict";
import { AuthRequiredError, JsonRpcError, McpClient } from "../../packages/mcp-client/src/index.ts";
import { startAuthGatedMcpServer } from "../scripts/support/mcp-auth-server.ts";
import { customServerPath, startSpawnedServer } from "../scripts/support/servers.ts";

let custom: Awaited<ReturnType<typeof startSpawnedServer>>;

test.before(async () => {
  custom = await startSpawnedServer(customServerPath);
});

test.after(async () => {
  if (custom) await custom.stop();
});

async function postRpc(
  baseUrl: string,
  payload: unknown,
  rawBody?: string,
): Promise<{ status: number; body: any; text: string }> {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: rawBody ?? JSON.stringify(payload),
  });
  const text = await response.text();
  let body: any = null;
  try {
    body = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    body = null;
  }
  return { status: response.status, body, text };
}

test("conformance: initialize handshake, notification acceptance, and version negotiation", async () => {
  const init = await postRpc(custom.baseUrl, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "conformance-test", version: "1.0.0" },
    },
  });
  assert.equal(init.status, 200);
  assert.equal(init.body.jsonrpc, "2.0");
  assert.equal(init.body.id, 1);
  assert.equal(init.body.result.protocolVersion, "2025-03-26");
  assert.equal(typeof init.body.result.capabilities, "object");
  assert.equal(init.body.result.serverInfo.name, "custom-mcp-server");
  assert.equal(init.body.error, undefined);

  const notification = await postRpc(custom.baseUrl, {
    jsonrpc: "2.0",
    method: "notifications/initialized",
  });
  assert.equal(notification.status, 202);
  assert.equal(notification.text, "");

  const fallback = await postRpc(custom.baseUrl, {
    jsonrpc: "2.0",
    id: 2,
    method: "initialize",
    params: { protocolVersion: "1999-01-01", capabilities: {}, clientInfo: { name: "old", version: "0" } },
  });
  assert.equal(fallback.status, 200);
  assert.ok(["2025-06-18", "2025-03-26", "2024-11-05"].includes(fallback.body.result.protocolVersion));
  assert.notEqual(fallback.body.result.protocolVersion, "1999-01-01");
});

test("conformance: client sends negotiated MCP-Protocol-Version header on subsequent requests", async () => {
  const captured: Array<{ body: Record<string, unknown>; headers: Headers }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await fetch(input, init);
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    } catch {
      body = {};
    }
    captured.push({ body, headers: new Headers(init?.headers) });
    return response;
  }) as typeof fetch;

  const client = new McpClient(`${custom.baseUrl}/mcp`, { fetchImpl });
  const initialized = await client.initialize();
  await client.listTools();
  await client.close();

  const listRequest = captured.find((entry) => entry.body.method === "tools/list");
  assert.ok(listRequest, "tools/list request was not captured");
  assert.equal(listRequest.headers.get("mcp-protocol-version"), initialized.protocolVersion);
  assert.match(listRequest.headers.get("accept") ?? "", /application\/json/);
  assert.match(listRequest.headers.get("accept") ?? "", /text\/event-stream/);
});

test("conformance: JSON-RPC error handling for unknown method, unknown tool, parse and invalid requests", async () => {
  const unknownMethod = await postRpc(custom.baseUrl, {
    jsonrpc: "2.0",
    id: 7,
    method: "does/not/exist",
  });
  assert.equal(unknownMethod.status, 200);
  assert.equal(unknownMethod.body.jsonrpc, "2.0");
  assert.equal(unknownMethod.body.id, 7);
  assert.equal(unknownMethod.body.error.code, -32601);
  assert.match(unknownMethod.body.error.message, /Method not found/);
  assert.equal(unknownMethod.body.result, undefined);

  const unknownTool = await postRpc(custom.baseUrl, {
    jsonrpc: "2.0",
    id: 8,
    method: "tools/call",
    params: { name: "does_not_exist", arguments: {} },
  });
  assert.equal(unknownTool.status, 200);
  assert.equal(unknownTool.body.id, 8);
  assert.equal(unknownTool.body.error.code, -32602);
  assert.match(unknownTool.body.error.message, /Unknown tool/);

  const parseError = await postRpc(custom.baseUrl, null, "{not-json");
  assert.equal(parseError.status, 400);
  assert.equal(parseError.body.error.code, -32700);
  assert.match(parseError.body.error.message, /Parse error/);

  const invalidRequest = await postRpc(custom.baseUrl, { jsonrpc: "1.0", id: 9, method: "initialize" });
  assert.equal(invalidRequest.status, 400);
  assert.equal(invalidRequest.body.error.code, -32600);
  assert.equal(invalidRequest.body.id, 9);

  const client = new McpClient(`${custom.baseUrl}/mcp`);
  try {
    await client.initialize();
    await assert.rejects(
      () => client.callTool("does_not_exist", {}),
      (error: unknown) => error instanceof JsonRpcError && error.code === -32602,
    );
  } finally {
    await client.close();
  }
});

test("conformance: SSE response parsing handles event framing and selects the matching JSON-RPC id", async () => {
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const response = await fetch(input, init);
    if (response.status !== 200) return response;
    const text = await response.text();
    if (text.length === 0) {
      return new Response(null, { status: response.status });
    }
    const message = JSON.parse(text) as Record<string, unknown>;
    const sse =
      `: keep-alive\n\n` +
      `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: {} })}\n\n` +
      `event: message\ndata: ${JSON.stringify(message)}\n\n`;
    return new Response(sse, {
      status: 200,
      headers: { "content-type": "text/event-stream; charset=utf-8" },
    });
  }) as typeof fetch;

  const client = new McpClient(`${custom.baseUrl}/mcp`, { fetchImpl });
  try {
    const initialized = await client.initialize();
    assert.equal(initialized.serverInfo?.name, "custom-mcp-server");
    const tools = await client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      ["echo", "list_files", "posts_get", "posts_list", "tasks_create", "tasks_delete", "tasks_list", "tasks_update", "time"],
    );
    const result = await client.callTool("echo", { message: "sse hello" });
    assert.equal(result.content?.[0]?.text, "sse hello");
  } finally {
    await client.close();
  }
});

test("conformance: 401 with WWW-Authenticate auth-required signal is surfaced with resource metadata URL", async () => {
  const authServer = await startAuthGatedMcpServer({ authorizationServerUrl: "http://127.0.0.1:9" });
  try {
    const raw = await fetch(authServer.resourceUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
    });
    assert.equal(raw.status, 401);
    const header = raw.headers.get("www-authenticate");
    assert.ok(header, "401 response missing WWW-Authenticate header");
    assert.match(header, /^Bearer /);
    assert.match(header, /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource\/mcp"/);

    const client = new McpClient(authServer.resourceUrl);
    await assert.rejects(
      () => client.initialize(),
      (error: unknown) =>
        error instanceof AuthRequiredError &&
        error.status === 401 &&
        error.resourceMetadataUrl === authServer.protectedResourceMetadataUrl,
    );

    const metadataResponse = await fetch(authServer.protectedResourceMetadataUrl);
    assert.equal(metadataResponse.status, 200);
    const metadata = (await metadataResponse.json()) as any;
    assert.equal(metadata.resource, authServer.resourceUrl);
    assert.deepEqual(metadata.authorization_servers, ["http://127.0.0.1:9"]);
  } finally {
    await authServer.stop();
  }
});
