import { TokenVault } from "../../../../packages/token-vault/src/index.ts";
import type { StoredTokenSet } from "../../../../packages/token-vault/src/index.ts";
import { Multipass } from "../../../../packages/sdk-js/src/index.ts";
import { parseJson, resultText } from "../blog.ts";
import {
  GITHUB_CONNECTION_ID,
  GITHUB_DEVICE_SCOPES,
  GITHUB_DEVICE_VERIFICATION_URI,
  GITHUB_REPOS_LIMIT,
  publicGithubError,
  resolveGithubClientId,
  resolveGithubDeviceCodeUrl,
  resolveGithubDeviceTokenUrl,
  resolveGithubMcpUrl,
} from "../github.ts";
import type { RepositorySummary } from "../github.ts";
import {
  resolveStackOverflowMcpUrl,
  STACKOVERFLOW_CONNECTION_ID,
  STACKOVERFLOW_POSTS_LIMIT,
} from "../stackoverflow.ts";
import type { StackOverflowPostSummary } from "../stackoverflow.ts";
import {
  createStackOverflowAuthorizationRequest,
  exchangeStackOverflowCode,
  isStackOverflowProviderRejection,
  resolveStackOverflowOAuthConfig,
} from "./stackoverflow-signin.ts";
import type { BlogHost } from "../blog.ts";
import { loadHuggingFacePapers } from "../huggingface.ts";
import { loadBlueskyHomeState } from "../bluesky.ts";

const deviceStartPath = "/api/user/github/device/start";
const devicePollPath = "/api/user/github/device/poll";
const githubReposPath = "/api/user/github/repos";
const stackOverflowSearchPath = "/api/user/stackoverflow/search";
const stackOverflowSignInStartPath = "/api/user/stackoverflow/signin/start";
const stackOverflowTokenPath = "/api/user/stackoverflow/token";
const papersPath = "/api/user/papers";
const blueskyPath = "/api/user/bluesky";
const appName = "MCP Multipass Web Sample (hosted user stateless)";
const publicStackOverflowError = "Stack Overflow is unavailable right now. Try again in a moment.";

export interface HostedStatelessUserOptions {
  origin: string;
  env?: Record<string, string | undefined>;
  now?: () => number;
  fetch?: typeof fetch;
}

class ProviderSignInRequiredError extends Error {
  constructor() {
    super("Provider sign-in required");
    this.name = "ProviderSignInRequiredError";
  }
}

/** Per-request vault: holds one provider token in memory and never touches disk. */
class EphemeralVault extends TokenVault {
  _tokens: Map<string, StoredTokenSet>;

  constructor(seed: Record<string, StoredTokenSet>) {
    super({ key: Buffer.alloc(32) });
    this._tokens = new Map(Object.entries(seed));
  }

  override async getTokens(connectionId: string): Promise<StoredTokenSet | null> {
    const tokens = this._tokens.get(connectionId);
    return tokens === undefined ? null : { ...tokens };
  }

  override async setTokens(connectionId: string, tokens: StoredTokenSet): Promise<void> {
    this._tokens.set(connectionId, { ...tokens });
  }

  override async deleteTokens(connectionId: string): Promise<void> {
    this._tokens.delete(connectionId);
  }

  override async listConnectionIds(): Promise<string[]> {
    return [...this._tokens.keys()];
  }

  override async refresh(
    connectionId: string,
    refresher: (current: StoredTokenSet) => Promise<StoredTokenSet>,
  ): Promise<StoredTokenSet> {
    const current = this._tokens.get(connectionId);
    if (current === undefined) throw new Error(`No tokens stored for connection ${connectionId}`);
    const next = await refresher(current);
    const merged: StoredTokenSet = { ...current, ...next };
    if (next.refresh_token === undefined && current.refresh_token !== undefined) {
      merged.refresh_token = current.refresh_token;
    }
    this._tokens.set(connectionId, merged);
    return merged;
  }
}

function response(status: number, body: Record<string, unknown>, extra?: HeadersInit): Response {
  const headers = new Headers(extra);
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers });
}

function isProviderAuthFailure(error: unknown): boolean {
  if (error instanceof ProviderSignInRequiredError) return true;
  if (error instanceof Error && error.name === "AuthRequiredError") return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\b401\b|unauthori[sz]ed|invalid_grant|invalid_token|re-?authori[sz]/i.test(message);
}

function requireBearer(request: Request): string | Response {
  const header = request.headers.get("Authorization");
  if (header === null) return response(401, { error: "unauthorized" });
  const match = /^Bearer[ \t]+(\S+)$/i.exec(header.trim());
  if (match === null) return response(401, { error: "unauthorized" });
  return match[1];
}

async function readJsonObject(request: Request): Promise<Record<string, unknown> | Response> {
  const contentType = request.headers.get("Content-Type");
  if (contentType === null || contentType.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    return response(400, { error: "invalid_content_type" });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await request.text());
  } catch {
    return response(400, { error: "invalid_json" });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return response(400, { error: "invalid_request" });
  }
  return parsed as Record<string, unknown>;
}

async function postDeviceForm(
  fetchFn: typeof fetch,
  url: string,
  form: Record<string, string>,
): Promise<Record<string, unknown>> {
  const result = await fetchFn(url, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(form).toString(),
  });
  const text = await result.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("GitHub device flow returned a non-JSON response");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("GitHub device flow returned an unexpected response");
  }
  return parsed as Record<string, unknown>;
}

function normalizeRepository(item: Record<string, unknown>): RepositorySummary | null {
  const name = typeof item.full_name === "string" ? item.full_name : typeof item.name === "string" ? item.name : "";
  if (name.length === 0) return null;
  const url = typeof item.html_url === "string" ? item.html_url : "";
  const description = typeof item.description === "string" && item.description.length > 0 ? item.description : null;
  const pushedAt = typeof item.pushed_at === "string" ? item.pushed_at : null;
  const stars = typeof item.stargazers_count === "number" ? item.stargazers_count : null;
  return { name, url, description, pushedAt, stars };
}

function normalizePost(item: Record<string, unknown>): StackOverflowPostSummary | null {
  const title =
    typeof item.title === "string" ? item.title : typeof item.title_html === "string" ? item.title_html : "";
  if (title.length === 0) return null;
  const url =
    typeof item.url === "string"
      ? item.url
      : typeof item.link === "string"
        ? item.link
        : typeof item.html_url === "string"
          ? item.html_url
          : typeof item.question_id === "number"
            ? `https://stackoverflow.com/questions/${item.question_id}`
            : "";
  const activityAt =
    typeof item.last_activity_date === "string"
      ? item.last_activity_date
      : typeof item.last_edit_date === "string"
        ? item.last_edit_date
        : typeof item.activity_date === "string"
          ? item.activity_date
          : null;
  const summary =
    typeof item.excerpt === "string"
      ? item.excerpt
      : typeof item.body_excerpt === "string"
        ? item.body_excerpt
        : typeof item.summary === "string"
          ? item.summary
          : "";
  return { title, url, activityAt, summary };
}

/** Per-request Multipass: a rejected bearer token never starts an OAuth or registration flow. */
class StatelessMultipass extends Multipass {
  override async _authorizeConnection(): Promise<never> {
    throw new ProviderSignInRequiredError();
  }
}

function perRequestMultipass(
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
  connectionId: string,
  accessToken: string,
): Multipass {
  const vault = new EphemeralVault({ [connectionId]: { access_token: accessToken } });
  return new StatelessMultipass({
    appName,
    vault,
    env,
    fetchImpl: fetchFn,
    allowLoopback: true,
  });
}

async function connectWithToken(
  multipass: Multipass,
  targetUrl: string,
  connectionId: string,
): Promise<string> {
  return await multipass.connect(targetUrl, { connectionId });
}

/**
 * A per-request anonymous BlogHost for the public feeds (Hugging Face papers,
 * Bluesky trends): no tokens are seeded, so a provider that demands
 * authorization fails the load instead of ever starting an interactive flow.
 */
function anonymousFeedHost(
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
): BlogHost {
  const vault = new EphemeralVault({});
  const multipass = new StatelessMultipass({
    appName,
    vault,
    env,
    fetchImpl: fetchFn,
    allowLoopback: true,
  });
  return {
    env,
    metadata: new Map(),
    vault,
    multipass,
    githubFlows: new Map(),
    _connect: async () => {
      throw new Error("The hosted user handler does not expose the interactive connect endpoint");
    },
  };
}

/** Runs a public feed load on a fresh anonymous host and disconnects it after. */
async function withAnonymousFeedHost<T>(
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
  load: (host: BlogHost) => Promise<T>,
): Promise<T> {
  const host = anonymousFeedHost(env, fetchFn);
  try {
    return await load(host);
  } finally {
    for (const connectionId of [...host.metadata.keys()]) {
      try {
        await host.multipass.disconnect(connectionId);
      } catch {
        // The per-request connection is discarded either way.
      }
    }
  }
}

async function loadPapers(env: Record<string, string | undefined>, fetchFn: typeof fetch): Promise<Response> {
  try {
    const state = await withAnonymousFeedHost(env, fetchFn, (host) => loadHuggingFacePapers(host));
    if (state.error !== undefined) return response(502, { error: "papers_unavailable" });
    const papers = state.papers.map((paper) => {
      const item: Record<string, unknown> = { title: paper.title, url: paper.url };
      if (paper.summary.length > 0) item.summary = paper.summary;
      return item;
    });
    return response(200, { papers });
  } catch {
    return response(502, { error: "papers_unavailable" });
  }
}

async function loadBlueskyTrends(
  env: Record<string, string | undefined>,
  fetchFn: typeof fetch,
): Promise<Response> {
  try {
    const state = await withAnonymousFeedHost(env, fetchFn, (host) => loadBlueskyHomeState(host));
    if (state.error !== undefined) return response(502, { error: "bluesky_unavailable" });
    const trends = state.trends.map((trend) => {
      const item: Record<string, unknown> = { title: trend.title };
      if (trend.link.length > 0) item.link = trend.link;
      if (trend.postCount !== null) item.postCount = trend.postCount;
      return item;
    });
    return response(200, { trends });
  } catch {
    return response(502, { error: "bluesky_unavailable" });
  }
}

export function createHostedStatelessUserHandler(options: HostedStatelessUserOptions) {
  const configured = URL.parse(options.origin);
  if (configured?.protocol !== "https:" || configured.origin !== options.origin) {
    throw new Error("Expected a canonical HTTPS origin");
  }
  const origin = options.origin;
  const env = options.env ?? process.env;
  const fetchFn = options.fetch ?? fetch;

  async function startDeviceFlow(): Promise<Response> {
    try {
      const parsed = await postDeviceForm(fetchFn, resolveGithubDeviceCodeUrl(env), {
        client_id: resolveGithubClientId(env),
        scope: GITHUB_DEVICE_SCOPES.join(" "),
      });
      const deviceCode = typeof parsed.device_code === "string" ? parsed.device_code : "";
      const userCode = typeof parsed.user_code === "string" ? parsed.user_code : "";
      if (deviceCode.length === 0 || userCode.length === 0) {
        throw new Error("GitHub device flow response is missing device_code or user_code");
      }
      const verificationUri =
        typeof parsed.verification_uri === "string" && parsed.verification_uri.length > 0
          ? parsed.verification_uri
          : GITHUB_DEVICE_VERIFICATION_URI;
      const interval = typeof parsed.interval === "number" && parsed.interval > 0 ? parsed.interval : 5;
      const expiresIn = typeof parsed.expires_in === "number" && parsed.expires_in > 0 ? parsed.expires_in : 900;
      return response(200, {
        device_code: deviceCode,
        user_code: userCode,
        verification_uri: verificationUri,
        interval,
        expires_in: expiresIn,
      });
    } catch (error) {
      return response(502, { error: publicGithubError(error) });
    }
  }

  async function pollDeviceFlow(request: Request): Promise<Response> {
    const parsedBody = await readJsonObject(request);
    if (parsedBody instanceof Response) return parsedBody;
    const deviceCode = typeof parsedBody.device_code === "string" ? parsedBody.device_code : "";
    if (deviceCode.length === 0) return response(400, { error: "invalid_request" });
    const interval =
      typeof parsedBody.interval === "number" && parsedBody.interval > 0 ? parsedBody.interval : 5;
    let parsed: Record<string, unknown>;
    try {
      parsed = await postDeviceForm(fetchFn, resolveGithubDeviceTokenUrl(env), {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: deviceCode,
        client_id: resolveGithubClientId(env),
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
    const tokenResult: Record<string, unknown> = { status: "success", access_token: accessToken };
    if (typeof parsed.token_type === "string") tokenResult.token_type = parsed.token_type;
    if (typeof parsed.refresh_token === "string") tokenResult.refresh_token = parsed.refresh_token;
    if (typeof parsed.scope === "string") tokenResult.scope = parsed.scope;
    if (typeof parsed.expires_in === "number") tokenResult.expires_in = parsed.expires_in;
    return response(200, tokenResult);
  }

  async function loadGithubRepos(token: string): Promise<Response> {
    const multipass = perRequestMultipass(env, fetchFn, GITHUB_CONNECTION_ID, token);
    try {
      const connectionId = await connectWithToken(multipass, resolveGithubMcpUrl(env), GITHUB_CONNECTION_ID);
      const loginResult = await multipass.tools.call(connectionId, "get_me", {});
      const parsedLogin = parseJson(resultText(loginResult), "get_me") as Record<string, unknown> | null;
      const login = typeof parsedLogin?.login === "string" ? parsedLogin.login : "";
      if (login.length === 0) throw new Error("get_me did not return a login");
      const repoResult = await multipass.tools.call(connectionId, "search_repositories", {
        query: `user:${login}`,
        sort: "updated",
        order: "desc",
        per_page: GITHUB_REPOS_LIMIT,
      });
      const parsed = parseJson(resultText(repoResult), "search_repositories") as
        | Record<string, unknown>
        | unknown[]
        | null;
      const items = Array.isArray(parsed)
        ? parsed
        : Array.isArray((parsed as Record<string, unknown> | null)?.items)
          ? ((parsed as Record<string, unknown>).items as unknown[])
          : [];
      const repositories: RepositorySummary[] = [];
      for (const item of items) {
        if (typeof item !== "object" || item === null) continue;
        const repository = normalizeRepository(item as Record<string, unknown>);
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
        // The per-request connection is discarded either way.
      }
    }
  }

  async function searchStackOverflow(token: string, request: Request): Promise<Response> {
    const parsedBody = await readJsonObject(request);
    if (parsedBody instanceof Response) return parsedBody;
    const query = typeof parsedBody.query === "string" ? parsedBody.query : "";
    if (query.trim().length === 0) return response(400, { error: "invalid_request" });
    const multipass = perRequestMultipass(env, fetchFn, STACKOVERFLOW_CONNECTION_ID, token);
    try {
      const connectionId = await connectWithToken(
        multipass,
        resolveStackOverflowMcpUrl(env),
        STACKOVERFLOW_CONNECTION_ID,
      );
      const tools = await multipass.tools.list(connectionId);
      const searchTool =
        tools.find((tool) => tool.name === "so_search") ??
        tools.find((tool) => /search/i.test(tool.name) && /stack/i.test(tool.description ?? ""));
      if (!searchTool) throw new Error("Stack Overflow MCP server does not expose so_search");
      const properties =
        typeof searchTool.inputSchema === "object" && searchTool.inputSchema !== null
          ? ((searchTool.inputSchema.properties as Record<string, unknown> | undefined) ?? {})
          : {};
      const args: Record<string, unknown> = {};
      if ("query" in properties) args.query = query;
      if ("sort" in properties) args.sort = "activity";
      if ("order" in properties) args.order = "desc";
      for (const key of ["limit", "pageSize", "per_page"]) {
        if (key in properties) args[key] = STACKOVERFLOW_POSTS_LIMIT;
      }
      const result = await multipass.tools.call(connectionId, searchTool.name, args);
      const parsed = parseJson(resultText(result), searchTool.name) as
        | Record<string, unknown>
        | unknown[]
        | null;
      const items = Array.isArray(parsed)
        ? parsed
        : Array.isArray((parsed as Record<string, unknown> | null)?.items)
          ? ((parsed as Record<string, unknown>).items as unknown[])
          : Array.isArray((parsed as Record<string, unknown> | null)?.questions)
            ? ((parsed as Record<string, unknown>).questions as unknown[])
            : [];
      const posts: StackOverflowPostSummary[] = [];
      for (const item of items) {
        if (typeof item !== "object" || item === null) continue;
        const post = normalizePost(item as Record<string, unknown>);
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
        // The per-request connection is discarded either way.
      }
    }
  }

  async function startStackOverflowSignIn(): Promise<Response> {
    let config;
    try {
      config = await resolveStackOverflowOAuthConfig(env, fetchFn);
    } catch {
      return response(503, { error: "stackoverflow_signin_unavailable" });
    }
    const request = createStackOverflowAuthorizationRequest(config, `${origin}/user.html`);
    return response(200, { ...request });
  }

  async function exchangeStackOverflowToken(request: Request): Promise<Response> {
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
    if (state !== undefined && (typeof state !== "string" || state.length === 0)) {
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
    const result: Record<string, unknown> = {
      access_token: tokens.access_token,
      token_type: tokens.token_type,
    };
    if (typeof tokens.expires_in === "number") result.expires_in = tokens.expires_in;
    if (typeof tokens.refresh_token === "string") result.refresh_token = tokens.refresh_token;
    if (typeof tokens.scope === "string") result.scope = tokens.scope;
    return response(200, result);
  }

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || url.origin !== origin) {
      return response(403, { error: "forbidden" });
    }
    const path = url.pathname;
    let allowed: "GET" | "POST" | null = null;
    if (
      path === deviceStartPath ||
      path === devicePollPath ||
      path === stackOverflowSearchPath ||
      path === stackOverflowSignInStartPath ||
      path === stackOverflowTokenPath
    ) {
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
    if (path === blueskyPath) return await loadBlueskyTrends(env, fetchFn);
    return response(404, { error: "not_found" });
  };
}
