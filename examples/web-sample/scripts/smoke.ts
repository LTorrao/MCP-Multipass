import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenVault } from "../../../packages/token-vault/src/index.ts";
import {
  customServerPath,
  oauthFixturePath,
  startAuthGatedMcpServer,
  startSpawnedServer,
  startToolMcpServer,
  webSampleServerPath,
} from "./fixtures.ts";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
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

async function completeAuthorization(authorizationUrl: string): Promise<void> {
  const authorizeResponse = await fetch(authorizationUrl, { redirect: "manual" });
  assert(authorizeResponse.status === 302, `authorize expected 302, got ${authorizeResponse.status}`);
  const location = authorizeResponse.headers.get("location");
  assert(location, "authorize response missing location");
  const callbackResponse = await fetch(location);
  assert(callbackResponse.status === 200, `callback expected 200, got ${callbackResponse.status}`);
}

async function waitForAttempt(baseUrl: string, attemptId: string): Promise<any> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const response = await fetch(`${baseUrl}/api/authorizations/${encodeURIComponent(attemptId)}`);
    assert(response.status === 200, `attempt lookup returned ${response.status}`);
    const body = (await response.json()) as any;
    if (body.status === "connected") return body;
    if (body.status === "failed") throw new Error(`Authorization attempt failed: ${String(body.error)}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Timed out waiting for authorization attempt");
}

async function main(): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "mcp-multipass-web-smoke-"));
  const vaultDir = join(dir, "vault");
  const custom = await startSpawnedServer(customServerPath);
  const fixture = await startSpawnedServer(oauthFixturePath);
  const authServer = await startAuthGatedMcpServer(fixture.baseUrl);
  const github = await startToolMcpServer([
    {
      name: "create_issue",
      description: "Create a GitHub issue with a title and body.",
      inputSchema: {
        type: "object",
        properties: { title: { type: "string" }, body: { type: "string" } },
        required: ["title", "body"],
      },
      handler: (args) => ({ number: 7, html_url: "https://github.com/example/blog/issues/7", title: args.title }),
    },
  ]);
  let web: Awaited<ReturnType<typeof startSpawnedServer>> | null = null;

  try {
    const customUrl = `${custom.baseUrl}/mcp`;
    web = await startSpawnedServer(webSampleServerPath, {
      WEB_SAMPLE_DISABLE_DOTENV: "1",
      WEB_SAMPLE_VAULT_DIR: vaultDir,
      WEB_SAMPLE_START_LOCAL_SERVERS: "1",
      LOCAL_MCP_URL: customUrl,
      MASTODON_MCP_URL: "https://mastodon.invalid/mcp",
      HF_MCP_URL: "http://127.0.0.1:9/mcp",
      BLUESKY_MCP_URL: "http://127.0.0.1:9/mcp",
    });
    const baseUrl = web.baseUrl;
    const vault = new TokenVault({
      keyFilePath: join(vaultDir, "vault.key"),
      vaultFilePath: join(vaultDir, "vault.json"),
    });

    const healthResponse = await fetch(`${baseUrl}/health`);
    assert(healthResponse.status === 200, `health returned ${healthResponse.status}`);
    const health = (await healthResponse.json()) as any;
    assert(health.status === "ok", "health status not ok");
    assert(health.service === "mcp-multipass-web-sample", "unexpected health service");
    assert(health.aiInvolved === false, "health must report no AI involvement");

    const pageResponse = await fetch(`${baseUrl}/`);
    assert(pageResponse.status === 200, `index returned ${pageResponse.status}`);
    const page = await pageResponse.text();
    assert(page.includes("MCP Multipass Blog"), "index page missing blog title");
    assert(/No AI/i.test(page), "index page missing no-AI statement");

    const profilesResponse = await fetch(`${baseUrl}/api/profiles`);
    assert(profilesResponse.status === 200, `profiles returned ${profilesResponse.status}`);
    const profiles = (await profilesResponse.json()) as any;
    const profileIds = (profiles.profiles as any[]).map((profile) => profile.id).sort();
    assert(profileIds.join(",") === "bluesky,github,gmail,huggingface,local-custom,mastodon,notion,stackoverflow", `unexpected profiles: ${profileIds.join(",")}`);
    assert(!JSON.stringify(profiles).includes("clientSecret"), "profiles must not expose secrets");

    // 0. Blog pages render posts over MCP from the local custom server and keep Integrations controls.
    const homeResponse = await fetch(`${baseUrl}/`);
    assert(homeResponse.status === 200, `home returned ${homeResponse.status}`);
    const home = await homeResponse.text();
    assert(home.includes("Connect anything, authorize anywhere"), "home missing local post title");
    assert(/MCP Multipass/.test(home), "home missing MCP Multipass title");
    assert(/No AI/i.test(home), "home missing no-AI statement");
    assert(home.includes('rel="icon" href="/icon.png"'), "home missing favicon link");
    assert(home.includes('class="site-logo"'), "home missing site logo");
    const iconResponse = await fetch(`${baseUrl}/icon.png`);
    assert(iconResponse.status === 200, `icon.png returned ${iconResponse.status}`);
    const postResponse = await fetch(`${baseUrl}/posts/connect-anything`);
    assert(postResponse.status === 200, `post page returned ${postResponse.status}`);
    const post = await postResponse.text();
    assert(post.includes("Service integration is usually rebuilt in every app"), "post page missing body");
    const integrationsResponse = await fetch(`${baseUrl}/integrations`);
    assert(integrationsResponse.status === 200, `integrations returned ${integrationsResponse.status}`);
    const integrations = await integrationsResponse.text();
    assert(integrations.includes("Connect MCP servers"), "integrations missing connect section");
    assert(integrations.includes("Connect by URL"), "integrations missing connect-by-URL form");
    assert(integrations.includes("Call tool"), "integrations missing tool-call form");

    // 1. Generic no-auth MCP server connected only by URL.
    const customConnect = await postJson(`${baseUrl}/api/connections`, { url: customUrl });
    assert(customConnect.status === 200, `custom connect returned ${customConnect.status}: ${customConnect.text}`);
    assert(customConnect.body.status === "connected", "custom connect did not return connected");
    assert(customConnect.body.connectionId === customUrl, "custom connection id mismatch");

    const customTools = await postJson(`${baseUrl}/api/tools/list`, { connection: customUrl });
    assert(customTools.status === 200, `custom tools/list returned ${customTools.status}`);
    const customToolNames = (customTools.body.tools as any[]).map((tool) => tool.name).sort();
    assert(customToolNames.join(",") === "echo,list_files,posts_get,posts_list,tasks_create,tasks_delete,tasks_list,tasks_update,time", `unexpected custom tools: ${customToolNames.join(",")}`);

    const echo = await postJson(`${baseUrl}/api/tools/call`, {
      connection: customUrl,
      tool: "echo",
      arguments: { message: "smoke hello" },
    });
    assert(echo.status === 200, `custom tools/call returned ${echo.status}`);
    assert(echo.body.result.content[0].text === "smoke hello", "custom echo result mismatch");

    const files = await postJson(`${baseUrl}/api/tools/call`, {
      connection: customUrl,
      tool: "list_files",
      arguments: { path: "." },
    });
    assert(files.status === 200, `custom list_files returned ${files.status}`);
    assert(String(files.body.result.content[0].text).includes("hello.txt"), "custom list_files missing hello.txt");

    // 1b. Feedback: blocked with clear Integrations guidance, then filed through a connected GitHub tool.
    const feedbackPageResponse = await fetch(`${baseUrl}/feedback`);
    assert(feedbackPageResponse.status === 200, `feedback page returned ${feedbackPageResponse.status}`);
    const feedbackPage = await feedbackPageResponse.text();
    assert(feedbackPage.includes("<form"), "feedback page missing form");
    assert(feedbackPage.includes("Integrations"), "feedback page missing Integrations guidance");
    const feedbackBlocked = await postJson(`${baseUrl}/api/feedback`, {
      title: "Smoke feedback",
      body: "Feedback before GitHub is connected.",
    });
    assert(feedbackBlocked.status === 400, `unconnected feedback returned ${feedbackBlocked.status}`);
    assert(/GitHub/i.test(String(feedbackBlocked.body.error)), "unconnected feedback error missing GitHub guidance");
    const githubConnect = await postJson(`${baseUrl}/api/connections`, {
      connectionId: "github",
      url: `${github.baseUrl}/mcp`,
    });
    assert(githubConnect.status === 200, `github stand-in connect returned ${githubConnect.status}: ${githubConnect.text}`);
    assert(githubConnect.body.status === "connected", "github stand-in connect did not return connected");
    const feedbackFiled = await postJson(`${baseUrl}/api/feedback`, {
      title: "Smoke feedback",
      body: "Feedback filed through the connected GitHub tool.",
    });
    assert(feedbackFiled.status === 200, `connected feedback returned ${feedbackFiled.status}: ${feedbackFiled.text}`);
    assert(feedbackFiled.body.status === "created", "connected feedback did not return created");
    assert(github.calls.length === 1, `github issue tool called ${github.calls.length} times`);
    assert(github.calls[0]!.arguments.title === "Smoke feedback", "github issue title mismatch");
    assert(github.calls[0]!.arguments.body === "Feedback filed through the connected GitHub tool.", "github issue body mismatch");
    const githubDisconnect = await postJson(`${baseUrl}/api/disconnect`, { connection: "github", clearTokens: true });
    assert(githubDisconnect.status === 200, `github stand-in disconnect returned ${githubDisconnect.status}`);

    // 2. OAuth-gated MCP server using the local OAuth fixture through the web API.
    const authUrl = `${authServer.baseUrl}/mcp`;
    const authStart = await postJson(`${baseUrl}/api/connections`, {
      connectionId: "oauth-smoke",
      url: authUrl,
      scopes: ["mcp:tools"],
      clientId: "mcp-multipass-test-client",
    });
    assert(authStart.status === 200, `auth connect returned ${authStart.status}: ${authStart.text}`);
    assert(authStart.body.status === "authorization_required", "auth connect did not require authorization");
    const authorizationUrl = new URL(authStart.body.authorizationUrl);
    assert(authorizationUrl.searchParams.get("code_challenge_method") === "S256", "authorization URL missing PKCE S256");
    assert(authorizationUrl.searchParams.get("resource") === authUrl, "authorization URL missing resource");
    assert(authorizationUrl.searchParams.get("scope") === "mcp:tools", "authorization URL missing scope");

    await completeAuthorization(authStart.body.authorizationUrl);
    const attempt = await waitForAttempt(baseUrl, authStart.body.attemptId);
    assert(attempt.connectionId === "oauth-smoke", "authorization attempt connection id mismatch");

    const connectionsResponse = await fetch(`${baseUrl}/api/connections`);
    assert(connectionsResponse.status === 200, `connections returned ${connectionsResponse.status}`);
    const connectionsText = await connectionsResponse.text();
    const connections = JSON.parse(connectionsText) as any;
    const ids = (connections.connections as any[]).map((connection) => connection.id).sort();
    const expectedIds = ["oauth-smoke", customUrl].sort();
    assert(ids.join(",") === expectedIds.join(","), `unexpected connections: ${ids.join(",")}`);
    const oauthConnection = (connections.connections as any[]).find((connection) => connection.id === "oauth-smoke");
    assert(oauthConnection.tokenStatus.stored === true, "oauth connection missing stored token status");
    assert(oauthConnection.tokenStatus.refreshable === true, "oauth connection missing refreshable token status");

    const tokens = await vault.getTokens("oauth-smoke");
    assert(typeof tokens?.access_token === "string" && tokens.access_token.length > 0, "vault missing access token");
    assert(typeof tokens?.refresh_token === "string" && tokens.refresh_token.length > 0, "vault missing refresh token");
    const rawVault = await readFile(join(vaultDir, "vault.json"), "utf8");
    assert(!rawVault.includes(tokens.access_token), "vault file leaked access token");
    assert(!rawVault.includes(tokens.refresh_token), "vault file leaked refresh token");
    assert(!connectionsText.includes(tokens.access_token), "connections API leaked access token");
    assert(!connectionsText.includes(tokens.refresh_token), "connections API leaked refresh token");

    const oauthTools = await postJson(`${baseUrl}/api/tools/list`, { connection: "oauth-smoke" });
    assert(oauthTools.status === 200, `oauth tools/list returned ${oauthTools.status}`);
    assert((oauthTools.body.tools as any[]).some((tool) => tool.name === "echo"), "oauth tools/list missing echo");

    const oauthCall = await postJson(`${baseUrl}/api/tools/call`, {
      connection: "oauth-smoke",
      tool: "echo",
      arguments: { message: "authorized smoke" },
    });
    assert(oauthCall.status === 200, `oauth tools/call returned ${oauthCall.status}`);
    assert(oauthCall.body.result.content[0].text === "authorized smoke", "oauth echo result mismatch");
    assert(authServer.seenTokens.includes(tokens.access_token), "authorized MCP server did not see stored token");

    const refreshed = await postJson(`${baseUrl}/api/connections/refresh`, { connection: "oauth-smoke" });
    assert(refreshed.status === 200, `refresh returned ${refreshed.status}: ${refreshed.text}`);
    assert(refreshed.body.tokenStatus.refreshable === true, "refresh response missing refreshable status");
    const nextTokens = await vault.getTokens("oauth-smoke");
    assert(typeof nextTokens?.access_token === "string" && nextTokens.access_token !== tokens.access_token, "refresh did not rotate access token");
    assert(typeof nextTokens?.refresh_token === "string" && nextTokens.refresh_token !== tokens.refresh_token, "refresh did not rotate refresh token");
    assert(!refreshed.text.includes(nextTokens.access_token), "refresh API leaked access token");
    assert(!refreshed.text.includes(nextTokens.refresh_token), "refresh API leaked refresh token");

    const afterRefresh = await postJson(`${baseUrl}/api/tools/call`, {
      connection: "oauth-smoke",
      tool: "echo",
      arguments: { message: "after refresh" },
    });
    assert(afterRefresh.status === 200, `post-refresh tools/call returned ${afterRefresh.status}`);
    assert(authServer.seenTokens.includes(nextTokens.access_token), "MCP server did not see refreshed token");

    const disconnect = await postJson(`${baseUrl}/api/disconnect`, {
      connection: customUrl,
      clearTokens: true,
    });
    assert(disconnect.status === 200, `disconnect returned ${disconnect.status}`);

    console.log("PASS: MCP Multipass web sample smoke check");
  } catch (error) {
    const stderrParts = [web?.stderr().trim(), custom.stderr().trim(), fixture.stderr().trim()].filter(
      (value): value is string => Boolean(value),
    );
    if (stderrParts.length > 0) console.error("Server stderr:", stderrParts.join("\n"));
    throw error;
  } finally {
    if (web) await web.stop();
    await authServer.stop();
    await github.stop();
    await fixture.stop();
    await custom.stop();
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("FAIL: MCP Multipass web sample smoke check");
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
