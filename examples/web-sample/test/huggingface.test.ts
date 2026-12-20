import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import { freePort, startSpawnedServer, webSampleServerPath } from "../scripts/fixtures.ts";

interface WebSample {
  baseUrl: string;
  stop: () => Promise<void>;
  stdout: () => string;
}

interface FakeHuggingFaceServer {
  baseUrl: string;
  calls: Array<{ name: string; arguments: Record<string, unknown> }>;
  initializations: number;
  stop: () => Promise<void>;
}

const DAILY = "hf://papers/daily/latest";
const TRENDING = "hf://papers/trending";
const TRENDING_HINT = "Daily Papers is empty right now. Showing trending papers instead.";
const EMPTY_HINT = "No papers returned right now.";
const UNAVAILABLE_NOTICE = "Top papers are unavailable (Hugging Face MCP is unavailable right now. Try again in a moment.).";

function paperCalls(...uris: string[]): FakeHuggingFaceServer["calls"] {
  return uris.map((uri) => ({ name: "hf_fs", arguments: { operations: [{ cmd: "ls", args: [uri, "--limit", "3"] }] } }));
}

const PAPER_COUNT = 10;
const PAPERS = Array.from({ length: PAPER_COUNT }, (_, index) => {
  const rank = index + 1;
  return {
    type: "paper",
    name: `2612.${String(10000 + rank)}`,
    path: `2612.${String(10000 + rank)}`,
    uri: `hf://papers/2612.${String(10000 + rank)}`,
    title: `Top paper number ${rank} about MCP`,
    description: `Summary of top paper number ${rank}.`,
    upvotes: PAPER_COUNT - index,
    url: `https://huggingface.co/papers/2612.${String(10000 + rank)}`,
    arxiv_url: `https://arxiv.org/abs/2612.${String(10000 + rank)}`,
  };
});

/**
 * Stand-in for https://huggingface.co/mcp: anonymous Streamable HTTP MCP server
 * that requires the `mcp-session-id` header returned by `initialize` on every
 * later call, and serves `hf_fs` with structuredContent like the real server.
 */
async function startFakeHuggingFaceServer(
  feeds: Record<string, unknown[] | Record<string, unknown>> = { [DAILY]: PAPERS },
): Promise<FakeHuggingFaceServer> {
  const calls: FakeHuggingFaceServer["calls"] = [];
  const sessionId = "hf-test-session-id";
  let initializations = 0;
  let baseUrl = "";
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", baseUrl || "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (url.pathname !== "/mcp") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not_found" }));
      return;
    }
    if (req.method === "DELETE") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json", allow: "POST, DELETE" });
      res.end(JSON.stringify({ error: "method_not_allowed" }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    const method = String(message.method ?? "");
    if (method !== "initialize" && req.headers["mcp-session-id"] !== sessionId) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id ?? null, error: { code: -32600, message: "Session ID required" } }));
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(message, "id")) {
      res.writeHead(202);
      res.end();
      return;
    }
    const id = message.id;
    let payload: Record<string, unknown>;
    if (method === "initialize") {
      initializations++;
      payload = {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "co.huggingface/mcp", version: "0.5.8" },
        },
      };
    } else if (method === "tools/list") {
      payload = {
        jsonrpc: "2.0",
        id,
        result: {
          tools: [
            {
              name: "hf_fs",
              description: "Browse Hugging Face Hub URIs such as hf://papers/daily/latest.",
              inputSchema: {
                type: "object",
                properties: {
                  operations: {
                    type: "array",
                    minItems: 1,
                    maxItems: 10,
                    items: {
                      type: "object",
                      properties: { cmd: { type: "string" }, args: { type: "array", items: { type: "string" } } },
                      required: ["cmd", "args"],
                    },
                  },
                },
                required: ["operations"],
              },
            },
          ],
        },
      };
    } else if (method === "tools/call") {
      const params = (message.params ?? {}) as Record<string, unknown>;
      const name = String(params.name ?? "");
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      calls.push({ name, arguments: args });
      if (name !== "hf_fs") {
        payload = { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${name}` } };
      } else {
        const operations = Array.isArray(args.operations) ? (args.operations as Array<Record<string, unknown>>) : [];
        const first = operations[0] ?? {};
        const operationArgs = Array.isArray(first.args) ? first.args.map(String) : [];
        const uri = operationArgs[0] ?? "";
        const feed = feeds[uri] ?? { isError: true };
        payload = {
          jsonrpc: "2.0",
          id,
          result: Array.isArray(feed) ? {
            content: [{ type: "text", text: `## Operation 1\n\n# hf_fs ls\n\nURI: \`${uri}\`` }],
            structuredContent: {
              results: [{ index: 0, status: "success", result: { uri, op: "ls", entries: feed } }],
            },
          } : feed,
        };
      }
    } else {
      payload = { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${String(method)}` } };
    }
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (method === "initialize") headers["mcp-session-id"] = sessionId;
    res.writeHead(200, headers);
    res.end(JSON.stringify(payload));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("No address");
  baseUrl = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl,
    calls,
    get initializations() { return initializations; },
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function startWebSample(vaultDir: string, env: Record<string, string> = {}): Promise<WebSample> {
  return await startSpawnedServer(webSampleServerPath, {
    WEB_SAMPLE_DISABLE_DOTENV: "1",
    WEB_SAMPLE_VAULT_DIR: vaultDir,
    WEB_SAMPLE_START_LOCAL_SERVERS: "0",
    LOCAL_MCP_URL: "",
    BLUESKY_MCP_URL: `http://127.0.0.1:${await freePort()}/mcp`,
    ...env,
  });
}

async function postJson(url: string, body: unknown): Promise<{ status: number; body: any; text: string }> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: any = null;
  try {
    parsed = text.length > 0 ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed, text };
}

async function isListening(port: number): Promise<boolean> {
  return await new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    let settled = false;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function papersSection(home: string): string {
  const match = home.match(/<section\b[^>]*\bid="huggingface-section"[^>]*>[\s\S]*?<\/section>/);
  assert.ok(match, "home should render the Hugging Face section");
  return match[0];
}

test("default run starts no local servers, offers remote presets, and renders the top 3 Hugging Face papers over MCP", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-hf-default-"));
  const localPort = await freePort();
  const gmailPort = await freePort();
  const mastodonPort = await freePort();
  const hf = await startFakeHuggingFaceServer();
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"), {
      LOCAL_MCP_PORT: String(localPort),
      GMAIL_MCP_PORT: String(gmailPort),
      MASTODON_MCP_PORT: String(mastodonPort),
      LOCAL_MCP_URL: "",
      GMAIL_MCP_URL: "",
      MASTODON_MCP_URL: "",
      HF_MCP_URL: `${hf.baseUrl}/mcp`,
    });
    assert.doesNotMatch(web.stdout(), /Auto-started/);
    assert.equal(await isListening(localPort), false);
    assert.equal(await isListening(gmailPort), false);
    assert.equal(await isListening(mastodonPort), false);

    const profilesResponse = await fetch(`${web.baseUrl}/api/profiles`);
    assert.equal(profilesResponse.status, 200);
    const profiles = (await profilesResponse.json()) as any;
    assert.deepEqual(
      (profiles.profiles as Array<{ id: string }>).map((profile) => profile.id),
      ["github", "notion", "huggingface", "bluesky", "stackoverflow"],
    );
    const huggingFace = (profiles.profiles as any[]).find((profile) => profile.id === "huggingface");
    assert.equal(huggingFace.kind, "profile");
    assert.equal(huggingFace.profile, "huggingface");
    assert.equal(huggingFace.configured, true);

    const homeResponse = await fetch(`${web.baseUrl}/`);
    assert.equal(homeResponse.status, 200);
    const home = await homeResponse.text();
    const papers = papersSection(home);
    assert.match(papers, /Top 3 papers on Hugging Face/i);
    assert.match(papers, /Top paper number 1 about MCP/);
    assert.match(papers, /Top paper number 3 about MCP/);
    assert.doesNotMatch(papers, /Top paper number 4 about MCP/);
    assert.match(papers, /href="https:\/\/huggingface\.co\/papers\/2612\.10001"/);
    assert.match(papers, /8 upvotes/);
    assert.ok(
      papers.indexOf("Top paper number 1 about MCP") < papers.indexOf("Top paper number 3 about MCP"),
      "papers should render in server order (highest upvotes first)",
    );
    assert.ok(!papers.includes(TRENDING_HINT));
    assert.doesNotMatch(home, /Sign in with Mastodon/);
    assert.doesNotMatch(home, /gmail-section/);
    assert.deepEqual(hf.calls, paperCalls(DAILY));

    const mastodonConnect = await postJson(`${web.baseUrl}/api/connections`, { profile: "mastodon" });
    assert.equal(mastodonConnect.status, 400);
    const gmailConnect = await postJson(`${web.baseUrl}/api/connections`, { profile: "gmail" });
    assert.equal(gmailConnect.status, 400);
  } finally {
    if (web) await web.stop();
    await hf.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("WEB_SAMPLE_START_LOCAL_SERVERS=1 opts back into the local example servers and blog home", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-local-optin-"));
  const localPort = await freePort();
  const gmailPort = await freePort();
  const mastodonPort = await freePort();
  const hf = await startFakeHuggingFaceServer();
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"), {
      WEB_SAMPLE_START_LOCAL_SERVERS: "1",
      LOCAL_MCP_PORT: String(localPort),
      GMAIL_MCP_PORT: String(gmailPort),
      MASTODON_MCP_PORT: String(mastodonPort),
      LOCAL_MCP_URL: "",
      GMAIL_MCP_URL: "",
      MASTODON_MCP_URL: "",
      HF_MCP_URL: `${hf.baseUrl}/mcp`,
    });
    assert.match(web.stdout(), /Auto-started local custom MCP server/);
    assert.equal(await isListening(localPort), true);

    const profiles = (await (await fetch(`${web.baseUrl}/api/profiles`)).json()) as any;
    assert.deepEqual(
      (profiles.profiles as Array<{ id: string }>).map((profile) => profile.id),
      ["local-custom", "github", "notion", "huggingface", "bluesky", "stackoverflow", "gmail", "mastodon"],
    );

    const home = await (await fetch(`${web.baseUrl}/`)).text();
    assert.match(home, /Connect anything, authorize anywhere/);
    assert.match(home, /Top 3 papers on Hugging Face/i);
    assert.doesNotMatch(home, /Sign in with Mastodon/);
    assert.equal(hf.calls.length > 0, true);
  } finally {
    if (web) await web.stop();
    await hf.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

const TRENDING_PAPERS = PAPERS.slice(0, 4).map((paper, index) => ({ ...paper, title: `Trending paper ${index + 1}` }));

for (const scenario of [
  { name: "shows up to 3 trending papers with a hint when daily entries are empty", daily: [], trending: TRENDING_PAPERS, calls: paperCalls(DAILY, TRENDING), notice: TRENDING_HINT },
  { name: "keeps the empty message when both feeds are empty", daily: [], trending: [], calls: paperCalls(DAILY, TRENDING), notice: EMPTY_HINT },
  { name: "does not fall back for an unrecognized daily payload", daily: { content: [{ type: "text", text: "No papers found" }] }, trending: TRENDING_PAPERS, calls: paperCalls(DAILY), notice: EMPTY_HINT },
  { name: "does not fall back when daily entries are nonempty but untitled", daily: [{ type: "paper" }], trending: TRENDING_PAPERS, calls: paperCalls(DAILY), notice: EMPTY_HINT },
  { name: "does not fall back after an hf_fs tool error", daily: { isError: true, structuredContent: { results: [{ index: 0, status: "success", result: { uri: DAILY, op: "ls", entries: [] } }] } }, trending: TRENDING_PAPERS, calls: paperCalls(DAILY), notice: UNAVAILABLE_NOTICE },
  { name: "does not fall back after an hf_fs operation error", daily: { structuredContent: { results: [{ index: 0, status: "error", result: { uri: DAILY, op: "ls", entries: [] } }] } }, trending: TRENDING_PAPERS, calls: paperCalls(DAILY), notice: EMPTY_HINT },
]) {
  test(`Hugging Face ${scenario.name}`, async () => {
    const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-hf-"));
    const hf = await startFakeHuggingFaceServer({ [DAILY]: scenario.daily, [TRENDING]: scenario.trending });
    let web: WebSample | null = null;
    try {
      web = await startWebSample(join(dir, "vault"), { HF_MCP_URL: `${hf.baseUrl}/mcp` });
      const response = await fetch(`${web.baseUrl}/`);
      assert.equal(response.status, 200);
      const papers = papersSection(await response.text());
      assert.deepEqual(hf.calls, scenario.calls);
      assert.equal(hf.initializations, 1);
      for (const notice of [TRENDING_HINT, EMPTY_HINT, UNAVAILABLE_NOTICE]) {
        const style = notice === UNAVAILABLE_NOTICE ? "notice" : "hint";
        assert.equal(papers.includes(`<p class="${style}">${notice}</p>`), notice === scenario.notice, notice);
      }
      if (scenario.notice === TRENDING_HINT) {
        assert.deepEqual([...papers.matchAll(/>(Trending paper \d+)<\/a>/g)].map((match) => match[1]), [
          "Trending paper 1", "Trending paper 2", "Trending paper 3",
        ]);
      } else {
        assert.doesNotMatch(papers, /class="paper-list"/);
      }
    } finally {
      if (web) await web.stop();
      await hf.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
}

test("default home still renders when the Hugging Face MCP server is unreachable", async () => {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-hf-down-"));
  const deadPort = await freePort();
  let web: WebSample | null = null;
  try {
    web = await startWebSample(join(dir, "vault"), {
      LOCAL_MCP_PORT: String(await freePort()),
      GMAIL_MCP_PORT: String(await freePort()),
      MASTODON_MCP_PORT: String(await freePort()),
      LOCAL_MCP_URL: "",
      GMAIL_MCP_URL: "",
      MASTODON_MCP_URL: "",
      HF_MCP_URL: `http://127.0.0.1:${deadPort}/mcp`,
      BLUESKY_MCP_URL: `http://127.0.0.1:${deadPort}/mcp`,
    });
    const homeResponse = await fetch(`${web.baseUrl}/`);
    assert.equal(homeResponse.status, 200);
    const papers = papersSection(await homeResponse.text());
    assert.match(papers, /Top 3 papers on Hugging Face/i);
    assert.ok(papers.includes(UNAVAILABLE_NOTICE));
    assert.ok(!papers.includes(TRENDING_HINT));
  } finally {
    if (web) await web.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
