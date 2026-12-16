import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TokenVault } from "../src/index.ts";

async function makeTempVaultDir(): Promise<string> {
  return await mkdtemp(join(tmpdir(), "mcp-multipass-vault-"));
}

test("vault encrypts, persists, and decrypts tokens round-trip", async () => {
  const dir = await makeTempVaultDir();
  const vault = new TokenVault({
    keyFilePath: join(dir, "vault.key"),
    vaultFilePath: join(dir, "vault.json"),
  });
  const tokens = {
    access_token: "plain-access-token-value",
    token_type: "Bearer",
    refresh_token: "plain-refresh-token-value",
    expires_in: 3600,
  };
  await vault.setTokens("connection-a", tokens);
  assert.deepEqual(await vault.getTokens("connection-a"), tokens);

  const raw = await readFile(join(dir, "vault.json"), "utf8");
  assert.equal(raw.includes("plain-access-token-value"), false);
  assert.equal(raw.includes("plain-refresh-token-value"), false);
  const parsed = JSON.parse(raw);
  assert.equal(parsed.version, 1);
  assert.equal(typeof parsed.entries["connection-a"].iv, "string");
  assert.equal(typeof parsed.entries["connection-a"].tag, "string");
  assert.equal(typeof parsed.entries["connection-a"].data, "string");
});

test("vault isolates tokens per connection id and delete is scoped", async () => {
  const dir = await makeTempVaultDir();
  const vault = new TokenVault({
    keyFilePath: join(dir, "vault.key"),
    vaultFilePath: join(dir, "vault.json"),
  });
  await vault.setTokens("connection-a", { access_token: "token-a", token_type: "Bearer" });
  await vault.setTokens("connection-b", { access_token: "token-b", token_type: "Bearer" });

  assert.equal((await vault.getTokens("connection-a"))?.access_token, "token-a");
  assert.equal((await vault.getTokens("connection-b"))?.access_token, "token-b");
  await vault.deleteTokens("connection-a");
  assert.equal(await vault.getTokens("connection-a"), null);
  assert.equal((await vault.getTokens("connection-b"))?.access_token, "token-b");
});

test("vault auto-generates a key file with 0600 permissions outside the repo", async () => {
  const dir = await makeTempVaultDir();
  const keyFilePath = join(dir, "vault.key");
  const vault = new TokenVault({ keyFilePath, vaultFilePath: join(dir, "vault.json") });
  await vault.setTokens("c1", { access_token: "token", token_type: "Bearer" });
  const key = await readFile(keyFilePath, "utf8");
  assert.equal(Buffer.from(key.trim(), "base64").length, 32);
  if (process.platform !== "win32") {
    const info = await stat(keyFilePath);
    assert.equal(info.mode & 0o777, 0o600);
  }
});

test("vault accepts MCP_MULTIPASS_VAULT_KEY from env", async () => {
  const dir = await makeTempVaultDir();
  const envKey = Buffer.alloc(32, 7).toString("base64");
  const options = {
    keyFilePath: join(dir, "unused.key"),
    vaultFilePath: join(dir, "vault.json"),
    env: { MCP_MULTIPASS_VAULT_KEY: envKey },
  };
  const writer = new TokenVault(options);
  await writer.setTokens("c1", { access_token: "env-token", token_type: "Bearer" });
  const reader = new TokenVault(options);
  assert.equal((await reader.getTokens("c1"))?.access_token, "env-token");
});

test("vault refresh persists rotated tokens and preserves refresh token when omitted", async () => {
  const dir = await makeTempVaultDir();
  const vault = new TokenVault({
    keyFilePath: join(dir, "vault.key"),
    vaultFilePath: join(dir, "vault.json"),
  });
  await vault.setTokens("c1", {
    access_token: "old-access",
    refresh_token: "old-refresh",
    token_type: "Bearer",
  });

  let seenRefresh = "";
  const rotated = await vault.refresh("c1", async (current) => {
    seenRefresh = current.refresh_token ?? "";
    return { access_token: "new-access", refresh_token: "new-refresh", token_type: "Bearer" };
  });
  assert.equal(seenRefresh, "old-refresh");
  assert.equal(rotated.access_token, "new-access");
  assert.equal(rotated.refresh_token, "new-refresh");

  const reloaded = new TokenVault({
    keyFilePath: join(dir, "vault.key"),
    vaultFilePath: join(dir, "vault.json"),
  });
  const stored = await reloaded.getTokens("c1");
  assert.equal(stored?.access_token, "new-access");
  assert.equal(stored?.refresh_token, "new-refresh");

  const kept = await reloaded.refresh("c1", async () => ({ access_token: "newer-access", token_type: "Bearer" }));
  assert.equal(kept.refresh_token, "new-refresh");
  assert.equal((await reloaded.getTokens("c1"))?.refresh_token, "new-refresh");
});
