import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Multipass } from "../src/index.ts";
import { discoverAuthorizationServerMetadata } from "../../discovery/src/index.ts";
import {
  buildAuthorizationUrl,
  exchangeAuthorizationCode,
  generatePkce,
  generateState,
  refreshAccessToken,
  startLoopbackCallbackServer,
  validateAuthorizationResponse,
} from "../../oauth/src/index.ts";
import { TokenVault } from "../../token-vault/src/index.ts";

const oauthServerPath = fileURLToPath(new URL("../../../tests/fixtures/oauth-test-server/src/server.ts", import.meta.url));
const mcpServerPath = fileURLToPath(new URL("../../../examples/custom-mcp-server/src/server.ts", import.meta.url));

const OAUTH_PORT = Number(process.env.INTEGRATION_OAUTH_PORT ?? "18787");
const MCP_PORT = Number(process.env.INTEGRATION_MCP_PORT ?? "18786");
const oauthBaseUrl = `http://127.0.0.1:${OAUTH_PORT}`;
const mcpBaseUrl = `http://127.0.0.1:${MCP_PORT}`;
const resourceUrl = `${mcpBaseUrl}/mcp`;
const clientId = "mcp-multipass-test-client";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function waitForHealth(baseUrl: string, timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server at ${baseUrl} did not become healthy: ${String(lastError)}`);
}

interface ChildServer {
  stop: () => Promise<void>;
  stderr: () => string;
}

function startServer(scriptPath: string, env: Record<string, string>): ChildServer {
  const child = spawn(process.execPath, [scriptPath], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderrText = "";
  child.stderr.on("data", (chunk) => {
    stderrText += String(chunk);
  });
  return {
    stderr: () => stderrText,
    stop: async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 2000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill("SIGTERM");
      });
    },
  };
}

async function main(): Promise<void> {
  const oauthServer = startServer(oauthServerPath, { PORT: String(OAUTH_PORT), OAUTH_TEST_PORT: String(OAUTH_PORT) });
  const mcpServer = startServer(mcpServerPath, { PORT: String(MCP_PORT), MCP_PORT: String(MCP_PORT) });
  const scratchDir = await mkdtemp(join(tmpdir(), "mcp-multipass-integration-"));
  let loopback: Awaited<ReturnType<typeof startLoopbackCallbackServer>> | null = null;

  try {
    await waitForHealth(oauthBaseUrl);
    await waitForHealth(mcpBaseUrl);

    // 1. Discover authorization server metadata (RFC 8414 root issuer).
    const asMetadata = await discoverAuthorizationServerMetadata(oauthBaseUrl);
    assert(asMetadata.issuer === oauthBaseUrl, `Unexpected issuer: ${asMetadata.issuer}`);
    assert(asMetadata.authorization_endpoint === `${oauthBaseUrl}/authorize`, "Unexpected authorization_endpoint");
    assert(asMetadata.token_endpoint === `${oauthBaseUrl}/token`, "Unexpected token_endpoint");

    // 2. PKCE authorization code flow with state and resource parameters.
    loopback = await startLoopbackCallbackServer({ host: "127.0.0.1", port: 0, path: "/callback" });
    const redirectUri = loopback.redirectUri;
    const pkce = generatePkce();
    const state = generateState();
    const authorizationUrl = buildAuthorizationUrl({
      authorizationEndpoint: asMetadata.authorization_endpoint,
      clientId,
      redirectUri,
      scope: "mcp:tools",
      state,
      codeChallenge: pkce.challenge,
      resource: resourceUrl,
    });
    const parsedAuthorizationUrl = new URL(authorizationUrl);
    assert(parsedAuthorizationUrl.searchParams.get("code_challenge_method") === "S256", "Missing PKCE S256");
    assert(parsedAuthorizationUrl.searchParams.get("resource") === resourceUrl, "Missing resource on authorize");

    const callbackPromise = loopback.waitForCallback(10000);
    const authorizeResponse = await fetch(authorizationUrl, { redirect: "manual" });
    assert(authorizeResponse.status === 302, `Authorize expected 302, got ${authorizeResponse.status}`);
    const redirectLocation = authorizeResponse.headers.get("location");
    assert(redirectLocation, "Authorize response missing location");
    const callbackResponse = await fetch(redirectLocation);
    assert(callbackResponse.status === 200, `Callback expected 200, got ${callbackResponse.status}`);
    const callbackParams = await callbackPromise;
    const validated = validateAuthorizationResponse(callbackParams, {
      expectedState: state,
      expectedIssuer: asMetadata.issuer,
      requireIssuer: false,
    });

    // 3. Server-side code exchange with the PKCE verifier and resource parameter.
    const tokens = await exchangeAuthorizationCode({
      tokenEndpoint: asMetadata.token_endpoint,
      clientId,
      code: validated.code,
      redirectUri,
      codeVerifier: pkce.verifier,
      resource: resourceUrl,
    });
    await loopback.close();
    loopback = null;
    assert(typeof tokens.access_token === "string" && tokens.access_token.length > 0, "Missing access_token");
    assert(typeof tokens.refresh_token === "string" && tokens.refresh_token.length > 0, "Missing refresh_token");

    // 4. Encrypted vault storage, isolation, and refresh token rotation persistence.
    const vaultOptions = {
      keyFilePath: join(scratchDir, "vault.key"),
      vaultFilePath: join(scratchDir, "vault.json"),
    };
    const vault = new TokenVault(vaultOptions);
    await vault.setTokens("fixture-connection", tokens);
    await vault.setTokens("other-connection", { access_token: "other-token", token_type: "Bearer" });
    const stored = await vault.getTokens("fixture-connection");
    assert(stored?.access_token === tokens.access_token, "Vault did not return stored access token");
    const other = await vault.getTokens("other-connection");
    assert(other?.access_token === "other-token", "Vault isolation failed");
    const rawVault = await readFile(vaultOptions.vaultFilePath, "utf8");
    assert(!rawVault.includes(tokens.access_token), "Vault file leaked access token");
    assert(!rawVault.includes(tokens.refresh_token ?? ""), "Vault file leaked refresh token");

    const refreshed = await vault.refresh("fixture-connection", async (current) => {
      assert(typeof current.refresh_token === "string", "Missing stored refresh token");
      return await refreshAccessToken({
        tokenEndpoint: asMetadata.token_endpoint,
        clientId,
        refreshToken: current.refresh_token,
        resource: resourceUrl,
      });
    });
    assert(refreshed.access_token !== tokens.access_token, "Refresh did not rotate access token");
    assert(refreshed.refresh_token !== tokens.refresh_token, "Refresh did not rotate refresh token");
    const reloadedVault = new TokenVault(vaultOptions);
    const persisted = await reloadedVault.getTokens("fixture-connection");
    assert(persisted?.access_token === refreshed.access_token, "Rotated access token was not persisted");
    assert(persisted?.refresh_token === refreshed.refresh_token, "Rotated refresh token was not persisted");

    // 5. SDK connect to the no-auth custom MCP server, tools/list, and tools/call.
    const multipass = new Multipass({
      appName: "Integration Check",
      vault: new TokenVault({
        keyFilePath: join(scratchDir, "sdk-vault.key"),
        vaultFilePath: join(scratchDir, "sdk-vault.json"),
      }),
      env: {},
    });
    const connectionId = await multipass.connect({ url: resourceUrl });
    assert(connectionId === resourceUrl, `Unexpected connection id: ${connectionId}`);
    const tools = await multipass.tools.list(connectionId);
    const toolNames = tools.map((tool) => tool.name).sort();
    for (const expected of ["echo", "list_files", "time"]) {
      assert(toolNames.includes(expected), `tools/list missing ${expected}`);
    }
    const echo = await multipass.tools.call(connectionId, "echo", { message: "integration hello" });
    assert(echo.isError !== true, "tools/call echo returned isError");
    assert(echo.content?.[0]?.text === "integration hello", "tools/call echo returned wrong text");
    const files = await multipass.tools.call(connectionId, "list_files", { path: "." });
    assert(files.content?.[0]?.text?.includes("hello.txt") === true, "tools/call list_files missing hello.txt");

    console.log("PASS: MCP Multipass SDK integration check");
  } catch (error) {
    const oauthStderr = oauthServer.stderr().trim();
    const mcpStderr = mcpServer.stderr().trim();
    if (oauthStderr.length > 0) console.error("OAuth server stderr:", oauthStderr);
    if (mcpStderr.length > 0) console.error("MCP server stderr:", mcpStderr);
    throw error;
  } finally {
    if (loopback) await loopback.close().catch(() => undefined);
    await oauthServer.stop();
    await mcpServer.stop();
    await rm(scratchDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error("FAIL: MCP Multipass SDK integration check");
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
