import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface StoredTokenSet {
  access_token: string;
  token_type?: string;
  expires_in?: number;
  expires_at?: number;
  refresh_token?: string;
  scope?: string;
  [key: string]: unknown;
}

export class TokenVaultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenVaultError";
  }
}

export interface TokenVaultOptions {
  key?: string | Buffer;
  keyFilePath?: string;
  vaultFilePath?: string;
  env?: Record<string, string | undefined>;
}

interface EncryptedEntry {
  iv: string;
  tag: string;
  data: string;
}

interface VaultFile {
  version: 1;
  entries: Record<string, EncryptedEntry>;
}

function resolveKeyMaterial(value: string | Buffer): Buffer {
  if (Buffer.isBuffer(value)) {
    if (value.length === 32) return value;
    return createHash("sha256").update(value).digest();
  }
  const trimmed = value.trim();
  const decoded = Buffer.from(trimmed, "base64");
  if (decoded.length === 32) return decoded;
  return createHash("sha256").update(trimmed).digest();
}

export class TokenVault {
  _key: Buffer | null;
  _keyFilePath: string;
  _vaultFilePath: string;
  _env: Record<string, string | undefined>;
  _loadPromise: Promise<Buffer> | null;

  constructor(options: TokenVaultOptions = {}) {
    const baseDir = join(homedir(), ".mcp-multipass");
    this._env = options.env ?? process.env;
    this._keyFilePath = options.keyFilePath ?? join(baseDir, "vault.key");
    this._vaultFilePath = options.vaultFilePath ?? join(baseDir, "vault.json");
    this._key = options.key !== undefined ? resolveKeyMaterial(options.key) : null;
    this._loadPromise = null;
  }

  async _getKey(): Promise<Buffer> {
    if (this._key !== null) return this._key;
    if (this._loadPromise !== null) return await this._loadPromise;
    this._loadPromise = (async () => {
      const envKey = this._env.MCP_MULTIPASS_VAULT_KEY;
      if (typeof envKey === "string" && envKey.trim().length > 0) {
        const key = resolveKeyMaterial(envKey);
        this._key = key;
        return key;
      }
      try {
        const existing = await readFile(this._keyFilePath, "utf8");
        const key = resolveKeyMaterial(existing);
        this._key = key;
        return key;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code !== "ENOENT") {
          throw new TokenVaultError(`Unable to read vault key file: ${String(error)}`);
        }
      }
      const generated = randomBytes(32);
      await mkdir(dirname(this._keyFilePath), { recursive: true, mode: 0o700 });
      try {
        await writeFile(this._keyFilePath, `${generated.toString("base64")}\n`, { flag: "wx", mode: 0o600 });
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === "EEXIST") {
          const existing = await readFile(this._keyFilePath, "utf8");
          const key = resolveKeyMaterial(existing);
          this._key = key;
          return key;
        }
        throw new TokenVaultError(`Unable to create vault key file: ${String(error)}`);
      }
      try {
        await chmod(this._keyFilePath, 0o600);
      } catch {
        // Best effort on platforms without POSIX permissions.
      }
      this._key = generated;
      return generated;
    })();
    try {
      return await this._loadPromise;
    } finally {
      this._loadPromise = null;
    }
  }

  async _loadVault(): Promise<VaultFile> {
    try {
      const raw = await readFile(this._vaultFilePath, "utf8");
      const parsed = JSON.parse(raw) as unknown;
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new TokenVaultError("Vault file is malformed");
      }
      const record = parsed as Record<string, unknown>;
      if (typeof record.entries !== "object" || record.entries === null || Array.isArray(record.entries)) {
        throw new TokenVaultError("Vault file is missing entries");
      }
      return { version: 1, entries: record.entries as Record<string, EncryptedEntry> };
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") {
        return { version: 1, entries: {} };
      }
      if (error instanceof TokenVaultError) throw error;
      throw new TokenVaultError(`Unable to read vault file: ${String(error)}`);
    }
  }

  async _saveVault(vault: VaultFile): Promise<void> {
    const key = await this._getKey();
    void key;
    await mkdir(dirname(this._vaultFilePath), { recursive: true, mode: 0o700 });
    const tempPath = `${this._vaultFilePath}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tempPath, `${JSON.stringify(vault, null, 2)}\n`, { mode: 0o600 });
    await rename(tempPath, this._vaultFilePath);
    try {
      await chmod(this._vaultFilePath, 0o600);
    } catch {
      // Best effort on platforms without POSIX permissions.
    }
  }

  _encrypt(connectionId: string, key: Buffer, tokens: StoredTokenSet): EncryptedEntry {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(connectionId, "utf8"));
    const plaintext = Buffer.from(JSON.stringify(tokens), "utf8");
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      data: ciphertext.toString("base64"),
    };
  }

  _decrypt(connectionId: string, key: Buffer, entry: EncryptedEntry): StoredTokenSet {
    try {
      const iv = Buffer.from(entry.iv, "base64");
      const tag = Buffer.from(entry.tag, "base64");
      const data = Buffer.from(entry.data, "base64");
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(Buffer.from(connectionId, "utf8"));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
      return JSON.parse(plaintext) as StoredTokenSet;
    } catch {
      throw new TokenVaultError(`Failed to decrypt token entry for connection ${connectionId}`);
    }
  }

  async setTokens(connectionId: string, tokens: StoredTokenSet): Promise<void> {
    const key = await this._getKey();
    const vault = await this._loadVault();
    vault.entries[connectionId] = this._encrypt(connectionId, key, tokens);
    await this._saveVault(vault);
  }

  async getTokens(connectionId: string): Promise<StoredTokenSet | null> {
    const key = await this._getKey();
    const vault = await this._loadVault();
    const entry = vault.entries[connectionId];
    if (!entry) return null;
    return this._decrypt(connectionId, key, entry);
  }

  async deleteTokens(connectionId: string): Promise<void> {
    const vault = await this._loadVault();
    if (!Object.prototype.hasOwnProperty.call(vault.entries, connectionId)) return;
    delete vault.entries[connectionId];
    await this._saveVault(vault);
  }

  async listConnectionIds(): Promise<string[]> {
    const vault = await this._loadVault();
    return Object.keys(vault.entries);
  }

  async refresh(
    connectionId: string,
    refresher: (current: StoredTokenSet) => Promise<StoredTokenSet>,
  ): Promise<StoredTokenSet> {
    const key = await this._getKey();
    const vault = await this._loadVault();
    const entry = vault.entries[connectionId];
    if (!entry) {
      throw new TokenVaultError(`No tokens stored for connection ${connectionId}`);
    }
    const current = this._decrypt(connectionId, key, entry);
    const next = await refresher(current);
    const merged: StoredTokenSet = { ...current, ...next };
    if (next.refresh_token === undefined && current.refresh_token !== undefined) {
      merged.refresh_token = current.refresh_token;
    }
    vault.entries[connectionId] = this._encrypt(connectionId, key, merged);
    await this._saveVault(vault);
    return merged;
  }
}
