import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { TokenVault } from "../../../../packages/token-vault/src/index.ts";
import type { StoredTokenSet, TokenVaultOptions } from "../../../../packages/token-vault/src/index.ts";
import { Multipass } from "../../../../packages/sdk-js/src/index.ts";
import type { ConnectOptions } from "../../../../packages/sdk-js/src/index.ts";
import type { BlogHost, GithubHomeState, StackOverflowHomeState } from "../blog.ts";
import {
  ensureGithubConnection,
  GITHUB_CONNECTION_ID,
  loadGithubHomeState,
  pollGithubDeviceFlow,
  publicGithubError,
  startGithubDeviceFlow,
} from "../github.ts";
import type { GithubDeviceFlowState, GithubDevicePollResult, RepositorySummary } from "../github.ts";
import {
  loadStackOverflowHomeState,
  resolveStackOverflowMcpUrl,
  STACKOVERFLOW_CONNECTION_ID,
} from "../stackoverflow.ts";
import type { StackOverflowPostSummary } from "../stackoverflow.ts";
import { createHostedSessionHandler, judgeSessionDigest } from "./session.ts";
import type { HostedSessionStore } from "./session.ts";

const sessionPath = "/api/judge/session";
const githubSigninPath = "/api/judge/github/signin";
const githubReposPath = "/api/judge/github/repos";
const stackOverflowSigninPath = "/api/judge/stackoverflow/signin";
const stackOverflowPostsPath = "/api/judge/stackoverflow/posts";
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const appName = "MCP Multipass Web Sample (hosted judge)";
const providers = [GITHUB_CONNECTION_ID, STACKOVERFLOW_CONNECTION_ID] as const;
const publicStackOverflowError = "Stack Overflow is unavailable right now. Try again in a moment.";

/**
 * Vault key holding one judge's tokens for one provider. Session digests and
 * connection ids never collide with the global connection ids, so a hosted
 * judge can never read or overwrite a local connection's tokens.
 */
export function judgeProviderScope(digest: string, connectionId: string): string {
  return `judge/${digest}/${connectionId}`;
}

export interface HostedJudgeOptions {
  origin: string;
  store: HostedSessionStore;
  env?: Record<string, string | undefined>;
  now?: () => number;
  vaultDir?: string;
}

/** TokenVault view that namespaces every connection id under one judge's scope. */
class JudgeScopedVault extends TokenVault {
  _judgeDigest: string;

  constructor(digest: string, options: TokenVaultOptions) {
    super(options);
    this._judgeDigest = digest;
  }

  override async setTokens(connectionId: string, tokens: StoredTokenSet): Promise<void> {
    await super.setTokens(judgeProviderScope(this._judgeDigest, connectionId), tokens);
  }

  override async getTokens(connectionId: string): Promise<StoredTokenSet | null> {
    return await super.getTokens(judgeProviderScope(this._judgeDigest, connectionId));
  }

  override async deleteTokens(connectionId: string): Promise<void> {
    await super.deleteTokens(judgeProviderScope(this._judgeDigest, connectionId));
  }

  override async refresh(
    connectionId: string,
    refresher: (current: StoredTokenSet) => Promise<StoredTokenSet>,
  ): Promise<StoredTokenSet> {
    return await super.refresh(judgeProviderScope(this._judgeDigest, connectionId), refresher);
  }
}

interface JudgeAttempt {
  id: string;
  status: "pending" | "connected" | "failed";
}

interface JudgeRecord {
  digest: string;
  revoked: boolean;
  metadata: Map<string, { id: string; label: string; connectedAt: number }>;
  githubFlows: Map<string, GithubDeviceFlowState>;
  vault: TokenVault;
  multipass: Multipass;
  attempts: Map<string, JudgeAttempt>;
  cache: { github?: RepositorySummary[]; stackoverflow?: StackOverflowPostSummary[] };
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

export function createHostedJudgeHandler(options: HostedJudgeOptions) {
  const nowFn = options.now ?? (() => Date.now());
  const sessionHandler = createHostedSessionHandler({
    origin: options.origin,
    store: options.store,
    now: nowFn,
  });
  const origin = options.origin;
  const env = options.env ?? process.env;
  const vaultDir = options.vaultDir ?? env.HOSTED_JUDGE_VAULT_DIR ?? join(homedir(), ".mcp-multipass", "web-sample-hosted");
  const vaultFiles: TokenVaultOptions = {
    keyFilePath: join(vaultDir, "vault.key"),
    vaultFilePath: join(vaultDir, "vault.json"),
  };
  const backingVault = new TokenVault(vaultFiles);
  const judges = new Map<string, JudgeRecord>();

  function recordFor(digest: string): JudgeRecord {
    const existing = judges.get(digest);
    if (existing) return existing;
    const vault = new JudgeScopedVault(digest, vaultFiles);
    const multipass = new Multipass({ appName, vault, env, allowLoopback: true });
    const record: JudgeRecord = {
      digest,
      revoked: false,
      metadata: new Map(),
      githubFlows: new Map(),
      vault,
      multipass,
      attempts: new Map(),
      cache: {},
    };
    judges.set(digest, record);
    return record;
  }

  function isActive(record: JudgeRecord): boolean {
    return !record.revoked && judges.get(record.digest) === record;
  }

  function hostView(record: JudgeRecord): BlogHost {
    return {
      env,
      metadata: record.metadata,
      vault: record.vault,
      multipass: record.multipass,
      githubFlows: record.githubFlows,
      _connect: async () => {
        throw new Error("The hosted judge handler does not expose the interactive connect endpoint");
      },
    };
  }

  async function disconnectAll(record: JudgeRecord): Promise<void> {
    for (const id of [...record.metadata.keys()]) {
      try {
        await record.multipass.disconnect(id);
      } catch {
        // Best effort: the judge's state is already gone.
      }
    }
    record.metadata.clear();
  }

  async function deleteScopedTokens(digest: string): Promise<void> {
    for (const provider of providers) {
      try {
        await backingVault.deleteTokens(judgeProviderScope(digest, provider));
      } catch {
        // Best effort: a missing entry or unreadable vault never restores a grant.
      }
    }
  }

  /** Drops every trace of one judge: session-keyed state plus its stored provider tokens. */
  async function clearJudge(digest: string): Promise<void> {
    const record = judges.get(digest);
    judges.delete(digest);
    if (record) {
      record.revoked = true;
      record.githubFlows.clear();
      record.attempts.clear();
      record.cache = {};
      await disconnectAll(record);
    }
    await deleteScopedTokens(digest);
  }

  /** Removes a grant that a provider operation obtained after its judge signed out. */
  async function revokeProviderGrant(record: JudgeRecord, connectionId: string): Promise<void> {
    try {
      await record.multipass.disconnect(connectionId);
    } catch {
      // Best effort: the connection may never have been established.
    }
    record.metadata.delete(connectionId);
    try {
      await backingVault.deleteTokens(judgeProviderScope(record.digest, connectionId));
    } catch {
      // Best effort: a failed delete must not surface the stale token.
    }
  }

  type Guard = { digest: string; record: JudgeRecord } | { response: Response };

  async function requireJudge(request: Request): Promise<Guard> {
    const digest = judgeSessionDigest(request);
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
      const digest = judgeSessionDigest(request);
      if (typeof digest === "string") {
        try {
          await clearJudge(digest);
        } catch {
          // Best effort: the session itself is already revoked.
        }
      }
    }
    return result;
  }

  async function startGithubSignIn(record: JudgeRecord): Promise<Response> {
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

  async function pollGithubSignIn(record: JudgeRecord, flowId: string): Promise<Response> {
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

  async function githubRepos(record: JudgeRecord): Promise<Response> {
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

  async function startStackOverflowSignIn(record: JudgeRecord): Promise<Response> {
    const attemptId = randomUUID();
    const attempt: JudgeAttempt = { id: attemptId, status: "pending" };
    record.attempts.set(attemptId, attempt);
    record.cache.stackoverflow = undefined;

    let settleAuthorize: ((authorizationUrl: string) => void) | null = null;
    const authorizeReady = new Promise<string>((resolve) => {
      settleAuthorize = resolve;
    });
    const connectOptions: ConnectOptions = {
      connectionId: STACKOVERFLOW_CONNECTION_ID,
      authorize: async (authorizationUrl: string) => {
        settleAuthorize?.(authorizationUrl);
      },
    };
    const clientId = env.STACKOVERFLOW_CLIENT_ID?.trim();
    if (clientId !== undefined && clientId.length > 0) {
      const clientSecret = env.STACKOVERFLOW_CLIENT_SECRET?.trim();
      connectOptions.client =
        clientSecret !== undefined && clientSecret.length > 0 ? { clientId, clientSecret } : { clientId };
    }

    const connectPromise = record.multipass
      .connect(resolveStackOverflowMcpUrl(env), connectOptions)
      .then(async (connectionId) => {
        if (!isActive(record)) {
          await revokeProviderGrant(record, STACKOVERFLOW_CONNECTION_ID);
          attempt.status = "failed";
          return connectionId;
        }
        if (!record.metadata.has(connectionId)) {
          record.metadata.set(connectionId, {
            id: connectionId,
            label: STACKOVERFLOW_CONNECTION_ID,
            connectedAt: Date.now(),
          });
        }
        record.cache.stackoverflow = undefined;
        attempt.status = "connected";
        return connectionId;
      })
      .catch(async (error: unknown) => {
        attempt.status = "failed";
        if (!isActive(record)) await revokeProviderGrant(record, STACKOVERFLOW_CONNECTION_ID);
        throw error;
      });
    // The connect may keep running after the response; never surface an unhandled rejection.
    void connectPromise.catch(() => undefined);

    const outcome = await Promise.race([
      connectPromise.then(
        (connectionId) => ({ kind: "connected" as const, connectionId }),
        (error: unknown) => ({ kind: "error" as const, error }),
      ),
      authorizeReady.then((authorizationUrl) => ({ kind: "authorization" as const, authorizationUrl })),
    ]);

    if (outcome.kind === "authorization") {
      return response(200, {
        status: "authorization_required",
        attemptId,
        authorizationUrl: outcome.authorizationUrl,
      });
    }
    if (outcome.kind === "error") {
      record.attempts.delete(attemptId);
      return response(502, { error: publicStackOverflowError });
    }
    return response(200, { status: "connected", attemptId });
  }

  function stackOverflowAttempt(record: JudgeRecord, attemptId: string): Response {
    if (!idPattern.test(attemptId)) return response(404, { error: "attempt_not_found" });
    const attempt = record.attempts.get(attemptId);
    if (!attempt) return response(404, { error: "attempt_not_found" });
    return response(200, { attemptId, status: attempt.status });
  }

  async function stackOverflowPosts(record: JudgeRecord): Promise<Response> {
    if (record.cache.stackoverflow !== undefined) {
      return response(200, { configured: true, connected: true, posts: record.cache.stackoverflow });
    }
    let state: StackOverflowHomeState;
    try {
      state = await loadStackOverflowHomeState(hostView(record));
    } catch {
      return response(502, { error: publicStackOverflowError });
    }
    if (!isActive(record)) return response(401, { error: "session_required" });
    if (state.connected) record.cache.stackoverflow = state.posts;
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
    const stackOverflowAttemptId = segmentAfter(stackOverflowSigninPath, path);

    let allowed: "GET" | "POST" | null = null;
    if (path === githubSigninPath || path === stackOverflowSigninPath || githubFlowId !== null) allowed = "POST";
    else if (path === githubReposPath || path === stackOverflowPostsPath || stackOverflowAttemptId !== null) allowed = "GET";
    if (allowed === null) return response(404, { error: "not_found" });
    if (request.method !== allowed) {
      return response(405, { error: "method_not_allowed" }, { Allow: allowed });
    }
    if (allowed === "POST" && request.headers.get("Origin") !== origin) {
      return response(403, { error: "forbidden" });
    }

    const guard = await requireJudge(request);
    if ("response" in guard) return guard.response;
    const record = guard.record;

    if (path === githubSigninPath) return await startGithubSignIn(record);
    if (githubFlowId !== null) return await pollGithubSignIn(record, githubFlowId);
    if (path === githubReposPath) return await githubRepos(record);
    if (path === stackOverflowSigninPath) return await startStackOverflowSignIn(record);
    if (stackOverflowAttemptId !== null) return stackOverflowAttempt(record, stackOverflowAttemptId);
    if (path === stackOverflowPostsPath) return await stackOverflowPosts(record);
    return response(404, { error: "not_found" });
  };
}
