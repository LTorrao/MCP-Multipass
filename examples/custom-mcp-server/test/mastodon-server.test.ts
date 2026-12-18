import test from "node:test";
import assert from "node:assert/strict";
import { startMastodonMcpServer } from "../src/mastodon-server.ts";
import type { MastodonMcpServer } from "../src/mastodon-server.ts";

interface MockCall {
  url: string;
  method: string;
  authorization: string | null;
  contentType: string | null;
  body: string | null;
}

type MockHandler = (url: string, init: RequestInit | undefined) => Response | Promise<Response>;

function createMockFetch(handler: MockHandler): { fetchImpl: typeof fetch; calls: MockCall[] } {
  const calls: MockCall[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const headers = new Headers(init?.headers);
    calls.push({
      url,
      method: init?.method ?? "GET",
      authorization: headers.get("authorization"),
      contentType: headers.get("content-type"),
      body: typeof init?.body === "string" ? init.body : null,
    });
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

const INSTANCE = "https://mastodon.test";
const CALLBACK_URL = "http://127.0.0.1:8765/callback";
const CLIENT_SECRET = "test-client-secret-value";

async function withServer(
  handler: MockHandler,
  run: (ctx: { server: MastodonMcpServer; baseUrl: string; calls: MockCall[] }) => Promise<void>,
  options: { instanceUrl?: string; callbackUrl?: string } = {},
): Promise<void> {
  const { fetchImpl, calls } = createMockFetch(handler);
  const server = await startMastodonMcpServer({
    port: 0,
    host: "127.0.0.1",
    fetchImpl,
    instanceUrl: options.instanceUrl ?? INSTANCE,
    callbackUrl: options.callbackUrl ?? CALLBACK_URL,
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

test("GET /oauth-client registers the app lazily once and returns the cached client", async () => {
  const { fetchImpl, calls } = createMockFetch((url, init) => {
    if (url === `${INSTANCE}/api/v1/apps` && init?.method === "POST") {
      return jsonResponse({ client_id: "cid-1", client_secret: CLIENT_SECRET });
    }
    return jsonResponse({ error: "unexpected" }, 500);
  });
  const server = await startMastodonMcpServer({
    port: 0,
    host: "127.0.0.1",
    fetchImpl,
    instanceUrl: INSTANCE,
    callbackUrl: CALLBACK_URL,
  });
  const baseUrl = `http://127.0.0.1:${server.port}`;
  try {
    // Lazy: no registration before the first /oauth-client request.
    assert.equal(calls.length, 0);

    const first = await fetch(`${baseUrl}/oauth-client`);
    assert.equal(first.status, 200);
    const firstBody = (await first.json()) as any;
    assert.deepEqual(firstBody, {
      instance: INSTANCE,
      clientId: "cid-1",
      clientSecret: CLIENT_SECRET,
      scopes: ["read:statuses", "read:accounts"],
      callbackUrl: CALLBACK_URL,
    });

    const second = await fetch(`${baseUrl}/oauth-client`);
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), firstBody);

    assert.equal(calls.length, 1);
    const registration = calls[0];
    assert.equal(registration.url, `${INSTANCE}/api/v1/apps`);
    assert.equal(registration.method, "POST");
    assert.match(registration.contentType ?? "", /^application\/x-www-form-urlencoded/);
    const form = new URLSearchParams(registration.body ?? "");
    assert.equal(form.get("client_name"), "MCP Multipass Web Sample");
    assert.equal(form.get("redirect_uris"), CALLBACK_URL);
    assert.equal(form.get("scopes"), "read:statuses read:accounts");
    assert.equal(form.get("website"), "https://github.com/LTorrao/MCP-Multipass");
  } finally {
    await server.close();
  }
});

test("GET /oauth-client returns a generic 502 when app registration fails", async () => {
  await withServer(
    () => new Response("upstream secret raw error text", { status: 500 }),
    async ({ baseUrl }) => {
      const response = await fetch(`${baseUrl}/oauth-client`);
      assert.equal(response.status, 502);
      const text = await response.text();
      assert.ok(text.includes("error"), "expected a JSON error body");
      assert.ok(!text.includes("upstream secret raw error text"), "raw upstream error must not be echoed");
      assert.ok(!text.includes(CLIENT_SECRET), "client secret must not be leaked");
    },
  );
});

test("GET /.well-known/oauth-protected-resource/mcp returns Mastodon metadata", async () => {
  await withServer(
    () => jsonResponse({}),
    async ({ baseUrl }) => {
      const response = await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`);
      assert.equal(response.status, 200);
      const body = (await response.json()) as any;
      assert.deepEqual(body, {
        resource: `${baseUrl}/mcp`,
        authorization_servers: [INSTANCE],
        scopes_supported: ["read:statuses", "read:accounts"],
      });
    },
  );
});

test("GET /health lists the Mastodon tools", async () => {
  await withServer(
    () => jsonResponse({}),
    async ({ baseUrl }) => {
      const response = await fetch(`${baseUrl}/health`);
      assert.equal(response.status, 200);
      const body = (await response.json()) as any;
      assert.equal(body.status, "ok");
      assert.deepEqual(body.tools, ["mastodon_list_posts", "mastodon_get_post", "mastodon_trending_tags"]);
    },
  );
});

test("POST /mcp without Authorization returns 401 with resource_metadata and does not call upstream", async () => {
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

test("POST /mcp with a token rejected by Mastodon returns 401 with resource_metadata", async () => {
  await withServer(
    (url) => {
      if (url === `${INSTANCE}/api/v1/accounts/verify_credentials`) {
        return jsonResponse({ error: "unauthorized" }, 401);
      }
      return jsonResponse({ error: "unexpected" }, 500);
    },
    async ({ baseUrl, calls }) => {
      const response = await postMcp(baseUrl, { jsonrpc: "2.0", id: 1, method: "ping" }, "expired-token");
      assert.equal(response.status, 401);
      assert.equal(
        response.headers.get("www-authenticate"),
        `Bearer resource_metadata="${baseUrl}/.well-known/oauth-protected-resource/mcp"`,
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, `${INSTANCE}/api/v1/accounts/verify_credentials`);
      assert.equal(calls[0].authorization, "Bearer expired-token");
    },
  );
});

test("POST /mcp returns 502 when verify_credentials fails with a non-401 error", async () => {
  await withServer(
    () => new Response("upstream secret raw error text", { status: 500 }),
    async ({ baseUrl }) => {
      const response = await postMcp(baseUrl, { jsonrpc: "2.0", id: 1, method: "ping" }, "some-token");
      assert.equal(response.status, 502);
      const text = await response.text();
      assert.ok(text.includes("error"), "expected a JSON error body");
      assert.ok(!text.includes("upstream secret raw error text"), "raw upstream error must not be echoed");
    },
  );
});

test("initialize, notifications/initialized and tools/list follow MCP conventions", async () => {
  await withServer(
    (url) => {
      if (url === `${INSTANCE}/api/v1/accounts/verify_credentials`) {
        return jsonResponse({ id: "acct-1", acct: "alice", display_name: "Alice" });
      }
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
      assert.equal(initBody.result.serverInfo.name, "mcp-multipass-mastodon");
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

      const listResponse = await postMcp(baseUrl, { jsonrpc: "2.0", id: 2, method: "tools/list" }, "valid-token");
      assert.equal(listResponse.status, 200);
      const listBody = (await listResponse.json()) as any;
      const names = listBody.result.tools.map((tool: any) => tool.name);
      assert.deepEqual(names, ["mastodon_list_posts", "mastodon_get_post", "mastodon_trending_tags"]);
    },
  );
});

test("mastodon_list_posts defaults limit to 30, clamps to 1..40 and maps statuses with plain text", async () => {
  const statusesUrls: string[] = [];
  const longText = "A".repeat(220);
  await withServer(
    (url) => {
      if (url === `${INSTANCE}/api/v1/accounts/verify_credentials`) {
        return jsonResponse({ id: "acct-1", acct: "alice", display_name: "Alice" });
      }
      if (url.startsWith(`${INSTANCE}/api/v1/accounts/acct-1/statuses?`)) {
        statusesUrls.push(url);
        if (statusesUrls.length > 1) {
          return jsonResponse([]);
        }
        return jsonResponse([
          {
            id: "s1",
            created_at: "2025-12-01T10:00:00.000Z",
            url: "https://mastodon.test/@alice/s1",
            uri: "https://mastodon.test/users/alice/statuses/s1",
            content: "<p>Hello &amp; welcome &lt;3</p><p>Line two</p>",
            account: { acct: "alice", display_name: "Alice" },
          },
          {
            id: "s2",
            created_at: "2025-12-02T10:00:00.000Z",
            uri: "https://mastodon.test/users/alice/statuses/s2",
            content: `<p>${longText}</p>`,
            account: { acct: "", display_name: "Alice Display" },
          },
        ]);
      }
      return jsonResponse({ error: "unexpected url" }, 404);
    },
    async ({ baseUrl, calls }) => {
      const body = await callTool(baseUrl, "mastodon_list_posts", {});
      assert.equal(body.error, undefined);
      const content = body.result.content;
      assert.equal(content.length, 1);
      assert.equal(content[0].type, "text");
      const parsed = JSON.parse(content[0].text);
      assert.equal(parsed.length, 2);
      assert.deepEqual(parsed[0], {
        id: "s1",
        author: "alice",
        createdAt: "2025-12-01T10:00:00.000Z",
        url: "https://mastodon.test/@alice/s1",
        text: "Hello & welcome <3 Line two",
        snippet: "Hello & welcome <3 Line two",
      });
      assert.equal(parsed[1].author, "Alice Display");
      assert.equal(parsed[1].url, "https://mastodon.test/users/alice/statuses/s2");
      assert.equal(parsed[1].text, longText);
      assert.equal(parsed[1].snippet.length, 160);
      assert.equal(parsed[1].snippet, longText.slice(0, 160));

      await callTool(baseUrl, "mastodon_list_posts", { limit: 999 });
      await callTool(baseUrl, "mastodon_list_posts", { limit: 0 });
      assert.deepEqual(statusesUrls, [
        `${INSTANCE}/api/v1/accounts/acct-1/statuses?limit=30&exclude_replies=true&exclude_reblogs=true`,
        `${INSTANCE}/api/v1/accounts/acct-1/statuses?limit=40&exclude_replies=true&exclude_reblogs=true`,
        `${INSTANCE}/api/v1/accounts/acct-1/statuses?limit=1&exclude_replies=true&exclude_reblogs=true`,
      ]);
      // Every Mastodon call used the request's bearer token.
      for (const call of calls) {
        assert.equal(call.authorization, "Bearer test-token");
      }
    },
  );
});

test("mastodon_get_post returns post details and maps unknown post to an invalid params error", async () => {
  await withServer(
    (url) => {
      if (url === `${INSTANCE}/api/v1/accounts/verify_credentials`) {
        return jsonResponse({ id: "acct-1", acct: "alice", display_name: "Alice" });
      }
      if (url === `${INSTANCE}/api/v1/statuses/s1`) {
        return jsonResponse({
          id: "s1",
          created_at: "2025-12-01T10:00:00.000Z",
          url: "https://mastodon.test/@alice/s1",
          content: "<p>Body &quot;quoted&quot;</p>",
          account: { acct: "alice", display_name: "Alice" },
        });
      }
      if (url === `${INSTANCE}/api/v1/statuses/missing1`) {
        return jsonResponse({ error: "Record not found" }, 404);
      }
      return jsonResponse({ error: "unexpected url" }, 404);
    },
    async ({ baseUrl }) => {
      const body = await callTool(baseUrl, "mastodon_get_post", { id: "s1" });
      assert.equal(body.error, undefined);
      assert.deepEqual(JSON.parse(body.result.content[0].text), {
        id: "s1",
        author: "alice",
        createdAt: "2025-12-01T10:00:00.000Z",
        url: "https://mastodon.test/@alice/s1",
        text: 'Body "quoted"',
      });

      const missing = await callTool(baseUrl, "mastodon_get_post", { id: "missing1" });
      assert.equal(missing.error.code, -32602);
      assert.equal(missing.error.message, "Unknown post: missing1");

      const invalid = await callTool(baseUrl, "mastodon_get_post", { id: "bad id!" });
      assert.equal(invalid.error.code, -32602);
    },
  );
});

test("invalid tool arguments return a JSON-RPC invalid params error", async () => {
  await withServer(
    (url) => {
      if (url === `${INSTANCE}/api/v1/accounts/verify_credentials`) {
        return jsonResponse({ id: "acct-1", acct: "alice", display_name: "Alice" });
      }
      return jsonResponse({}, 404);
    },
    async ({ baseUrl }) => {
      const missingId = await callTool(baseUrl, "mastodon_get_post", {});
      assert.equal(missingId.error.code, -32602);
      const badLimit = await callTool(baseUrl, "mastodon_list_posts", { limit: "many" });
      assert.equal(badLimit.error.code, -32602);
    },
  );
});

test("a Mastodon 401 during a tool call yields MCP HTTP 401 with resource_metadata", async () => {
  await withServer(
    (url) => {
      if (url === `${INSTANCE}/api/v1/accounts/verify_credentials`) {
        return jsonResponse({ id: "acct-1", acct: "alice", display_name: "Alice" });
      }
      return jsonResponse({ error: "unauthorized" }, 401);
    },
    async ({ baseUrl }) => {
      const response = await postMcp(
        baseUrl,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "mastodon_get_post", arguments: { id: "s1" } },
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

test("mastodon_trending_tags maps tag entities with latest-day usage, clamps limit and falls back to /api/v1/trends on 404", async () => {
  const trendsUrls: string[] = [];
  await withServer(
    (url) => {
      if (url === `${INSTANCE}/api/v1/accounts/verify_credentials`) {
        return jsonResponse({ id: "acct-1", acct: "alice", display_name: "Alice" });
      }
      if (url.startsWith(`${INSTANCE}/api/v1/trends/tags?`)) {
        trendsUrls.push(url);
        if (trendsUrls.length > 2) {
          return jsonResponse([], 404);
        }
        return jsonResponse([
          {
            name: "introductions",
            url: "https://mastodon.test/tags/introductions",
            history: [
              { day: "1735603200", uses: "10", accounts: "3" },
              { day: "1735689600", uses: "42", accounts: "7" },
            ],
          },
          { name: "mastodon", url: "https://mastodon.test/tags/mastodon", history: [] },
        ]);
      }
      if (url.startsWith(`${INSTANCE}/api/v1/trends?`)) {
        trendsUrls.push(url);
        return jsonResponse([
          { name: "legacy", url: "https://mastodon.test/tags/legacy", history: [{ day: "1735689600", uses: "5", accounts: "2" }] },
        ]);
      }
      return jsonResponse({ error: "unexpected url" }, 404);
    },
    async ({ baseUrl, calls }) => {
      const body = await callTool(baseUrl, "mastodon_trending_tags", {});
      assert.equal(body.error, undefined);
      const parsed = JSON.parse(body.result.content[0].text);
      assert.equal(parsed.length, 2);
      // uses/accounts come from the history entry with the greatest day timestamp.
      assert.deepEqual(parsed[0], {
        name: "introductions",
        url: "https://mastodon.test/tags/introductions",
        uses: 42,
        accounts: 7,
      });
      assert.deepEqual(parsed[1], { name: "mastodon", url: "https://mastodon.test/tags/mastodon", uses: 0, accounts: 0 });

      await callTool(baseUrl, "mastodon_trending_tags", { limit: 999 });
      await callTool(baseUrl, "mastodon_trending_tags", { limit: 0 });
      assert.deepEqual(trendsUrls, [
        `${INSTANCE}/api/v1/trends/tags?limit=20`,
        `${INSTANCE}/api/v1/trends/tags?limit=40`,
        `${INSTANCE}/api/v1/trends/tags?limit=1`,
        `${INSTANCE}/api/v1/trends?limit=1`,
      ]);
      const legacyBody = await callTool(baseUrl, "mastodon_trending_tags", {});
      const legacy = JSON.parse(legacyBody.result.content[0].text);
      assert.equal(legacy.length, 1);
      assert.deepEqual(legacy[0], { name: "legacy", url: "https://mastodon.test/tags/legacy", uses: 5, accounts: 2 });
      // Every Mastodon call used the request's bearer token.
      for (const call of calls) {
        assert.equal(call.authorization, "Bearer test-token");
      }
    },
  );
});

test("no response other than /oauth-client contains the client secret", async () => {
  await withServer(
    (url) => {
      if (url === `${INSTANCE}/api/v1/apps`) {
        return jsonResponse({ client_id: "cid-1", client_secret: CLIENT_SECRET });
      }
      if (url === `${INSTANCE}/api/v1/accounts/verify_credentials`) {
        return jsonResponse({ id: "acct-1", acct: "alice", display_name: "Alice" });
      }
      if (url.startsWith(`${INSTANCE}/api/v1/accounts/acct-1/statuses?`)) {
        return jsonResponse([]);
      }
      return jsonResponse({}, 404);
    },
    async ({ baseUrl }) => {
      const oauth = await (await fetch(`${baseUrl}/oauth-client`)).text();
      assert.ok(oauth.includes(CLIENT_SECRET), "registration response exposes the secret to the local caller");

      const health = await (await fetch(`${baseUrl}/health`)).text();
      const prm = await (await fetch(`${baseUrl}/.well-known/oauth-protected-resource/mcp`)).text();
      const unauthorized = await (await postMcp(baseUrl, { jsonrpc: "2.0", id: 1, method: "ping" })).text();
      const toolBody = await callTool(baseUrl, "mastodon_list_posts", {});
      for (const text of [health, prm, unauthorized, JSON.stringify(toolBody)]) {
        assert.ok(!text.includes(CLIENT_SECRET), "client secret must not appear outside /oauth-client");
      }
    },
  );
});
