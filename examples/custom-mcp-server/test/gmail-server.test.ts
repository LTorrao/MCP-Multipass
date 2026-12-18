import test from "node:test";
import assert from "node:assert/strict";
import { startGmailMcpServer } from "../src/gmail-server.ts";
import type { GmailMcpServer } from "../src/gmail-server.ts";

interface MockCall {
  url: string;
  authorization: string | null;
}

type MockHandler = (url: string, init: RequestInit | undefined) => Response | Promise<Response>;

function createMockFetch(handler: MockHandler): { fetchImpl: typeof fetch; calls: MockCall[] } {
  const calls: MockCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    calls.push({ url, authorization: headers.get("authorization") });
    return await handler(url, init);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function withServer(
  handler: MockHandler,
  run: (ctx: { server: GmailMcpServer; baseUrl: string; calls: MockCall[] }) => Promise<void>,
): Promise<void> {
  const { fetchImpl, calls } = createMockFetch(handler);
  const server = await startGmailMcpServer({
    port: 0,
    host: "127.0.0.1",
    fetchImpl,
    gmailApiBaseUrl: "https://gmail.test",
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    await run({ server, baseUrl, calls });
  } finally {
    await server.close();
  }
}

async function postMcp(baseUrl: string, body: unknown, token?: string): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (token !== undefined) {
    headers.authorization = `Bearer ${token}`;
  }
  return await fetch(`${baseUrl}/mcp`, { method: "POST", headers, body: JSON.stringify(body) });
}

async function callTool(
  baseUrl: string,
  name: string,
  args: Record<string, unknown>,
  token = "test-token",
): Promise<any> {
  const response = await postMcp(
    baseUrl,
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    token,
  );
  assert.equal(response.status, 200);
  return await response.json();
}

test("POST /mcp without Authorization returns 401 with resource_metadata and does not call Gmail", async () => {
  await withServer(
    () => jsonResponse({ error: "should not be called" }, 500),
    async ({ baseUrl, calls }) => {
      const response = await postMcp(baseUrl, { jsonrpc: "2.0", id: 1, method: "ping" });
      assert.equal(response.status, 401);
      assert.equal(
        response.headers.get("www-authenticate"),
        `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp"`,
      );
      assert.equal(calls.length, 0);
    },
  );
});

test("POST /mcp with a token rejected by Gmail returns 401 with resource_metadata", async () => {
  await withServer(
    (url) => {
      if (url === "https://gmail.test/gmail/v1/users/me/profile") {
        return jsonResponse({ error: { code: 401 } }, 401);
      }
      return jsonResponse({ error: "unexpected" }, 500);
    },
    async ({ baseUrl, calls }) => {
      const response = await postMcp(
        baseUrl,
        { jsonrpc: "2.0", id: 1, method: "ping" },
        "expired-token",
      );
      assert.equal(response.status, 401);
      assert.equal(
        response.headers.get("www-authenticate"),
        `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp"`,
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "https://gmail.test/gmail/v1/users/me/profile");
      assert.equal(calls[0].authorization, "Bearer expired-token");
    },
  );
});

test("POST /mcp returns 502 when Gmail token verification fails with a non-401 error", async () => {
  await withServer(
    () => jsonResponse({ error: "backend down" }, 500),
    async ({ baseUrl }) => {
      const response = await postMcp(baseUrl, { jsonrpc: "2.0", id: 1, method: "ping" }, "some-token");
      assert.equal(response.status, 502);
      const body = (await response.json()) as any;
      assert.ok(body.error, "expected a JSON error body");
    },
  );
});

test("GET /.well-known/oauth-protected-resource/mcp returns Gmail authorization metadata", async () => {
  await withServer(
    () => jsonResponse({}),
    async ({ baseUrl }) => {
      const response = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);
      assert.equal(response.status, 200);
      const body = (await response.json()) as any;
      assert.deepEqual(body, {
        resource: `${baseUrl}/mcp`,
        authorization_servers: ["https://accounts.google.com"],
        scopes_supported: [
          "https://www.googleapis.com/auth/gmail.readonly",
          "openid",
          "email",
        ],
      });
    },
  );
});

test("GET /health lists the Gmail tools", async () => {
  await withServer(
    () => jsonResponse({}),
    async ({ baseUrl }) => {
      const response = await fetch(`${baseUrl}/health`);
      assert.equal(response.status, 200);
      const body = (await response.json()) as any;
      assert.equal(body.status, "ok");
      assert.deepEqual(body.tools, ["gmail_list_messages", "gmail_get_message"]);
    },
  );
});

test("initialize, notifications/initialized and tools/list follow MCP conventions", async () => {
  await withServer(
    (url) => {
      if (url.endsWith("/gmail/v1/users/me/profile")) return jsonResponse({ emailAddress: "a@example.com" });
      return jsonResponse({}, 404);
    },
    async ({ baseUrl }) => {
      const initResponse = await postMcp(
        baseUrl,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } },
        },
        "valid-token",
      );
      assert.equal(initResponse.status, 200);
      const initBody = (await initResponse.json()) as any;
      assert.equal(initBody.result.serverInfo.name, "mcp-multipass-gmail");
      assert.equal(initBody.result.serverInfo.version, "0.1.0");
      assert.equal(initBody.result.protocolVersion, "2025-03-26");
      assert.ok(initBody.result.capabilities.tools, "capabilities.tools should be present");

      const notificationResponse = await postMcp(
        baseUrl,
        { jsonrpc: "2.0", method: "notifications/initialized" },
        "valid-token",
      );
      assert.equal(notificationResponse.status, 202);
      assert.equal(await notificationResponse.text(), "");

      const listResponse = await postMcp(
        baseUrl,
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
        "valid-token",
      );
      assert.equal(listResponse.status, 200);
      const listBody = (await listResponse.json()) as any;
      const names = listBody.result.tools.map((tool: any) => tool.name);
      assert.deepEqual(names, ["gmail_list_messages", "gmail_get_message"]);
    },
  );
});

test("gmail_list_messages fetches message metadata and returns JSON text", async () => {
  await withServer(
    (url) => {
      if (url === "https://gmail.test/gmail/v1/users/me/profile") {
        return jsonResponse({ emailAddress: "a@example.com" });
      }
      if (url.startsWith("https://gmail.test/gmail/v1/users/me/messages?")) {
        assert.match(url, /maxResults=2/);
        assert.match(url, /q=from%3Aalice/);
        return jsonResponse({ messages: [{ id: "m1" }, { id: "m2" }] });
      }
      if (url === "https://gmail.test/gmail/v1/users/me/messages/m1?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date") {
        return jsonResponse({
          id: "m1",
          snippet: "First snippet",
          payload: {
            headers: [
              { name: "From", value: "Alice <alice@example.com>" },
              { name: "Subject", value: "Hello" },
              { name: "Date", value: "Mon, 1 Dec 2025 10:00:00 +0000" },
            ],
          },
        });
      }
      if (url === "https://gmail.test/gmail/v1/users/me/messages/m2?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date") {
        return jsonResponse({
          id: "m2",
          payload: { headers: [] },
        });
      }
      return jsonResponse({ error: "unexpected url" }, 404);
    },
    async ({ baseUrl, calls }) => {
      const body = await callTool(baseUrl, "gmail_list_messages", { maxResults: 2, query: "from:alice" });
      assert.equal(body.error, undefined);
      const content = body.result.content;
      assert.equal(content.length, 1);
      assert.equal(content[0].type, "text");
      const parsed = JSON.parse(content[0].text);
      assert.deepEqual(parsed, [
        {
          id: "m1",
          from: "Alice <alice@example.com>",
          subject: "Hello",
          date: "Mon, 1 Dec 2025 10:00:00 +0000",
          snippet: "First snippet",
        },
        { id: "m2", from: "", subject: "", date: "", snippet: "" },
      ]);
      // Every Gmail call used the request's bearer token.
      for (const call of calls) {
        assert.equal(call.authorization, "Bearer test-token");
      }
    },
  );
});

test("gmail_list_messages defaults maxResults to 10 and clamps to 1-50", async () => {
  const requestedUrls: string[] = [];
  await withServer(
    (url) => {
      if (url.endsWith("/gmail/v1/users/me/profile")) return jsonResponse({ emailAddress: "a@example.com" });
      if (url.includes("/gmail/v1/users/me/messages?")) {
        requestedUrls.push(url);
        return jsonResponse({ messages: [] });
      }
      return jsonResponse({ error: "unexpected url" }, 404);
    },
    async ({ baseUrl }) => {
      await callTool(baseUrl, "gmail_list_messages", {});
      await callTool(baseUrl, "gmail_list_messages", { maxResults: 999 });
      await callTool(baseUrl, "gmail_list_messages", { maxResults: 0 });
      assert.deepEqual(requestedUrls, [
        "https://gmail.test/gmail/v1/users/me/messages?maxResults=10",
        "https://gmail.test/gmail/v1/users/me/messages?maxResults=50",
        "https://gmail.test/gmail/v1/users/me/messages?maxResults=1",
      ]);
    },
  );
});

test("gmail_get_message decodes nested text/plain body and falls back to snippet", async () => {
  const plainBody = "Hello from the plain text part.";
  const encodedBody = Buffer.from(plainBody, "utf8").toString("base64url");
  await withServer(
    (url) => {
      if (url.endsWith("/gmail/v1/users/me/profile")) return jsonResponse({ emailAddress: "a@example.com" });
      if (url === "https://gmail.test/gmail/v1/users/me/messages/m1?format=full") {
        return jsonResponse({
          id: "m1",
          snippet: "fallback snippet",
          payload: {
            mimeType: "multipart/mixed",
            headers: [
              { name: "From", value: "Alice <alice@example.com>" },
              { name: "Subject", value: "Full message" },
              { name: "Date", value: "Tue, 2 Dec 2025 11:00:00 +0000" },
            ],
            parts: [
              { mimeType: "text/html", body: { data: Buffer.from("<p>html</p>").toString("base64url") } },
              {
                mimeType: "multipart/alternative",
                parts: [{ mimeType: "text/plain", body: { data: encodedBody } }],
              },
            ],
          },
        });
      }
      if (url === "https://gmail.test/gmail/v1/users/me/messages/m2?format=full") {
        return jsonResponse({
          id: "m2",
          snippet: "only a snippet",
          payload: { headers: [] },
        });
      }
      return jsonResponse({ error: "unexpected url" }, 404);
    },
    async ({ baseUrl }) => {
      const first = await callTool(baseUrl, "gmail_get_message", { id: "m1" });
      assert.equal(first.error, undefined);
      assert.deepEqual(JSON.parse(first.result.content[0].text), {
        id: "m1",
        from: "Alice <alice@example.com>",
        subject: "Full message",
        date: "Tue, 2 Dec 2025 11:00:00 +0000",
        body: plainBody,
      });

      const second = await callTool(baseUrl, "gmail_get_message", { id: "m2" });
      assert.deepEqual(JSON.parse(second.result.content[0].text), {
        id: "m2",
        from: "",
        subject: "",
        date: "",
        body: "only a snippet",
      });
    },
  );
});

test("invalid tool arguments return a JSON-RPC invalid params error", async () => {
  await withServer(
    (url) => {
      if (url.endsWith("/gmail/v1/users/me/profile")) return jsonResponse({ emailAddress: "a@example.com" });
      return jsonResponse({}, 404);
    },
    async ({ baseUrl }) => {
      const missingId = await callTool(baseUrl, "gmail_get_message", {});
      assert.equal(missingId.error.code, -32602);
      const badQuery = await callTool(baseUrl, "gmail_list_messages", { query: 123 });
      assert.equal(badQuery.error.code, -32602);
    },
  );
});

test("a Gmail 401 during a tool call yields MCP HTTP 401 with resource_metadata", async () => {
  await withServer(
    (url) => {
      if (url.endsWith("/gmail/v1/users/me/profile")) return jsonResponse({ emailAddress: "a@example.com" });
      return jsonResponse({ error: { code: 401 } }, 401);
    },
    async ({ baseUrl }) => {
      const response = await postMcp(
        baseUrl,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "gmail_list_messages", arguments: {} },
        },
        "revoked-token",
      );
      assert.equal(response.status, 401);
      assert.equal(
        response.headers.get("www-authenticate"),
        `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp"`,
      );
    },
  );
});
