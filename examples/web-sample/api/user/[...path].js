// ../../packages/token-vault/src/index.ts
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
var TokenVaultError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "TokenVaultError";
  }
};
function resolveKeyMaterial(value) {
  if (Buffer.isBuffer(value)) {
    if (value.length === 32) return value;
    return createHash("sha256").update(value).digest();
  }
  const trimmed2 = value.trim();
  const decoded = Buffer.from(trimmed2, "base64");
  if (decoded.length === 32) return decoded;
  return createHash("sha256").update(trimmed2).digest();
}
var TokenVault = class {
  _key;
  _keyFilePath;
  _vaultFilePath;
  _env;
  _loadPromise;
  constructor(options = {}) {
    const baseDir = join(homedir(), ".mcp-multipass");
    this._env = options.env ?? process.env;
    this._keyFilePath = options.keyFilePath ?? join(baseDir, "vault.key");
    this._vaultFilePath = options.vaultFilePath ?? join(baseDir, "vault.json");
    this._key = options.key !== void 0 ? resolveKeyMaterial(options.key) : null;
    this._loadPromise = null;
  }
  async _getKey() {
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
        const code = error.code;
        if (code !== "ENOENT") {
          throw new TokenVaultError(`Unable to read vault key file: ${String(error)}`);
        }
      }
      const generated = randomBytes(32);
      await mkdir(dirname(this._keyFilePath), { recursive: true, mode: 448 });
      try {
        await writeFile(this._keyFilePath, `${generated.toString("base64")}
`, { flag: "wx", mode: 384 });
      } catch (error) {
        const code = error.code;
        if (code === "EEXIST") {
          const existing = await readFile(this._keyFilePath, "utf8");
          const key = resolveKeyMaterial(existing);
          this._key = key;
          return key;
        }
        throw new TokenVaultError(`Unable to create vault key file: ${String(error)}`);
      }
      try {
        await chmod(this._keyFilePath, 384);
      } catch {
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
  async _loadVault() {
    try {
      const raw = await readFile(this._vaultFilePath, "utf8");
      const parsed = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new TokenVaultError("Vault file is malformed");
      }
      const record = parsed;
      if (typeof record.entries !== "object" || record.entries === null || Array.isArray(record.entries)) {
        throw new TokenVaultError("Vault file is missing entries");
      }
      return { version: 1, entries: record.entries };
    } catch (error) {
      if (error.code === "ENOENT") {
        return { version: 1, entries: {} };
      }
      if (error instanceof TokenVaultError) throw error;
      throw new TokenVaultError(`Unable to read vault file: ${String(error)}`);
    }
  }
  async _saveVault(vault) {
    const key = await this._getKey();
    void key;
    await mkdir(dirname(this._vaultFilePath), { recursive: true, mode: 448 });
    const tempPath = `${this._vaultFilePath}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(tempPath, `${JSON.stringify(vault, null, 2)}
`, { mode: 384 });
    await rename(tempPath, this._vaultFilePath);
    try {
      await chmod(this._vaultFilePath, 384);
    } catch {
    }
  }
  _encrypt(connectionId, key, tokens) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(connectionId, "utf8"));
    const plaintext = Buffer.from(JSON.stringify(tokens), "utf8");
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      iv: iv.toString("base64"),
      tag: tag.toString("base64"),
      data: ciphertext.toString("base64")
    };
  }
  _decrypt(connectionId, key, entry) {
    try {
      const iv = Buffer.from(entry.iv, "base64");
      const tag = Buffer.from(entry.tag, "base64");
      const data = Buffer.from(entry.data, "base64");
      const decipher = createDecipheriv("aes-256-gcm", key, iv);
      decipher.setAAD(Buffer.from(connectionId, "utf8"));
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
      return JSON.parse(plaintext);
    } catch {
      throw new TokenVaultError(`Failed to decrypt token entry for connection ${connectionId}`);
    }
  }
  async setTokens(connectionId, tokens) {
    const key = await this._getKey();
    const vault = await this._loadVault();
    vault.entries[connectionId] = this._encrypt(connectionId, key, tokens);
    await this._saveVault(vault);
  }
  async getTokens(connectionId) {
    const key = await this._getKey();
    const vault = await this._loadVault();
    const entry = vault.entries[connectionId];
    if (!entry) return null;
    return this._decrypt(connectionId, key, entry);
  }
  async deleteTokens(connectionId) {
    const vault = await this._loadVault();
    if (!Object.prototype.hasOwnProperty.call(vault.entries, connectionId)) return;
    delete vault.entries[connectionId];
    await this._saveVault(vault);
  }
  async listConnectionIds() {
    const vault = await this._loadVault();
    return Object.keys(vault.entries);
  }
  async refresh(connectionId, refresher) {
    const key = await this._getKey();
    const vault = await this._loadVault();
    const entry = vault.entries[connectionId];
    if (!entry) {
      throw new TokenVaultError(`No tokens stored for connection ${connectionId}`);
    }
    const current = this._decrypt(connectionId, key, entry);
    const next = await refresher(current);
    const merged = { ...current, ...next };
    if (next.refresh_token === void 0 && current.refresh_token !== void 0) {
      merged.refresh_token = current.refresh_token;
    }
    vault.entries[connectionId] = this._encrypt(connectionId, key, merged);
    await this._saveVault(vault);
    return merged;
  }
};

// ../../packages/discovery/src/index.ts
var DiscoveryError = class extends Error {
  code;
  constructor(message, code = "discovery_error") {
    super(message);
    this.name = "DiscoveryError";
    this.code = code;
  }
};
function parseWwwAuthenticate(header) {
  const trimmed2 = header.trim();
  const spaceIndex = trimmed2.indexOf(" ");
  const scheme = spaceIndex === -1 ? trimmed2 : trimmed2.slice(0, spaceIndex);
  const rest = spaceIndex === -1 ? "" : trimmed2.slice(spaceIndex + 1);
  const params = {};
  const pattern = /([A-Za-z0-9_.-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]+))/g;
  let match;
  while ((match = pattern.exec(rest)) !== null) {
    const key = (match[1] ?? "").toLowerCase();
    const quoted = match[2];
    const raw = quoted !== void 0 ? quoted.replace(/\\(.)/g, "$1") : match[3] ?? "";
    if (key.length > 0) {
      params[key] = raw;
    }
  }
  return {
    scheme,
    params,
    resourceMetadataUrl: params.resource_metadata,
    scope: params.scope
  };
}
function normalizeHostname(hostname) {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}
function isLoopbackHostname(hostname) {
  const host = normalizeHostname(hostname).toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}
function isPrivateIpv4(hostname) {
  const parts = hostname.split(".");
  if (parts.length !== 4) return false;
  const octets = parts.map((part) => Number(part));
  if (octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return false;
  const [a, b] = octets;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}
function assertAllowedEndpoint(input, options = {}) {
  const allowLoopback = options.allowLoopback ?? true;
  let url;
  try {
    url = input instanceof URL ? new URL(input.toString()) : new URL(input);
  } catch {
    throw new DiscoveryError(`Invalid endpoint URL: ${String(input)}`, "invalid_url");
  }
  if (url.username !== "" || url.password !== "") {
    throw new DiscoveryError("Endpoint URL must not contain embedded credentials", "invalid_url");
  }
  if (url.hash !== "") {
    throw new DiscoveryError("Endpoint URL must not contain a fragment", "invalid_url");
  }
  const host = normalizeHostname(url.hostname).toLowerCase();
  const loopback = isLoopbackHostname(url.hostname);
  if (loopback && !allowLoopback) {
    throw new DiscoveryError(`Loopback endpoint is disallowed: ${url.origin}`, "loopback_disallowed");
  }
  if (url.protocol === "http:") {
    if (!loopback) {
      throw new DiscoveryError("Only https endpoints are allowed (except loopback http)", "insecure_endpoint");
    }
    return url;
  }
  if (url.protocol !== "https:") {
    throw new DiscoveryError(`Unsupported endpoint protocol: ${url.protocol}`, "invalid_url");
  }
  if (isPrivateIpv4(host) && !loopback) {
    throw new DiscoveryError(`Endpoint resolves to a private or disallowed address: ${host}`, "private_address");
  }
  if (host === "::" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd")) {
    throw new DiscoveryError(`Endpoint resolves to a private or disallowed address: ${host}`, "private_address");
  }
  return url;
}
function buildProtectedResourceMetadataUrl(serverUrl) {
  const url = assertAllowedEndpoint(serverUrl);
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}/.well-known/oauth-protected-resource${path}`;
}
async function discoverProtectedResourceMetadata(serverUrl, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const server = assertAllowedEndpoint(serverUrl, { allowLoopback: options.allowLoopback });
  let metadataUrl;
  const header = options.wwwAuthenticate ?? null;
  if (header) {
    const parsed = parseWwwAuthenticate(header);
    if (parsed.resourceMetadataUrl) {
      const resolved = new URL(parsed.resourceMetadataUrl, server).toString();
      metadataUrl = assertAllowedEndpoint(resolved, { allowLoopback: options.allowLoopback }).toString();
    } else {
      metadataUrl = buildProtectedResourceMetadataUrl(server.toString());
    }
  } else {
    metadataUrl = buildProtectedResourceMetadataUrl(server.toString());
  }
  const response2 = await fetchImpl(metadataUrl, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(15e3)
  });
  if (!response2.ok) {
    throw new DiscoveryError(
      `Protected-resource metadata request failed with HTTP ${response2.status}`,
      "protected_resource_metadata_unavailable"
    );
  }
  const body = await response2.json();
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new DiscoveryError("Protected-resource metadata is not a JSON object", "invalid_metadata");
  }
  const record = body;
  if (typeof record.resource !== "string" || record.resource.length === 0) {
    throw new DiscoveryError("Protected-resource metadata is missing resource", "invalid_metadata");
  }
  if (!Array.isArray(record.authorization_servers) || record.authorization_servers.some((value) => typeof value !== "string" || value.length === 0)) {
    throw new DiscoveryError("Protected-resource metadata is missing authorization_servers", "invalid_metadata");
  }
  for (const issuer of record.authorization_servers) {
    assertAllowedEndpoint(issuer, { allowLoopback: options.allowLoopback });
  }
  return record;
}
function authorizationServerMetadataUrls(issuerUrl) {
  const issuer = assertAllowedEndpoint(issuerUrl);
  const path = issuer.pathname.replace(/\/+$/, "");
  const origin = issuer.origin;
  if (path.length === 0) {
    return [`${origin}/.well-known/oauth-authorization-server`];
  }
  const candidates = [
    `${origin}${path}/.well-known/oauth-authorization-server`,
    `${origin}/.well-known/oauth-authorization-server${path}`
  ];
  return [...new Set(candidates)];
}
async function discoverAuthorizationServerMetadata(issuerUrl, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const candidates = authorizationServerMetadataUrls(issuerUrl);
  const attempted = [];
  for (const candidate of candidates) {
    assertAllowedEndpoint(candidate, { allowLoopback: options.allowLoopback });
    attempted.push(candidate);
    let response2;
    try {
      response2 = await fetchImpl(candidate, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(15e3)
      });
    } catch {
      continue;
    }
    if (!response2.ok) continue;
    let body;
    try {
      body = await response2.json();
    } catch {
      continue;
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) continue;
    const record = body;
    if (typeof record.issuer !== "string" || typeof record.authorization_endpoint !== "string" || typeof record.token_endpoint !== "string") {
      continue;
    }
    assertAllowedEndpoint(record.authorization_endpoint, { allowLoopback: options.allowLoopback });
    assertAllowedEndpoint(record.token_endpoint, { allowLoopback: options.allowLoopback });
    if (typeof record.registration_endpoint === "string") {
      assertAllowedEndpoint(record.registration_endpoint, { allowLoopback: options.allowLoopback });
    }
    return record;
  }
  throw new DiscoveryError(
    `Authorization server metadata unavailable for issuer ${issuerUrl} (tried: ${attempted.join(", ")})`,
    "authorization_server_metadata_unavailable"
  );
}
function detectRegistrationMethod(metadata, preRegisteredClient) {
  if (metadata && typeof metadata.registration_endpoint === "string" && metadata.registration_endpoint.length > 0) {
    return "dynamic";
  }
  if (preRegisteredClient && typeof preRegisteredClient.clientId === "string" && preRegisteredClient.clientId.length > 0) {
    return "pre-registered";
  }
  return "none";
}

// ../../packages/oauth/src/index.ts
import { createHash as createHash2, randomBytes as randomBytes2 } from "node:crypto";
import { createServer } from "node:http";
var OAuthError = class extends Error {
  code;
  status;
  description;
  constructor(message, code = "oauth_error", options = {}) {
    super(message);
    this.name = "OAuthError";
    this.code = code;
    this.status = options.status;
    this.description = options.description;
  }
};
function computeS256Challenge(verifier) {
  return createHash2("sha256").update(verifier).digest("base64url");
}
function generatePkce(verifier) {
  const value = verifier ?? randomBytes2(32).toString("base64url");
  return { verifier: value, challenge: computeS256Challenge(value), method: "S256" };
}
function generateState(byteLength = 32) {
  return randomBytes2(byteLength).toString("base64url");
}
function buildAuthorizationUrl(params) {
  const url = new URL(params.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (params.scope !== void 0) {
    const scopeValue = Array.isArray(params.scope) ? params.scope.join(" ") : params.scope;
    if (scopeValue.length > 0) url.searchParams.set("scope", scopeValue);
  }
  if (params.resource !== void 0 && params.resource.length > 0) {
    url.searchParams.set("resource", params.resource);
  }
  if (params.extraParams) {
    for (const [key, value] of Object.entries(params.extraParams)) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}
function readParam(params, key) {
  if (params instanceof URLSearchParams) {
    const value2 = params.get(key);
    return value2 === null ? void 0 : value2;
  }
  const value = params[key];
  return value === null ? void 0 : value;
}
function validateAuthorizationResponse(params, options) {
  const error = readParam(params, "error");
  if (error) {
    const description = readParam(params, "error_description");
    throw new OAuthError(
      description ? `Authorization failed: ${error} (${description})` : `Authorization failed: ${error}`,
      error,
      { description }
    );
  }
  const state = readParam(params, "state");
  if (!state || state !== options.expectedState) {
    throw new OAuthError("Authorization response state mismatch", "invalid_state");
  }
  const issuer = readParam(params, "iss");
  if (options.expectedIssuer !== void 0) {
    if (issuer !== void 0) {
      if (issuer !== options.expectedIssuer) {
        throw new OAuthError(
          `Authorization response issuer mismatch: expected ${options.expectedIssuer}, got ${issuer}`,
          "invalid_issuer"
        );
      }
    } else if (options.requireIssuer) {
      throw new OAuthError("Authorization response is missing the required issuer (iss) parameter", "missing_issuer");
    }
  }
  const code = readParam(params, "code");
  if (!code) {
    throw new OAuthError("Authorization response is missing the code parameter", "missing_code");
  }
  return { code, state, issuer };
}
async function parseTokenResponse(response2) {
  let body;
  const text = await response2.text();
  try {
    body = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    throw new OAuthError(`Token endpoint returned non-JSON response (HTTP ${response2.status})`, "invalid_token_response", {
      status: response2.status
    });
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new OAuthError("Token endpoint returned an invalid JSON payload", "invalid_token_response", {
      status: response2.status
    });
  }
  const record = body;
  if (!response2.ok || typeof record.error === "string") {
    const errorCode = typeof record.error === "string" ? record.error : "token_request_failed";
    const description = typeof record.error_description === "string" ? record.error_description : void 0;
    throw new OAuthError(
      description ? `Token request failed: ${errorCode} (${description})` : `Token request failed: ${errorCode}`,
      errorCode,
      { status: response2.status, description }
    );
  }
  if (typeof record.access_token !== "string" || record.access_token.length === 0) {
    throw new OAuthError("Token response is missing access_token", "invalid_token_response", {
      status: response2.status
    });
  }
  const tokenType = typeof record.token_type === "string" && record.token_type.length > 0 ? record.token_type : "Bearer";
  return { ...record, access_token: record.access_token, token_type: tokenType };
}
async function exchangeAuthorizationCode(params) {
  const fetchImpl = params.fetchImpl ?? fetch;
  const body = new URLSearchParams();
  body.set("grant_type", "authorization_code");
  body.set("code", params.code);
  body.set("redirect_uri", params.redirectUri);
  body.set("client_id", params.clientId);
  body.set("code_verifier", params.codeVerifier);
  if (params.clientSecret !== void 0) body.set("client_secret", params.clientSecret);
  if (params.resource !== void 0) body.set("resource", params.resource);
  const response2 = await fetchImpl(params.tokenEndpoint, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json"
    },
    body: body.toString(),
    signal: AbortSignal.timeout(15e3)
  });
  return await parseTokenResponse(response2);
}
async function refreshAccessToken(params) {
  const fetchImpl = params.fetchImpl ?? fetch;
  const body = new URLSearchParams();
  body.set("grant_type", "refresh_token");
  body.set("refresh_token", params.refreshToken);
  body.set("client_id", params.clientId);
  if (params.clientSecret !== void 0) body.set("client_secret", params.clientSecret);
  if (params.resource !== void 0) body.set("resource", params.resource);
  if (params.scope !== void 0) {
    const scopeValue = Array.isArray(params.scope) ? params.scope.join(" ") : params.scope;
    if (scopeValue.length > 0) body.set("scope", scopeValue);
  }
  const response2 = await fetchImpl(params.tokenEndpoint, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json"
    },
    body: body.toString(),
    signal: AbortSignal.timeout(15e3)
  });
  return await parseTokenResponse(response2);
}
async function registerDynamicClient(params) {
  const fetchImpl = params.fetchImpl ?? fetch;
  const payload = {
    client_name: params.clientName,
    redirect_uris: params.redirectUris,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none"
  };
  if (params.scope !== void 0) payload.scope = params.scope;
  if (params.resource !== void 0) payload.resource = params.resource;
  const response2 = await fetchImpl(params.registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15e3)
  });
  const text = await response2.text();
  let body;
  try {
    body = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    throw new OAuthError(`Registration endpoint returned non-JSON response (HTTP ${response2.status})`, "invalid_registration_response", {
      status: response2.status
    });
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new OAuthError("Registration endpoint returned an invalid JSON payload", "invalid_registration_response", {
      status: response2.status
    });
  }
  const record = body;
  if (!response2.ok) {
    const errorCode = typeof record.error === "string" ? record.error : "registration_failed";
    throw new OAuthError(`Dynamic client registration failed: ${errorCode}`, errorCode, { status: response2.status });
  }
  if (typeof record.client_id !== "string" || record.client_id.length === 0) {
    throw new OAuthError("Registration response is missing client_id", "invalid_registration_response", {
      status: response2.status
    });
  }
  return {
    clientId: record.client_id,
    clientSecret: typeof record.client_secret === "string" ? record.client_secret : void 0,
    registrationResponse: record
  };
}
async function startLoopbackCallbackServer(options = {}) {
  const host = options.host ?? "127.0.0.1";
  const port = options.port ?? 0;
  const path = options.path ?? "/callback";
  let callbackResult = null;
  let waiter = null;
  const settle = (params) => {
    callbackResult = params;
    if (waiter) {
      const current = waiter;
      waiter = null;
      clearTimeout(current.timer);
      current.resolve(params);
    }
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? `${host}:${port}`}`);
    if (req.method !== "GET" || url.pathname !== path) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const params = {};
    for (const [key, value] of url.searchParams) params[key] = value;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end("<!doctype html><html><body><p>Authorization complete. You may close this window.</p></body></html>");
    settle(params);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) {
    server.close();
    throw new OAuthError("Loopback callback server did not bind to a port", "loopback_bind_failed");
  }
  const redirectUri = `http://${host}:${address.port}${path}`;
  return {
    redirectUri,
    waitForCallback(timeoutMs = 6e5) {
      if (callbackResult) return Promise.resolve(callbackResult);
      if (waiter) {
        return new Promise((resolve, reject) => {
          const existing = waiter;
          const combined = {
            resolve: (params) => {
              existing.resolve(params);
              resolve(params);
            },
            reject: (error) => {
              existing.reject(error);
              reject(error);
            },
            timer: existing.timer
          };
          waiter = combined;
        });
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiter = null;
          reject(new OAuthError("Timed out waiting for the authorization callback", "callback_timeout"));
        }, timeoutMs);
        timer.unref();
        waiter = { resolve, reject, timer };
      });
    },
    async close() {
      if (waiter) {
        const current = waiter;
        waiter = null;
        clearTimeout(current.timer);
        current.reject(new OAuthError("Loopback callback server closed before receiving a callback", "callback_closed"));
      }
      await new Promise((resolve) => server.close(() => resolve()));
    }
  };
}

// ../../packages/mcp-client/src/index.ts
var JsonRpcError = class extends Error {
  code;
  data;
  constructor(message, code, data) {
    super(message);
    this.name = "JsonRpcError";
    this.code = code;
    this.data = data;
  }
};
var AuthRequiredError = class extends Error {
  status;
  wwwAuthenticate;
  resourceMetadataUrl;
  headers;
  constructor(status, wwwAuthenticate, headers) {
    const resourceMetadataUrl = wwwAuthenticate ? extractResourceMetadataUrl(wwwAuthenticate) : void 0;
    super("MCP server requires authorization (HTTP 401)");
    this.name = "AuthRequiredError";
    this.status = status;
    this.wwwAuthenticate = wwwAuthenticate;
    this.resourceMetadataUrl = resourceMetadataUrl;
    this.headers = headers;
  }
};
function extractResourceMetadataUrl(header) {
  const quoted = /resource_metadata\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(header);
  if (quoted && quoted[1]) return quoted[1].replace(/\\(.)/g, "$1");
  const bare = /resource_metadata\s*=\s*([^,\s]+)/i.exec(header);
  if (bare && bare[1]) return bare[1];
  return void 0;
}
var McpClient = class {
  endpoint;
  _fetchImpl;
  _clientInfo;
  _requestedProtocolVersion;
  _accessToken;
  _timeoutMs;
  _sessionId;
  _protocolVersion;
  _nextId;
  constructor(endpoint, options = {}) {
    this.endpoint = endpoint;
    this._fetchImpl = options.fetchImpl ?? fetch;
    this._clientInfo = options.clientInfo ?? { name: "mcp-multipass", version: "0.1.0" };
    this._requestedProtocolVersion = options.protocolVersion ?? "2025-03-26";
    this._accessToken = options.accessToken;
    this._timeoutMs = options.timeoutMs ?? 3e4;
    this._sessionId = void 0;
    this._protocolVersion = void 0;
    this._nextId = 1;
  }
  get sessionId() {
    return this._sessionId;
  }
  setAccessToken(token) {
    this._accessToken = token;
  }
  _headers() {
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream"
    };
    if (this._accessToken !== void 0 && this._accessToken.length > 0) {
      headers.authorization = `Bearer ${this._accessToken}`;
    }
    if (this._sessionId !== void 0) {
      headers["mcp-session-id"] = this._sessionId;
    }
    if (this._protocolVersion !== void 0) {
      headers["mcp-protocol-version"] = this._protocolVersion;
    }
    return headers;
  }
  async _post(method, params, notification) {
    const id = notification ? void 0 : this._nextId++;
    const payload = { jsonrpc: "2.0", method };
    if (id !== void 0) payload.id = id;
    if (params !== void 0) payload.params = params;
    const response2 = await this._fetchImpl(this.endpoint, {
      method: "POST",
      headers: this._headers(),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this._timeoutMs)
    });
    const sessionHeader = response2.headers.get("mcp-session-id");
    if (sessionHeader) this._sessionId = sessionHeader;
    if (response2.status === 401) {
      throw new AuthRequiredError(401, response2.headers.get("www-authenticate"), response2.headers);
    }
    if (notification) {
      if (!response2.ok) {
        const text2 = await response2.text().catch(() => "");
        throw new Error(`MCP notification ${method} failed with HTTP ${response2.status}: ${text2.slice(0, 200)}`);
      }
      return null;
    }
    if (!response2.ok) {
      const text2 = await response2.text().catch(() => "");
      let parsedError = null;
      try {
        parsedError = JSON.parse(text2);
      } catch {
      }
      if (parsedError?.error && typeof parsedError.error.code === "number") {
        throw new JsonRpcError(
          parsedError.error.message ?? `MCP request ${method} failed`,
          parsedError.error.code,
          parsedError.error.data
        );
      }
      throw new Error(`MCP request ${method} failed with HTTP ${response2.status}: ${text2.slice(0, 200)}`);
    }
    const contentType = response2.headers.get("content-type") ?? "";
    if (contentType.includes("text/event-stream")) {
      const text2 = await response2.text();
      const messages = parseSseMessages(text2);
      const match = messages.find((message) => message.id === id) ?? messages[0];
      if (!match) {
        throw new Error(`MCP SSE response for ${method} did not contain a JSON-RPC message`);
      }
      return this._unwrap(match, method);
    }
    const text = await response2.text();
    if (text.length === 0) {
      throw new Error(`MCP request ${method} returned an empty response body`);
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(`MCP request ${method} returned non-JSON response`);
    }
    if (Array.isArray(body)) {
      const match = body.find((message) => message.id === id) ?? body[0];
      if (!match) throw new Error(`MCP batch response for ${method} did not contain a JSON-RPC message`);
      return this._unwrap(match, method);
    }
    return this._unwrap(body, method);
  }
  _unwrap(message, method) {
    if (message && message.error) {
      throw new JsonRpcError(
        message.error.message ?? `MCP request ${method} failed`,
        typeof message.error.code === "number" ? message.error.code : -32603,
        message.error.data
      );
    }
    return message;
  }
  async initialize() {
    const response2 = await this._post(
      "initialize",
      {
        protocolVersion: this._requestedProtocolVersion,
        capabilities: {},
        clientInfo: this._clientInfo
      },
      false
    );
    const result = response2?.result ?? {};
    const protocolVersion = typeof result.protocolVersion === "string" ? result.protocolVersion : this._requestedProtocolVersion;
    this._protocolVersion = protocolVersion;
    await this._post("notifications/initialized", void 0, true);
    return {
      ...result,
      protocolVersion,
      capabilities: typeof result.capabilities === "object" && result.capabilities !== null ? result.capabilities : {}
    };
  }
  async listTools() {
    const response2 = await this._post("tools/list", {}, false);
    const result = response2?.result ?? {};
    const tools = Array.isArray(result.tools) ? result.tools : [];
    return tools;
  }
  async callTool(name, args = {}) {
    const response2 = await this._post("tools/call", { name, arguments: args }, false);
    const result = response2?.result ?? {};
    return result;
  }
  async ping() {
    const response2 = await this._post("ping", {}, false);
    return response2?.result ?? {};
  }
  async close() {
    if (this._sessionId === void 0) return;
    try {
      await this._fetchImpl(this.endpoint, {
        method: "DELETE",
        headers: this._headers(),
        signal: AbortSignal.timeout(this._timeoutMs)
      });
    } catch {
    } finally {
      this._sessionId = void 0;
    }
  }
};
function parseSseMessages(text) {
  const messages = [];
  const blocks = text.split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) continue;
    const data = dataLines.join("\n");
    try {
      const parsed = JSON.parse(data);
      if (Array.isArray(parsed)) {
        messages.push(...parsed);
      } else if (typeof parsed === "object" && parsed !== null) {
        messages.push(parsed);
      }
    } catch {
    }
  }
  return messages;
}

// ../../packages/core/src/index.ts
var GITHUB_PROFILE_ID = "github";
var NOTION_PROFILE_ID = "notion";
var GMAIL_PROFILE_ID = "gmail";
var GMAIL_DEFAULT_MCP_URL = "http://127.0.0.1:8787/mcp";
var GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "openid",
  "email"
];
function getGithubProfile(env = process.env) {
  const clientId = env.GITHUB_CLIENT_ID;
  const clientSecret = env.GITHUB_CLIENT_SECRET;
  const profile = {
    id: GITHUB_PROFILE_ID,
    name: "GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    scopes: ["repo", "read:user", "offline_access"],
    registration: "pre-registered"
  };
  if (typeof clientId === "string" && clientId.length > 0) {
    profile.client = { clientId };
    if (typeof clientSecret === "string" && clientSecret.length > 0) {
      profile.client.clientSecret = clientSecret;
    }
  }
  return profile;
}
function getGmailProfile(env = process.env) {
  const clientId = env.GMAIL_CLIENT_ID;
  const clientSecret = env.GMAIL_CLIENT_SECRET;
  const mcpUrl = env.GMAIL_MCP_URL;
  const profile = {
    id: GMAIL_PROFILE_ID,
    name: "Gmail",
    url: typeof mcpUrl === "string" && mcpUrl.length > 0 ? mcpUrl : GMAIL_DEFAULT_MCP_URL,
    scopes: [...GMAIL_SCOPES],
    registration: "pre-registered",
    authorizationParams: { access_type: "offline", prompt: "consent" }
  };
  if (typeof clientId === "string" && clientId.length > 0) {
    profile.client = { clientId };
    if (typeof clientSecret === "string" && clientSecret.length > 0) {
      profile.client.clientSecret = clientSecret;
    }
  }
  return profile;
}
function getNotionProfile() {
  return {
    id: NOTION_PROFILE_ID,
    name: "Notion",
    url: "https://mcp.notion.com/mcp",
    resource: "https://mcp.notion.com/mcp",
    scopes: ["default"],
    registration: "auto"
  };
}
function getGenericProfile(url, options = {}) {
  const validated = assertAllowedEndpoint(url);
  const profile = {
    id: options.id ?? url,
    name: options.name ?? validated.host,
    url: validated.toString(),
    registration: options.registration ?? "auto"
  };
  if (options.resource !== void 0) profile.resource = options.resource;
  if (options.scopes !== void 0) profile.scopes = options.scopes;
  if (options.client !== void 0) profile.client = options.client;
  if (options.authorizationParams !== void 0) profile.authorizationParams = options.authorizationParams;
  return profile;
}
function resolveProfile(target, env = process.env) {
  if (typeof target === "string") {
    if (target === GITHUB_PROFILE_ID) return getGithubProfile(env);
    if (target === NOTION_PROFILE_ID) return getNotionProfile();
    if (target === GMAIL_PROFILE_ID) return getGmailProfile(env);
    if (/^https?:\/\//i.test(target)) return getGenericProfile(target);
    throw new Error(`Unknown connection profile: ${target}`);
  }
  if (typeof target === "object" && target !== null && typeof target.url === "string") {
    return getGenericProfile(target.url, {
      id: target.id,
      name: target.name,
      scopes: target.scopes,
      client: target.client,
      resource: target.resource,
      registration: target.registration,
      authorizationParams: target.authorizationParams
    });
  }
  throw new Error("Invalid connection target: expected a profile name or an object with a url");
}

// ../../packages/sdk-js/src/index.ts
function isMetadatalessAuthorizationServerFallback(error) {
  return error.code === "protected_resource_metadata_unavailable" || error.code === "authorization_server_metadata_unavailable";
}
function withExpiry(tokens) {
  const stored = { ...tokens };
  if (typeof stored.expires_in === "number" && stored.expires_at === void 0) {
    stored.expires_at = Date.now() + stored.expires_in * 1e3;
  }
  return stored;
}
var Multipass = class {
  tools;
  _appName;
  _callbackUrl;
  _vault;
  _fetchImpl;
  _env;
  _authorize;
  _clientInfo;
  _allowLoopback;
  _connections;
  _aliases;
  constructor(options) {
    if (!options || typeof options.appName !== "string" || options.appName.length === 0) {
      throw new Error("Multipass requires a non-empty appName");
    }
    this._appName = options.appName;
    this._callbackUrl = options.callbackUrl;
    this._vault = options.vault ?? new TokenVault(options.vaultOptions);
    this._fetchImpl = options.fetchImpl ?? fetch;
    this._env = options.env ?? process.env;
    this._authorize = options.authorize;
    this._clientInfo = options.clientInfo ?? { name: options.appName, version: "0.1.0" };
    this._allowLoopback = options.allowLoopback ?? true;
    this._connections = /* @__PURE__ */ new Map();
    this._aliases = /* @__PURE__ */ new Map();
    this.tools = {
      list: async (connection) => await this._listTools(connection),
      call: async (connection, toolName, args = {}) => await this._callTool(connection, toolName, args)
    };
  }
  async connect(target, options = {}) {
    const baseProfile = resolveProfile(target, this._env);
    const profile = { ...baseProfile };
    if (options.scopes !== void 0) profile.scopes = options.scopes;
    if (options.client !== void 0) profile.client = options.client;
    if (options.resource !== void 0) profile.resource = options.resource;
    const id = options.connectionId ?? profile.id;
    const existing = this._connections.get(id);
    if (existing) {
      await existing.client.close();
      this._connections.delete(id);
    }
    let stored = null;
    try {
      stored = await this._vault.getTokens(id);
    } catch {
      stored = null;
    }
    let authError = null;
    if (stored && stored.access_token) {
      const client = new McpClient(profile.url, {
        fetchImpl: this._fetchImpl,
        clientInfo: this._clientInfo,
        accessToken: stored.access_token
      });
      try {
        await client.initialize();
        this._storeState({ id, profile, client, tokens: stored });
        return id;
      } catch (error) {
        if (error instanceof AuthRequiredError) {
          authError = error;
        } else {
          throw error;
        }
      }
    } else {
      const client = new McpClient(profile.url, {
        fetchImpl: this._fetchImpl,
        clientInfo: this._clientInfo
      });
      try {
        await client.initialize();
        this._storeState({ id, profile, client });
        return id;
      } catch (error) {
        if (error instanceof AuthRequiredError) {
          authError = error;
        } else {
          throw error;
        }
      }
    }
    if (!authError) {
      throw new Error("MCP server requested authorization but no 401 challenge was observed");
    }
    const authorizeHook = options.authorize ?? this._authorize ?? (async (authorizationUrl) => {
      console.log(`Open this URL to authorize ${this._appName}: ${authorizationUrl}`);
    });
    const authorized = await this._authorizeConnection(profile, id, authError, authorizeHook, options.callbackUrl);
    this._storeState(authorized);
    return id;
  }
  async _authorizeConnection(profile, id, authError, authorizeHook, callbackUrlOverride) {
    let resourceMetadata;
    try {
      resourceMetadata = await discoverProtectedResourceMetadata(profile.url, {
        fetchImpl: this._fetchImpl,
        wwwAuthenticate: authError.wwwAuthenticate,
        allowLoopback: this._allowLoopback
      });
    } catch (error) {
      if (!(error instanceof DiscoveryError) || !isMetadatalessAuthorizationServerFallback(error)) throw error;
      const issuer2 = new URL(profile.url).origin;
      resourceMetadata = { resource: profile.url, authorization_servers: [issuer2] };
    }
    const issuer = resourceMetadata.authorization_servers[0];
    if (!issuer) {
      throw new Error("Protected-resource metadata does not advertise an authorization server");
    }
    let serverMetadata;
    try {
      serverMetadata = await discoverAuthorizationServerMetadata(issuer, {
        fetchImpl: this._fetchImpl,
        allowLoopback: this._allowLoopback
      });
    } catch (error) {
      if (!(error instanceof DiscoveryError) || !isMetadatalessAuthorizationServerFallback(error)) throw error;
      serverMetadata = {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        registration_endpoint: `${issuer}/register`
      };
    }
    const callbackPort = this._resolveCallbackPort(callbackUrlOverride);
    const callbackServer = await startLoopbackCallbackServer({ host: "127.0.0.1", port: callbackPort, path: "/callback" });
    try {
      const scopes = profile.scopes ?? resourceMetadata.scopes_supported;
      const scopeString = scopes && scopes.length > 0 ? scopes.join(" ") : void 0;
      const resource = profile.resource ?? resourceMetadata.resource ?? profile.url;
      const registrationMethod = detectRegistrationMethod(serverMetadata, profile.client);
      let clientConfig;
      if (registrationMethod === "dynamic") {
        const registrationEndpoint = serverMetadata.registration_endpoint;
        if (!registrationEndpoint) {
          throw new Error("Authorization server metadata is missing registration_endpoint");
        }
        try {
          const registration = await registerDynamicClient({
            registrationEndpoint,
            redirectUris: [callbackServer.redirectUri],
            clientName: this._appName,
            scope: scopeString,
            resource,
            fetchImpl: this._fetchImpl
          });
          clientConfig = { clientId: registration.clientId };
          if (registration.clientSecret !== void 0) clientConfig.clientSecret = registration.clientSecret;
        } catch (error) {
          if (profile.client) {
            clientConfig = profile.client;
          } else {
            throw error;
          }
        }
      } else if (registrationMethod === "pre-registered" && profile.client) {
        clientConfig = profile.client;
      } else if (profile.id === "github") {
        throw new Error(
          "Pre-registered OAuth client required for github. Set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET."
        );
      } else {
        throw new Error(
          `No supported OAuth client registration method for ${profile.url}: dynamic registration is unavailable and no pre-registered client was supplied`
        );
      }
      const pkce = generatePkce();
      const state = generateState();
      const authorizationUrl = buildAuthorizationUrl({
        authorizationEndpoint: serverMetadata.authorization_endpoint,
        clientId: clientConfig.clientId,
        redirectUri: callbackServer.redirectUri,
        scope: scopeString,
        state,
        codeChallenge: pkce.challenge,
        resource,
        ...profile.authorizationParams ? { extraParams: profile.authorizationParams } : {}
      });
      const callbackPromise = callbackServer.waitForCallback(6e5);
      void callbackPromise.catch(() => void 0);
      await authorizeHook(authorizationUrl);
      const callbackParams = await callbackPromise;
      const validated = validateAuthorizationResponse(callbackParams, {
        expectedState: state,
        expectedIssuer: serverMetadata.issuer,
        requireIssuer: false
      });
      const tokens = await exchangeAuthorizationCode({
        tokenEndpoint: serverMetadata.token_endpoint,
        clientId: clientConfig.clientId,
        clientSecret: clientConfig.clientSecret,
        code: validated.code,
        redirectUri: callbackServer.redirectUri,
        codeVerifier: pkce.verifier,
        resource,
        fetchImpl: this._fetchImpl
      });
      const stored = withExpiry(tokens);
      await this._vault.setTokens(id, stored);
      const client = new McpClient(profile.url, {
        fetchImpl: this._fetchImpl,
        clientInfo: this._clientInfo,
        accessToken: stored.access_token
      });
      await client.initialize();
      const auth = {
        issuer: serverMetadata.issuer,
        tokenEndpoint: serverMetadata.token_endpoint,
        clientId: clientConfig.clientId,
        resource
      };
      if (clientConfig.clientSecret !== void 0) auth.clientSecret = clientConfig.clientSecret;
      return { id, profile, client, tokens: stored, auth };
    } finally {
      await callbackServer.close();
    }
  }
  _resolveCallbackPort(callbackUrlOverride) {
    const callbackUrl = callbackUrlOverride ?? this._callbackUrl;
    if (callbackUrl === void 0) return 0;
    let url;
    try {
      url = new URL(callbackUrl);
    } catch {
      throw new Error("callbackUrl is not a valid URL");
    }
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.pathname !== "/callback") {
      throw new Error("callbackUrl must be a loopback URL of the form http://127.0.0.1:<port>/callback");
    }
    return url.port.length > 0 ? Number(url.port) : 0;
  }
  _storeState(state) {
    this._connections.set(state.id, state);
    this._aliases.set(state.id, state.id);
    if (state.profile.id !== state.id) {
      this._aliases.set(state.profile.id, state.id);
    }
  }
  _resolveState(connection) {
    const id = this._aliases.get(connection) ?? connection;
    const state = this._connections.get(id);
    if (!state) {
      throw new Error(`Connection is not connected: ${connection}`);
    }
    return state;
  }
  async _refreshState(state) {
    if (!state.auth) {
      throw new Error(`Connection ${state.id} does not have a refreshable OAuth authorization context`);
    }
    const auth = state.auth;
    const updated = await this._vault.refresh(state.id, async (current) => {
      if (!current.refresh_token) {
        throw new Error(`No refresh token is stored for connection ${state.id}`);
      }
      const next = await refreshAccessToken({
        tokenEndpoint: auth.tokenEndpoint,
        clientId: auth.clientId,
        clientSecret: auth.clientSecret,
        refreshToken: current.refresh_token,
        resource: auth.resource,
        fetchImpl: this._fetchImpl
      });
      return withExpiry(next);
    });
    state.tokens = updated;
    state.client.setAccessToken(updated.access_token);
    return updated;
  }
  async refresh(connection) {
    const state = this._resolveState(connection);
    await this._refreshState(state);
  }
  async _ensureFreshToken(state) {
    const tokens = state.tokens;
    if (!tokens || !state.auth) return;
    if (typeof tokens.expires_at === "number" && tokens.expires_at - Date.now() <= 6e4 && tokens.refresh_token) {
      try {
        await this._refreshState(state);
      } catch {
      }
    }
  }
  async _withAuthRetry(state, operation) {
    await this._ensureFreshToken(state);
    try {
      return await operation();
    } catch (error) {
      if (error instanceof AuthRequiredError && state.auth && state.tokens?.refresh_token) {
        await this._refreshState(state);
        try {
          return await operation();
        } catch (retryError) {
          if (retryError instanceof AuthRequiredError) {
            await this._vault.deleteTokens(state.id);
          }
          throw retryError;
        }
      }
      throw error;
    }
  }
  async _listTools(connection) {
    const state = this._resolveState(connection);
    return await this._withAuthRetry(state, async () => await state.client.listTools());
  }
  async _callTool(connection, toolName, args = {}) {
    const state = this._resolveState(connection);
    return await this._withAuthRetry(state, async () => await state.client.callTool(toolName, args));
  }
  async disconnect(connection) {
    const id = this._aliases.get(connection) ?? connection;
    const state = this._connections.get(id);
    if (!state) return;
    await state.client.close();
    this._connections.delete(id);
    for (const [alias, target] of this._aliases) {
      if (target === id) this._aliases.delete(alias);
    }
  }
};

// src/local-mcp.ts
import { isSea } from "node:sea";
var DEFAULT_LOCAL_MCP_PORT = 8786;
var DEFAULT_LOCAL_MCP_URL = `http://127.0.0.1:${DEFAULT_LOCAL_MCP_PORT}/mcp`;

// src/blog.ts
function resultText(result) {
  const text = (result.content ?? []).map((item) => typeof item.text === "string" ? item.text : "").join("\n").trim();
  if (result.isError) {
    throw new Error(text || "MCP tool call failed");
  }
  return text;
}
function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} did not return valid JSON`);
  }
}
function findConnection(host, kind) {
  for (const [id, metadata] of host.metadata) {
    if (id === kind || metadata.label === kind) return id;
  }
  return null;
}

// src/github.ts
var GITHUB_CONNECTION_ID = "github";
var GITHUB_MCP_URL = "https://api.githubcopilot.com/mcp/";
var GITHUB_REPOS_LIMIT = 10;
var GITHUB_DEVICE_CODE_URL = "https://github.com/login/device/code";
var GITHUB_DEVICE_TOKEN_URL = "https://github.com/login/oauth/access_token";
var GITHUB_DEVICE_VERIFICATION_URI = "https://github.com/login/device";
var GITHUB_DEFAULT_CLIENT_ID = "Ov23li5CgFAjcmhmVZXf";
var GITHUB_DEVICE_SCOPES = ["repo", "read:user", "offline_access"];
function resolveGithubClientId(env) {
  const configured = env.GITHUB_CLIENT_ID?.trim();
  return configured !== void 0 && configured.length > 0 ? configured : GITHUB_DEFAULT_CLIENT_ID;
}
function resolveGithubDeviceCodeUrl(env) {
  const configured = env.GITHUB_DEVICE_CODE_URL?.trim();
  return configured !== void 0 && configured.length > 0 ? configured : GITHUB_DEVICE_CODE_URL;
}
function resolveGithubDeviceTokenUrl(env) {
  const configured = env.GITHUB_DEVICE_TOKEN_URL?.trim();
  return configured !== void 0 && configured.length > 0 ? configured : GITHUB_DEVICE_TOKEN_URL;
}
function resolveGithubMcpUrl(env) {
  const configured = env.GITHUB_MCP_URL?.trim();
  return configured !== void 0 && configured.length > 0 ? configured : GITHUB_MCP_URL;
}
function publicGithubError(error) {
  return "GitHub is unavailable right now. Try again in a moment.";
}

// src/stackoverflow.ts
var STACKOVERFLOW_CONNECTION_ID = "stackoverflow";
var STACKOVERFLOW_MCP_URL = "https://mcp.stackoverflow.com/";
var STACKOVERFLOW_POSTS_LIMIT = 10;
function resolveStackOverflowMcpUrl(env) {
  const configured = env.STACKOVERFLOW_MCP_URL?.trim();
  return configured !== void 0 && configured.length > 0 ? configured : STACKOVERFLOW_MCP_URL;
}

// src/hosted/stackoverflow-signin.ts
var providerRejectionCodes = /* @__PURE__ */ new Set([
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "invalid_scope",
  "unauthorized_client",
  "unsupported_grant_type",
  "access_denied",
  "invalid_code"
]);
var StackOverflowSignInUnavailableError = class extends Error {
  constructor(message = "Stack Overflow sign-in is unavailable") {
    super(message);
    this.name = "StackOverflowSignInUnavailableError";
  }
};
function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}
function parseScopes(value) {
  return value.split(/[\s,]+/).map((scope) => scope.trim()).filter((scope) => scope.length > 0);
}
function allowedEndpoint(value) {
  try {
    return assertAllowedEndpoint(value, { allowLoopback: true }).toString();
  } catch {
    throw new StackOverflowSignInUnavailableError("Stack Overflow OAuth endpoint is not an allowed URL");
  }
}
async function resolveStackOverflowOAuthConfig(env, fetchFn) {
  const clientId = trimmed(env.STACKOVERFLOW_CLIENT_ID);
  const clientSecret = trimmed(env.STACKOVERFLOW_CLIENT_SECRET);
  const envScopes = trimmed(env.STACKOVERFLOW_SCOPES);
  const configuredAuthorization = trimmed(env.STACKOVERFLOW_AUTHORIZATION_URL);
  const configuredToken = trimmed(env.STACKOVERFLOW_TOKEN_URL);
  if (configuredAuthorization.length > 0 || configuredToken.length > 0) {
    if (configuredAuthorization.length === 0 || configuredToken.length === 0 || clientId.length === 0) {
      throw new StackOverflowSignInUnavailableError("Stack Overflow OAuth endpoints or client id are incomplete");
    }
    return {
      authorizationEndpoint: allowedEndpoint(configuredAuthorization),
      tokenEndpoint: allowedEndpoint(configuredToken),
      clientId,
      ...clientSecret.length > 0 ? { clientSecret } : {},
      ...envScopes.length > 0 ? { scopes: parseScopes(envScopes) } : {}
    };
  }
  if (clientId.length === 0) {
    throw new StackOverflowSignInUnavailableError("Stack Overflow OAuth client id is not configured");
  }
  let authorizationEndpoint;
  let tokenEndpoint;
  let discoveredScopes = [];
  try {
    const resourceMetadata = await discoverProtectedResourceMetadata(resolveStackOverflowMcpUrl(env), {
      fetchImpl: fetchFn,
      allowLoopback: true
    });
    const issuer = resourceMetadata.authorization_servers[0];
    if (issuer === void 0 || issuer.length === 0) {
      throw new StackOverflowSignInUnavailableError(
        "Stack Overflow metadata does not advertise an authorization server"
      );
    }
    const serverMetadata = await discoverAuthorizationServerMetadata(issuer, {
      fetchImpl: fetchFn,
      allowLoopback: true
    });
    authorizationEndpoint = allowedEndpoint(serverMetadata.authorization_endpoint);
    tokenEndpoint = allowedEndpoint(serverMetadata.token_endpoint);
    if (Array.isArray(serverMetadata.scopes_supported)) {
      discoveredScopes = serverMetadata.scopes_supported.filter(
        (scope) => typeof scope === "string" && scope.length > 0
      );
    }
  } catch (error) {
    if (error instanceof StackOverflowSignInUnavailableError) throw error;
    if (error instanceof DiscoveryError) {
      throw new StackOverflowSignInUnavailableError(`Stack Overflow OAuth metadata is unavailable: ${error.message}`);
    }
    throw new StackOverflowSignInUnavailableError("Stack Overflow OAuth metadata is unavailable");
  }
  const scopes = envScopes.length > 0 ? parseScopes(envScopes) : discoveredScopes;
  return {
    authorizationEndpoint,
    tokenEndpoint,
    clientId,
    ...clientSecret.length > 0 ? { clientSecret } : {},
    ...scopes.length > 0 ? { scopes } : {}
  };
}
function createStackOverflowAuthorizationRequest(config, redirectUri) {
  const pkce = generatePkce();
  const state = generateState();
  const authorizationUrl = buildAuthorizationUrl({
    authorizationEndpoint: config.authorizationEndpoint,
    clientId: config.clientId,
    redirectUri,
    state,
    codeChallenge: pkce.challenge,
    ...config.scopes !== void 0 && config.scopes.length > 0 ? { scope: config.scopes } : {}
  });
  return { authorizationUrl, state, codeVerifier: pkce.verifier, redirectUri };
}
function isStackOverflowProviderRejection(error) {
  if (!(error instanceof OAuthError)) return false;
  if (error.status === 400 || error.status === 401) return true;
  return providerRejectionCodes.has(error.code);
}
async function exchangeStackOverflowCode(config, params, fetchFn) {
  return await exchangeAuthorizationCode({
    tokenEndpoint: config.tokenEndpoint,
    clientId: config.clientId,
    ...config.clientSecret !== void 0 ? { clientSecret: config.clientSecret } : {},
    code: params.code,
    redirectUri: params.redirectUri,
    codeVerifier: params.codeVerifier,
    fetchImpl: fetchFn
  });
}

// src/huggingface.ts
var HUGGINGFACE_CONNECTION_ID = "huggingface";
var HUGGINGFACE_MCP_URL = "https://huggingface.co/mcp";
var HUGGINGFACE_PAPERS_LIMIT = 3;
function resolveHuggingFaceMcpUrl(env) {
  const configured = env.HF_MCP_URL?.trim();
  return configured && configured.length > 0 ? configured : HUGGINGFACE_MCP_URL;
}
var HuggingFaceSignInRequiredError = class extends Error {
  constructor() {
    super("Hugging Face MCP sign-in required");
    this.name = "HuggingFaceSignInRequiredError";
  }
};
function stringField(record, ...keys) {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string") return value;
  }
  return "";
}
function numberField(record, ...keys) {
  for (const key of keys) {
    const value = record[key];
    const parsed = typeof value === "number" ? value : Number.parseInt(String(value ?? ""), 10);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}
function normalizePaper(raw) {
  const record = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw : {};
  const id = stringField(record, "path", "name", "id");
  const title = stringField(record, "title");
  const url = stringField(record, "url", "web", "web_url");
  return {
    id,
    title,
    upvotes: numberField(record, "upvotes", "votes"),
    url: url.length > 0 ? url : id.length > 0 ? `https://huggingface.co/papers/${id}` : "",
    summary: stringField(record, "description", "summary")
  };
}
function contentText(result) {
  const record = typeof result === "object" && result !== null ? result : {};
  const content = Array.isArray(record.content) ? record.content : [];
  return content.map((item) => typeof item.text === "string" ? item.text : "").join("\n").trim();
}
function readPaperFeed(result) {
  const record = typeof result === "object" && result !== null ? result : {};
  const structured = record.structuredContent;
  const results = Array.isArray(structured?.results) ? structured.results : [];
  for (const operation of results) {
    const opResult = typeof operation?.result === "object" && operation.result !== null ? operation.result : null;
    const entries = Array.isArray(opResult?.entries) ? opResult.entries : null;
    if (entries) {
      return {
        papers: entries.map((entry) => normalizePaper(entry)).filter((paper) => paper.title.length > 0),
        explicitlyEmpty: results.length === 1 && operation.status === "success" && entries.length === 0
      };
    }
  }
  const papers = [];
  for (const line of contentText(result).split(/\r?\n/)) {
    if (!line.startsWith("| paper |")) continue;
    const columns = line.split("|").map((column) => column.trim());
    const id = columns[2] ?? "";
    const details = columns[5] ?? "";
    const titleMatch = /title=(.*?)(?:, summary=|, upvotes=|, created=|, published=|, daily papers=|, web=|, arXiv=|$)/.exec(details);
    const upvotesMatch = /upvotes=(\d+)/.exec(details);
    const webMatch = /web=(\S+?)(?:,|$)/.exec(details);
    const title = titleMatch?.[1] ?? "";
    if (title.length === 0) continue;
    papers.push({
      id,
      title,
      upvotes: upvotesMatch ? Number.parseInt(upvotesMatch[1] ?? "0", 10) : 0,
      url: webMatch?.[1] ?? (id.length > 0 ? `https://huggingface.co/papers/${id}` : ""),
      summary: ""
    });
  }
  return { papers, explicitlyEmpty: false };
}
async function ensureHuggingFaceConnection(host) {
  const existing = findConnection(host, HUGGINGFACE_CONNECTION_ID);
  if (existing) return existing;
  const connectionId = await host.multipass.connect(
    {
      url: resolveHuggingFaceMcpUrl(host.env),
      id: HUGGINGFACE_CONNECTION_ID,
      name: "Hugging Face"
    },
    {
      authorize: async () => {
        throw new HuggingFaceSignInRequiredError();
      }
    }
  );
  if (!host.metadata.has(connectionId)) {
    host.metadata.set(connectionId, {
      id: connectionId,
      label: "Hugging Face",
      connectedAt: Date.now()
    });
  }
  return connectionId;
}
async function listPapers(host, connectionId, uri) {
  const result = await host.multipass.tools.call(connectionId, "hf_fs", {
    operations: [{ cmd: "ls", args: [uri, "--limit", String(HUGGINGFACE_PAPERS_LIMIT)] }]
  });
  if (result.isError) {
    throw new Error("hf_fs returned an error result");
  }
  return readPaperFeed(result);
}
async function loadHuggingFacePapers(host) {
  try {
    const connectionId = await ensureHuggingFaceConnection(host);
    const daily = await listPapers(host, connectionId, "hf://papers/daily/latest");
    if (daily.explicitlyEmpty) {
      const trending = await listPapers(host, connectionId, "hf://papers/trending");
      const papers = trending.papers.slice(0, HUGGINGFACE_PAPERS_LIMIT);
      if (papers.length > 0) return { configured: true, papers, source: "trending" };
    }
    return { configured: true, papers: daily.papers.slice(0, HUGGINGFACE_PAPERS_LIMIT) };
  } catch {
    return {
      configured: true,
      papers: [],
      error: "Hugging Face MCP is unavailable right now. Try again in a moment."
    };
  }
}

// src/bluesky.ts
var BLUESKY_CONNECTION_ID = "bluesky";
var BLUESKY_MCP_URL = "https://bluesky.caseyjhand.com/mcp";
var BLUESKY_TRENDS_LIMIT = 10;
function resolveBlueskyMcpUrl(env) {
  const configured = env.BLUESKY_MCP_URL?.trim();
  return configured !== void 0 && configured.length > 0 ? configured : BLUESKY_MCP_URL;
}
async function ensureBlueskyConnection(host) {
  const existing = findConnection(host, BLUESKY_CONNECTION_ID);
  if (existing) return existing;
  const connectionId = await host.multipass.connect(
    {
      url: resolveBlueskyMcpUrl(host.env),
      id: BLUESKY_CONNECTION_ID,
      name: "Bluesky"
    },
    {
      authorize: async () => {
        throw new Error("The hosted Bluesky MCP server allows anonymous read access; no sign-in is needed.");
      }
    }
  );
  if (!host.metadata.has(connectionId)) {
    host.metadata.set(connectionId, {
      id: connectionId,
      label: BLUESKY_CONNECTION_ID,
      connectedAt: Date.now()
    });
  }
  return connectionId;
}
function normalizeTrend(item) {
  const title = typeof item.displayName === "string" ? item.displayName : typeof item.display_name === "string" ? item.display_name : typeof item.title === "string" ? item.title : typeof item.topic === "string" ? `#${item.topic}` : "";
  if (title.length === 0) return null;
  const link = typeof item.link === "string" ? item.link : typeof item.url === "string" ? item.url : typeof item.feedUri === "string" ? item.feedUri : "";
  const postCount = typeof item.postCount === "number" ? item.postCount : typeof item.post_count === "number" ? item.post_count : null;
  return { title, link, postCount };
}
async function loadBlueskyTrends(host, connectionId) {
  const result = await host.multipass.tools.call(connectionId, "bsky_get_trending", {
    limit: BLUESKY_TRENDS_LIMIT
  });
  if (result.isError) throw new Error("bsky_get_trending returned an error result");
  const structured = result.structuredContent;
  const items = Array.isArray(structured?.trends) ? structured.trends : (() => {
    const parsed = parseJson(resultText(result), "bsky_get_trending");
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.trends)) {
      return parsed.trends;
    }
    return [];
  })();
  const trends = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    const trend = normalizeTrend(item);
    if (trend) trends.push(trend);
  }
  return trends.slice(0, BLUESKY_TRENDS_LIMIT);
}
async function loadBlueskyHomeState(host) {
  try {
    const connectionId = await ensureBlueskyConnection(host);
    const trends = await loadBlueskyTrends(host, connectionId);
    return { configured: true, trends };
  } catch {
    return {
      configured: true,
      trends: [],
      error: "Bluesky is unavailable right now. Try again in a moment."
    };
  }
}

// src/hosted/stateless.ts
var deviceStartPath = "/api/user/github/device/start";
var devicePollPath = "/api/user/github/device/poll";
var githubReposPath = "/api/user/github/repos";
var stackOverflowSearchPath = "/api/user/stackoverflow/search";
var stackOverflowSignInStartPath = "/api/user/stackoverflow/signin/start";
var stackOverflowTokenPath = "/api/user/stackoverflow/token";
var papersPath = "/api/user/papers";
var blueskyPath = "/api/user/bluesky";
var appName = "MCP Multipass Web Sample (hosted user stateless)";
var publicStackOverflowError = "Stack Overflow is unavailable right now. Try again in a moment.";
var ProviderSignInRequiredError = class extends Error {
  constructor() {
    super("Provider sign-in required");
    this.name = "ProviderSignInRequiredError";
  }
};
var EphemeralVault = class extends TokenVault {
  _tokens;
  constructor(seed) {
    super({ key: Buffer.alloc(32) });
    this._tokens = new Map(Object.entries(seed));
  }
  async getTokens(connectionId) {
    const tokens = this._tokens.get(connectionId);
    return tokens === void 0 ? null : { ...tokens };
  }
  async setTokens(connectionId, tokens) {
    this._tokens.set(connectionId, { ...tokens });
  }
  async deleteTokens(connectionId) {
    this._tokens.delete(connectionId);
  }
  async listConnectionIds() {
    return [...this._tokens.keys()];
  }
  async refresh(connectionId, refresher) {
    const current = this._tokens.get(connectionId);
    if (current === void 0) throw new Error(`No tokens stored for connection ${connectionId}`);
    const next = await refresher(current);
    const merged = { ...current, ...next };
    if (next.refresh_token === void 0 && current.refresh_token !== void 0) {
      merged.refresh_token = current.refresh_token;
    }
    this._tokens.set(connectionId, merged);
    return merged;
  }
};
function response(status, body, extra) {
  const headers = new Headers(extra);
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers });
}
function isProviderAuthFailure(error) {
  if (error instanceof ProviderSignInRequiredError) return true;
  if (error instanceof Error && error.name === "AuthRequiredError") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\b401\b|unauthori[sz]ed|invalid_grant|invalid_token|re-?authori[sz]/i.test(message);
}
function requireBearer(request) {
  const header = request.headers.get("Authorization");
  if (header === null) return response(401, { error: "unauthorized" });
  const match = /^Bearer[ \t]+(\S+)$/i.exec(header.trim());
  if (match === null) return response(401, { error: "unauthorized" });
  return match[1];
}
async function readJsonObject(request) {
  const contentType = request.headers.get("Content-Type");
  if (contentType === null || contentType.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    return response(400, { error: "invalid_content_type" });
  }
  let parsed;
  try {
    parsed = JSON.parse(await request.text());
  } catch {
    return response(400, { error: "invalid_json" });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return response(400, { error: "invalid_request" });
  }
  return parsed;
}
async function postDeviceForm(fetchFn, url, form) {
  const result = await fetchFn(url, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams(form).toString()
  });
  const text = await result.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("GitHub device flow returned a non-JSON response");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("GitHub device flow returned an unexpected response");
  }
  return parsed;
}
function normalizeRepository(item) {
  const name = typeof item.full_name === "string" ? item.full_name : typeof item.name === "string" ? item.name : "";
  if (name.length === 0) return null;
  const url = typeof item.html_url === "string" ? item.html_url : "";
  const description = typeof item.description === "string" && item.description.length > 0 ? item.description : null;
  const pushedAt = typeof item.pushed_at === "string" ? item.pushed_at : null;
  const stars = typeof item.stargazers_count === "number" ? item.stargazers_count : null;
  return { name, url, description, pushedAt, stars };
}
function normalizePost(item) {
  const title = typeof item.title === "string" ? item.title : typeof item.title_html === "string" ? item.title_html : "";
  if (title.length === 0) return null;
  const url = typeof item.url === "string" ? item.url : typeof item.link === "string" ? item.link : typeof item.html_url === "string" ? item.html_url : typeof item.question_id === "number" ? `https://stackoverflow.com/questions/${item.question_id}` : "";
  const activityAt = typeof item.last_activity_date === "string" ? item.last_activity_date : typeof item.last_edit_date === "string" ? item.last_edit_date : typeof item.activity_date === "string" ? item.activity_date : null;
  const summary = typeof item.excerpt === "string" ? item.excerpt : typeof item.body_excerpt === "string" ? item.body_excerpt : typeof item.summary === "string" ? item.summary : "";
  return { title, url, activityAt, summary };
}
var StatelessMultipass = class extends Multipass {
  async _authorizeConnection() {
    throw new ProviderSignInRequiredError();
  }
};
function perRequestMultipass(env, fetchFn, connectionId, accessToken) {
  const vault = new EphemeralVault({ [connectionId]: { access_token: accessToken } });
  return new StatelessMultipass({
    appName,
    vault,
    env,
    fetchImpl: fetchFn,
    allowLoopback: true
  });
}
async function connectWithToken(multipass, targetUrl, connectionId) {
  return await multipass.connect(targetUrl, { connectionId });
}
function anonymousFeedHost(env, fetchFn) {
  const vault = new EphemeralVault({});
  const multipass = new StatelessMultipass({
    appName,
    vault,
    env,
    fetchImpl: fetchFn,
    allowLoopback: true
  });
  return {
    env,
    metadata: /* @__PURE__ */ new Map(),
    vault,
    multipass,
    githubFlows: /* @__PURE__ */ new Map(),
    _connect: async () => {
      throw new Error("The hosted user handler does not expose the interactive connect endpoint");
    }
  };
}
async function withAnonymousFeedHost(env, fetchFn, load) {
  const host = anonymousFeedHost(env, fetchFn);
  try {
    return await load(host);
  } finally {
    for (const connectionId of [...host.metadata.keys()]) {
      try {
        await host.multipass.disconnect(connectionId);
      } catch {
      }
    }
  }
}
async function loadPapers(env, fetchFn) {
  try {
    const state = await withAnonymousFeedHost(env, fetchFn, (host) => loadHuggingFacePapers(host));
    if (state.error !== void 0) return response(502, { error: "papers_unavailable" });
    const papers = state.papers.map((paper) => {
      const item = { title: paper.title, url: paper.url };
      if (paper.summary.length > 0) item.summary = paper.summary;
      return item;
    });
    return response(200, { papers });
  } catch {
    return response(502, { error: "papers_unavailable" });
  }
}
async function loadBlueskyTrends2(env, fetchFn) {
  try {
    const state = await withAnonymousFeedHost(env, fetchFn, (host) => loadBlueskyHomeState(host));
    if (state.error !== void 0) return response(502, { error: "bluesky_unavailable" });
    const trends = state.trends.map((trend) => {
      const item = { title: trend.title };
      if (trend.link.length > 0) item.link = trend.link;
      if (trend.postCount !== null) item.postCount = trend.postCount;
      return item;
    });
    return response(200, { trends });
  } catch {
    return response(502, { error: "bluesky_unavailable" });
  }
}
function createHostedStatelessUserHandler(options) {
  const configured = URL.parse(options.origin);
  if (configured?.protocol !== "https:" || configured.origin !== options.origin) {
    throw new Error("Expected a canonical HTTPS origin");
  }
  const origin = options.origin;
  const env = options.env ?? process.env;
  const fetchFn = options.fetch ?? fetch;
  async function startDeviceFlow() {
    try {
      const parsed = await postDeviceForm(fetchFn, resolveGithubDeviceCodeUrl(env), {
        client_id: resolveGithubClientId(env),
        scope: GITHUB_DEVICE_SCOPES.join(" ")
      });
      const deviceCode = typeof parsed.device_code === "string" ? parsed.device_code : "";
      const userCode = typeof parsed.user_code === "string" ? parsed.user_code : "";
      if (deviceCode.length === 0 || userCode.length === 0) {
        throw new Error("GitHub device flow response is missing device_code or user_code");
      }
      const verificationUri = typeof parsed.verification_uri === "string" && parsed.verification_uri.length > 0 ? parsed.verification_uri : GITHUB_DEVICE_VERIFICATION_URI;
      const interval = typeof parsed.interval === "number" && parsed.interval > 0 ? parsed.interval : 5;
      const expiresIn = typeof parsed.expires_in === "number" && parsed.expires_in > 0 ? parsed.expires_in : 900;
      return response(200, {
        device_code: deviceCode,
        user_code: userCode,
        verification_uri: verificationUri,
        interval,
        expires_in: expiresIn
      });
    } catch (error) {
      return response(502, { error: publicGithubError(error) });
    }
  }
  async function pollDeviceFlow(request) {
    const parsedBody = await readJsonObject(request);
    if (parsedBody instanceof Response) return parsedBody;
    const deviceCode = typeof parsedBody.device_code === "string" ? parsedBody.device_code : "";
    if (deviceCode.length === 0) return response(400, { error: "invalid_request" });
    const interval = typeof parsedBody.interval === "number" && parsedBody.interval > 0 ? parsedBody.interval : 5;
    let parsed;
    try {
      parsed = await postDeviceForm(fetchFn, resolveGithubDeviceTokenUrl(env), {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: deviceCode,
        client_id: resolveGithubClientId(env)
      });
    } catch (error) {
      return response(502, { error: publicGithubError(error) });
    }
    const errorCode = typeof parsed.error === "string" ? parsed.error : "";
    if (errorCode === "authorization_pending") {
      return response(200, { status: "pending", intervalSeconds: interval });
    }
    if (errorCode === "slow_down") {
      return response(200, { status: "pending", intervalSeconds: interval + 5 });
    }
    if (errorCode === "expired_token") return response(200, { status: "expired" });
    if (errorCode === "access_denied") return response(200, { status: "denied" });
    if (errorCode.length > 0) return response(200, { status: "error" });
    const accessToken = typeof parsed.access_token === "string" ? parsed.access_token : "";
    if (accessToken.length === 0) return response(200, { status: "error" });
    const tokenResult = { status: "success", access_token: accessToken };
    if (typeof parsed.token_type === "string") tokenResult.token_type = parsed.token_type;
    if (typeof parsed.refresh_token === "string") tokenResult.refresh_token = parsed.refresh_token;
    if (typeof parsed.scope === "string") tokenResult.scope = parsed.scope;
    if (typeof parsed.expires_in === "number") tokenResult.expires_in = parsed.expires_in;
    return response(200, tokenResult);
  }
  async function loadGithubRepos(token) {
    const multipass = perRequestMultipass(env, fetchFn, GITHUB_CONNECTION_ID, token);
    try {
      const connectionId = await connectWithToken(multipass, resolveGithubMcpUrl(env), GITHUB_CONNECTION_ID);
      const loginResult = await multipass.tools.call(connectionId, "get_me", {});
      const parsedLogin = parseJson(resultText(loginResult), "get_me");
      const login = typeof parsedLogin?.login === "string" ? parsedLogin.login : "";
      if (login.length === 0) throw new Error("get_me did not return a login");
      const repoResult = await multipass.tools.call(connectionId, "search_repositories", {
        query: `user:${login}`,
        sort: "updated",
        order: "desc",
        per_page: GITHUB_REPOS_LIMIT
      });
      const parsed = parseJson(resultText(repoResult), "search_repositories");
      const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : [];
      const repositories = [];
      for (const item of items) {
        if (typeof item !== "object" || item === null) continue;
        const repository = normalizeRepository(item);
        if (repository) repositories.push(repository);
      }
      return response(200, { login, repositories: repositories.slice(0, GITHUB_REPOS_LIMIT) });
    } catch (error) {
      if (isProviderAuthFailure(error)) return response(401, { error: "provider_unauthorized" });
      return response(502, { error: publicGithubError(error) });
    } finally {
      try {
        await multipass.disconnect(GITHUB_CONNECTION_ID);
      } catch {
      }
    }
  }
  async function searchStackOverflow(token, request) {
    const parsedBody = await readJsonObject(request);
    if (parsedBody instanceof Response) return parsedBody;
    const query = typeof parsedBody.query === "string" ? parsedBody.query : "";
    if (query.trim().length === 0) return response(400, { error: "invalid_request" });
    const multipass = perRequestMultipass(env, fetchFn, STACKOVERFLOW_CONNECTION_ID, token);
    try {
      const connectionId = await connectWithToken(
        multipass,
        resolveStackOverflowMcpUrl(env),
        STACKOVERFLOW_CONNECTION_ID
      );
      const tools = await multipass.tools.list(connectionId);
      const searchTool = tools.find((tool) => tool.name === "so_search") ?? tools.find((tool) => /search/i.test(tool.name) && /stack/i.test(tool.description ?? ""));
      if (!searchTool) throw new Error("Stack Overflow MCP server does not expose so_search");
      const properties = typeof searchTool.inputSchema === "object" && searchTool.inputSchema !== null ? searchTool.inputSchema.properties ?? {} : {};
      const args = {};
      if ("query" in properties) args.query = query;
      if ("sort" in properties) args.sort = "activity";
      if ("order" in properties) args.order = "desc";
      for (const key of ["limit", "pageSize", "per_page"]) {
        if (key in properties) args[key] = STACKOVERFLOW_POSTS_LIMIT;
      }
      const result = await multipass.tools.call(connectionId, searchTool.name, args);
      const parsed = parseJson(resultText(result), searchTool.name);
      const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : Array.isArray(parsed?.questions) ? parsed.questions : [];
      const posts = [];
      for (const item of items) {
        if (typeof item !== "object" || item === null) continue;
        const post = normalizePost(item);
        if (post) posts.push(post);
      }
      return response(200, { posts: posts.slice(0, STACKOVERFLOW_POSTS_LIMIT) });
    } catch (error) {
      if (isProviderAuthFailure(error)) return response(401, { error: "provider_unauthorized" });
      return response(502, { error: publicStackOverflowError });
    } finally {
      try {
        await multipass.disconnect(STACKOVERFLOW_CONNECTION_ID);
      } catch {
      }
    }
  }
  async function startStackOverflowSignIn() {
    let config;
    try {
      config = await resolveStackOverflowOAuthConfig(env, fetchFn);
    } catch {
      return response(503, { error: "stackoverflow_signin_unavailable" });
    }
    const request = createStackOverflowAuthorizationRequest(config, `${origin}/user.html`);
    return response(200, { ...request });
  }
  async function exchangeStackOverflowToken(request) {
    const parsedBody = await readJsonObject(request);
    if (parsedBody instanceof Response) return parsedBody;
    const code = typeof parsedBody.code === "string" ? parsedBody.code : "";
    const codeVerifier = typeof parsedBody.code_verifier === "string" ? parsedBody.code_verifier : "";
    const redirectUri = typeof parsedBody.redirect_uri === "string" ? parsedBody.redirect_uri : "";
    const state = parsedBody.state;
    if (code.length === 0 || codeVerifier.length === 0 || redirectUri.length === 0) {
      return response(400, { error: "invalid_request" });
    }
    if (redirectUri !== `${origin}/user.html`) {
      return response(400, { error: "invalid_request" });
    }
    if (state !== void 0 && (typeof state !== "string" || state.length === 0)) {
      return response(400, { error: "invalid_request" });
    }
    let config;
    try {
      config = await resolveStackOverflowOAuthConfig(env, fetchFn);
    } catch {
      return response(503, { error: "stackoverflow_signin_unavailable" });
    }
    let tokens;
    try {
      tokens = await exchangeStackOverflowCode(config, { code, redirectUri, codeVerifier }, fetchFn);
    } catch (error) {
      if (isStackOverflowProviderRejection(error)) return response(401, { error: "provider_unauthorized" });
      return response(502, { error: publicStackOverflowError });
    }
    const result = {
      access_token: tokens.access_token,
      token_type: tokens.token_type
    };
    if (typeof tokens.expires_in === "number") result.expires_in = tokens.expires_in;
    if (typeof tokens.refresh_token === "string") result.refresh_token = tokens.refresh_token;
    if (typeof tokens.scope === "string") result.scope = tokens.scope;
    return response(200, result);
  }
  return async (request) => {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || url.origin !== origin) {
      return response(403, { error: "forbidden" });
    }
    const path = url.pathname;
    let allowed = null;
    if (path === deviceStartPath || path === devicePollPath || path === stackOverflowSearchPath || path === stackOverflowSignInStartPath || path === stackOverflowTokenPath) {
      allowed = "POST";
    } else if (path === githubReposPath || path === papersPath || path === blueskyPath) {
      allowed = "GET";
    }
    if (allowed === null) return response(404, { error: "not_found" });
    if (request.method !== allowed) {
      return response(405, { error: "method_not_allowed" }, { Allow: allowed });
    }
    if (allowed === "POST" && request.headers.get("Origin") !== origin) {
      return response(403, { error: "forbidden" });
    }
    if (path === deviceStartPath) return await startDeviceFlow();
    if (path === devicePollPath) return await pollDeviceFlow(request);
    if (path === githubReposPath) {
      const token = requireBearer(request);
      if (token instanceof Response) return token;
      return await loadGithubRepos(token);
    }
    if (path === stackOverflowSearchPath) {
      const token = requireBearer(request);
      if (token instanceof Response) return token;
      return await searchStackOverflow(token, request);
    }
    if (path === stackOverflowSignInStartPath) return await startStackOverflowSignIn();
    if (path === stackOverflowTokenPath) return await exchangeStackOverflowToken(request);
    if (path === papersPath) return await loadPapers(env, fetchFn);
    if (path === blueskyPath) return await loadBlueskyTrends2(env, fetchFn);
    return response(404, { error: "not_found" });
  };
}

// src/vercel/entry.ts
function handlerForEnv(env) {
  const origin = env.HOSTED_USER_ORIGIN?.trim();
  if (origin === void 0 || origin.length === 0) {
    const headers = new Headers();
    headers.set("Cache-Control", "no-store");
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(JSON.stringify({ error: "server_not_configured" }), { status: 500, headers });
  }
  try {
    return createHostedStatelessUserHandler({ origin, env });
  } catch {
    const headers = new Headers();
    headers.set("Cache-Control", "no-store");
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(JSON.stringify({ error: "server_not_configured" }), { status: 500, headers });
  }
}
async function fetch2(request) {
  const handler = handlerForEnv(process.env);
  if (handler instanceof Response) return handler;
  return await handler(request);
}
var entry_default = { fetch: fetch2 };
export {
  entry_default as default,
  fetch2 as fetch
};
