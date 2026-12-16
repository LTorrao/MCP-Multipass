import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const serverPath = fileURLToPath(new URL("../src/server.ts", import.meta.url));
const port = Number(process.env.SMOKE_PORT ?? "8792");
const baseUrl = `http://127.0.0.1:${port}`;
const redirectUri = "http://127.0.0.1:54321/callback";
const clientId = "mcp-multipass-test-client";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function base64url(buffer: Buffer): string {
  return buffer.toString("base64url");
}

function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

async function waitForHealth(timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) {
        const body = await response.json();
        if (body && body.status === "ok") {
          return;
        }
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not become healthy: ${String(lastError)}`);
}

async function authorize(challenge: string, state: string): Promise<string> {
  const url = new URL(`${baseUrl}/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("scope", "mcp:tools");

  const response = await fetch(url, { redirect: "manual" });
  assert(response.status === 302, `authorize: expected 302, got ${response.status}`);
  const location = response.headers.get("location");
  assert(location, "authorize: missing location header");
  const redirect = new URL(location);
  assert(redirect.origin + redirect.pathname === redirectUri, "authorize: wrong redirect target");
  assert(redirect.searchParams.get("state") === state, "authorize: state mismatch");
  const code = redirect.searchParams.get("code");
  assert(code, "authorize: missing code");
  return code;
}

async function token(params: Record<string, string>): Promise<Response> {
  return await fetch(`${baseUrl}/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
}

async function main(): Promise<void> {
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });

  try {
    await waitForHealth();

    const metadataResponse = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`);
    assert(metadataResponse.ok, `metadata: expected 200, got ${metadataResponse.status}`);
    const metadata = await metadataResponse.json();
    assert(metadata.issuer === baseUrl, "metadata: wrong issuer");
    assert(typeof metadata.authorization_endpoint === "string", "metadata: missing authorization_endpoint");
    assert(typeof metadata.token_endpoint === "string", "metadata: missing token_endpoint");

    const pkce = createPkcePair();
    const code = await authorize(pkce.challenge, "state-123");

    const tokenResponse = await token({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: pkce.verifier,
    });
    assert(tokenResponse.status === 200, `token: expected 200, got ${tokenResponse.status}`);
    assert(
      tokenResponse.headers.get("content-type")?.includes("application/json"),
      "token: expected JSON content type",
    );
    const tokens = await tokenResponse.json();
    assert(typeof tokens.access_token === "string" && tokens.access_token.length > 0, "token: missing access_token");
    assert(typeof tokens.refresh_token === "string" && tokens.refresh_token.length > 0, "token: missing refresh_token");
    assert(tokens.token_type === "Bearer", "token: wrong token_type");
    assert(typeof tokens.expires_in === "number" && tokens.expires_in > 0, "token: invalid expires_in");

    const replay = await token({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: pkce.verifier,
    });
    assert(replay.status === 400, `replay: expected 400, got ${replay.status}`);
    const replayBody = await replay.json();
    assert(replayBody.error === "invalid_grant", "replay: expected invalid_grant");

    const wrongPkce = createPkcePair();
    const wrongCode = await authorize(wrongPkce.challenge, "state-456");
    const wrongVerifier = await token({
      grant_type: "authorization_code",
      code: wrongCode,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: "not-the-right-verifier",
    });
    assert(wrongVerifier.status === 400, `wrong verifier: expected 400, got ${wrongVerifier.status}`);
    const wrongBody = await wrongVerifier.json();
    assert(wrongBody.error === "invalid_grant", "wrong verifier: expected invalid_grant");

    const refreshResponse = await token({
      grant_type: "refresh_token",
      refresh_token: tokens.refresh_token,
      client_id: clientId,
    });
    assert(refreshResponse.status === 200, `refresh: expected 200, got ${refreshResponse.status}`);
    const refreshed = await refreshResponse.json();
    assert(typeof refreshed.access_token === "string" && refreshed.access_token.length > 0, "refresh: missing access_token");
    assert(typeof refreshed.refresh_token === "string" && refreshed.refresh_token.length > 0, "refresh: missing refresh_token");
    assert(refreshed.access_token !== tokens.access_token, "refresh: access_token was not rotated");
    assert(refreshed.refresh_token !== tokens.refresh_token, "refresh: refresh_token was not rotated");

    console.log("PASS: OAuth test server smoke check");
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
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
    }
    if (stderr.trim().length > 0) {
      console.error("Server stderr:", stderr.trim());
    }
  }
}

main().catch((error) => {
  console.error("FAIL: OAuth test server smoke check");
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
