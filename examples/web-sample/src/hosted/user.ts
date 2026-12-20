import { homedir } from "node:os";
import { join } from "node:path";
import { TokenVault } from "../../../../packages/token-vault/src/index.ts";
import type { StoredTokenSet, TokenVaultOptions } from "../../../../packages/token-vault/src/index.ts";
import { Multipass } from "../../../../packages/sdk-js/src/index.ts";
import type { BlogHost, GithubHomeState } from "../blog.ts";
import {
  ensureGithubConnection,
  GITHUB_CONNECTION_ID,
  loadGithubHomeState,
  pollGithubDeviceFlow,
  publicGithubError,
  startGithubDeviceFlow,
} from "../github.ts";
import type { GithubDeviceFlowState, GithubDevicePollResult, RepositorySummary } from "../github.ts";
import { createHostedSessionHandler, userSessionDigest } from "./session.ts";
import type { HostedSessionStore } from "./session.ts";

const sessionPath = "/api/user/session";
const githubSigninPath = "/api/user/github/signin";
const githubReposPath = "/api/user/github/repos";
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const appName = "MCP Multipass Web Sample (hosted user)";
const providers = [GITHUB_CONNECTION_ID] as const;

/**
 * Vault key holding one user's tokens for one provider. Session digests and
 * connection ids never collide with the global connection ids, so a hosted
 * user can never read or overwrite a local connection's tokens.
 */
export function userProviderScope(digest: string, connectionId: string): string {
  return `user/${digest}/${connectionId}`;
}

export interface HostedUserOptions {
  origin: string;
  store: HostedSessionStore;
  env?: Record<string, string | undefined>;
  now?: () => number;
  vaultDir?: string;
}

/** TokenVault view that namespaces every connection id under one user's scope. */
class UserScopedVault extends TokenVault {
  _userDigest: string;

  constructor(digest: string, options: TokenVaultOptions) {
    super(options);
    this._userDigest = digest;
  }

  override async setTokens(connectionId: string, tokens: StoredTokenSet): Promise<void> {
    await super.setTokens(userProviderScope(this._userDigest, connectionId), tokens);
  }

  override async getTokens(connectionId: string): Promise<StoredTokenSet | null> {
    return await super.getTokens(userProviderScope(this._userDigest, connectionId));
  }

  override async deleteTokens(connectionId: string): Promise<void> {
    await super.deleteTokens(userProviderScope(this._userDigest, connectionId));
  }

  override async refresh(
    connectionId: string,
    refresher: (current: StoredTokenSet) => Promise<StoredTokenSet>,
  ): Promise<StoredTokenSet> {
    return await super.refresh(userProviderScope(this._userDigest, connectionId), refresher);
  }
}

interface UserRecord {
  digest: string;
  revoked: boolean;
  metadata: Map<string, { id: string; label: string; connectedAt: number }>;
  githubFlows: Map<string, GithubDeviceFlowState>;
  vault: TokenVault;
  multipass: Multipass;
  cache: { github?: RepositorySummary[] };
}

function response(status: number, body: Record<string, unknown>, extra?: HeadersInit): Response {
  const headers = new Headers(extra);
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers });
}

/** Returns the path segment after `prefix/`, or null when the path does not match. */
function segmentAfter(prefix: string, path: string): string | null {
  if (!path.startsWith(`${prefix}/`)) return null;
  const raw = path.slice(prefix.length + 1);
  if (raw.length === 0 || raw.includes("/")) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return "";
  }
}

export function createHostedUserHandler(options: HostedUserOptions) {
  const nowFn = options.now ?? (() => Date.now());
  const sessionHandler = createHostedSessionHandler({
    origin: options.origin,
    store: options.store,
    now: nowFn,
  });
  const origin = options.origin;
  const env = options.env ?? process.env;
  const vaultDir = options.vaultDir ?? env.HOSTED_USER_VAULT_DIR ?? join(homedir(), ".mcp-multipass", "web-sample-hosted");
  const vaultFiles: TokenVaultOptions = {
    keyFilePath: join(vaultDir, "vault.key"),
    vaultFilePath: join(vaultDir, "vault.json"),
  };
  const backingVault = new TokenVault(vaultFiles);
  const users = new Map<string, UserRecord>();

  function recordFor(digest: string): UserRecord {
    const existing = users.get(digest);
    if (existing) return existing;
    const vault = new UserScopedVault(digest, vaultFiles);
    const multipass = new Multipass({ appName, vault, env, allowLoopback: true });
    const record: UserRecord = {
      digest,
      revoked: false,
      metadata: new Map(),
      githubFlows: new Map(),
      vault,
      multipass,
      cache: {},
    };
    users.set(digest, record);
    return record;
  }

  function isActive(record: UserRecord): boolean {
    return !record.revoked && users.get(record.digest) === record;
  }

  function hostView(record: UserRecord): BlogHost {
    return {
      env,
      metadata: record.metadata,
      vault: record.vault,
      multipass: record.multipass,
      githubFlows: record.githubFlows,
      _connect: async () => {
        throw new Error("The hosted user handler does not expose the interactive connect endpoint");
      },
    };
  }

  async function disconnectAll(record: UserRecord): Promise<void> {
    for (const id of [...record.metadata.keys()]) {
      try {
        await record.multipass.disconnect(id);
      } catch {
        // Best effort: the user's state is already gone.
      }
    }
    record.metadata.clear();
  }

  async function deleteScopedTokens(digest: string): Promise<void> {
    for (const provider of providers) {
      try {
        await backingVault.deleteTokens(userProviderScope(digest, provider));
      } catch {
        // Best effort: a missing entry or unreadable vault never restores a grant.
      }
    }
  }

  /** Drops every trace of one user: session-keyed state plus its stored provider tokens. */
  async function clearUser(digest: string): Promise<void> {
    const record = users.get(digest);
    users.delete(digest);
    if (record) {
      record.revoked = true;
      record.githubFlows.clear();
      record.cache = {};
      await disconnectAll(record);
    }
    await deleteScopedTokens(digest);
  }

  /** Removes a grant that a provider operation obtained after its user signed out. */
  async function revokeProviderGrant(record: UserRecord, connectionId: string): Promise<void> {
    try {
      await record.multipass.disconnect(connectionId);
    } catch {
      // Best effort: the connection may never have been established.
    }
    record.metadata.delete(connectionId);
    try {
      await backingVault.deleteTokens(userProviderScope(record.digest, connectionId));
    } catch {
      // Best effort: a failed delete must not surface the stale token.
    }
  }

  type Guard = { digest: string; record: UserRecord } | { response: Response };

  async function requireUser(request: Request): Promise<Guard> {
    const digest = userSessionDigest(request);
    if (digest === null) return { response: response(400, { error: "invalid_cookie" }) };
    if (digest === undefined) return { response: response(401, { error: "session_required" }) };
    let expiresAt: number | undefined;
    try {
      expiresAt = await options.store.lookup(digest);
    } catch {
      return { response: response(503, { error: "session_unavailable" }) };
    }
    if (expiresAt === undefined || nowFn() >= expiresAt) {
      return { response: response(401, { error: "session_required" }) };
    }
    return { digest, record: recordFor(digest) };
  }

  async function handleSession(request: Request): Promise<Response> {
    const result = await sessionHandler(request);
    if (request.method === "DELETE" && result.status === 200) {
      const digest = userSessionDigest(request);
      if (typeof digest === "string") {
        try {
          await clearUser(digest);
        } catch {
          // Best effort: the session itself is already revoked.
        }
      }
    }
    return result;
  }

  async function startGithubSignIn(record: UserRecord): Promise<Response> {
    try {
      const flow = await startGithubDeviceFlow(hostView(record));
      return response(200, {
        flowId: flow.id,
        userCode: flow.userCode,
        verificationUri: flow.verificationUri,
        intervalSeconds: flow.intervalSeconds,
      });
    } catch (error) {
      return response(502, { error: publicGithubError(error) });
    }
  }

  async function pollGithubSignIn(record: UserRecord, flowId: string): Promise<Response> {
    if (!idPattern.test(flowId)) return response(404, { error: "flow_not_found" });
    const flow = record.githubFlows.get(flowId);
    if (!flow) return response(404, { error: "flow_not_found" });
    let result: GithubDevicePollResult;
    try {
      result = await pollGithubDeviceFlow(hostView(record), flow);
    } catch (error) {
      return response(502, { error: publicGithubError(error) });
    }
    if (!isActive(record)) {
      await revokeProviderGrant(record, GITHUB_CONNECTION_ID);
      return response(401, { error: "session_required" });
    }
    if (result.status === "success") {
      record.cache.github = undefined;
      try {
        await ensureGithubConnection(hostView(record));
      } catch {
        // The next repositories load reconnects from the stored token if possible.
      }
    }
    return response(200, result.status === "pending" ? { status: "pending", intervalSeconds: result.intervalSeconds } : { status: result.status });
  }

  async function githubRepos(record: UserRecord): Promise<Response> {
    if (record.cache.github !== undefined) {
      return response(200, { connected: true, repositories: record.cache.github });
    }
    let state: GithubHomeState;
    try {
      state = await loadGithubHomeState(hostView(record));
    } catch (error) {
      return response(502, { error: publicGithubError(error) });
    }
    if (!isActive(record)) return response(401, { error: "session_required" });
    if (state.connected) record.cache.github = state.repositories;
    return response(200, { ...state });
  }

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || url.origin !== origin) {
      return response(403, { error: "forbidden" });
    }
    const path = url.pathname;
    if (path === sessionPath) return await handleSession(request);

    const githubFlowId = segmentAfter(githubSigninPath, path);

    let allowed: "GET" | "POST" | null = null;
    if (path === githubSigninPath || githubFlowId !== null) allowed = "POST";
    else if (path === githubReposPath) allowed = "GET";
    if (allowed === null) return response(404, { error: "not_found" });
    if (request.method !== allowed) {
      return response(405, { error: "method_not_allowed" }, { Allow: allowed });
    }
    if (allowed === "POST" && request.headers.get("Origin") !== origin) {
      return response(403, { error: "forbidden" });
    }

    const guard = await requireUser(request);
    if ("response" in guard) return guard.response;
    const record = guard.record;

    if (path === githubSigninPath) return await startGithubSignIn(record);
    if (githubFlowId !== null) return await pollGithubSignIn(record, githubFlowId);
    if (path === githubReposPath) return await githubRepos(record);
    return response(404, { error: "not_found" });
  };
}
