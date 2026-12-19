import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Multipass } from "../../../packages/sdk-js/src/index.ts";
import type { ConnectOptions, MultipassOptions } from "../../../packages/sdk-js/src/index.ts";
import { TokenVault } from "../../../packages/token-vault/src/index.ts";
import type { StoredTokenSet } from "../../../packages/token-vault/src/index.ts";
import {
  FeedbackNotConnectedError,
  loadBlogPost,
  loadBlogPosts,
  renderErrorPage,
  renderFeedbackPage,
  renderGithubDeviceErrorPage,
  renderGithubDevicePage,
  renderHomePage,
  renderMailPage,
  renderMastodonPostPage,
  renderNotFoundPage,
  renderPostPage,
  submitFeedback,
} from "./blog.ts";
import { embeddedAssets } from "./embedded-assets.ts";
import {
  ensureGmailConnection,
  isGmailAuthFailure,
  isGmailConfigured,
  loadGmailMessage,
  publicGmailError,
} from "./gmail.ts";
import {
  ensureMastodonConnection,
  fetchMastodonOauthClient,
  isMastodonAuthFailure,
  loadMastodonPost,
  mastodonCallbackUrl,
  publicMastodonError,
  MASTODON_CONNECTION_ID,
} from "./mastodon.ts";
import { resolveMastodonMcpUrl } from "./mastodon-mcp.ts";
import { isLocalServersEnabled, resolveLocalMcpUrl } from "./local-mcp.ts";
import {
  HUGGINGFACE_CONNECTION_ID,
  loadHuggingFacePapers,
  resolveHuggingFaceMcpUrl,
} from "./huggingface.ts";
import {
  ensureGithubConnection,
  loadGithubHomeState,
  pollGithubDeviceFlow,
  publicGithubError,
  startGithubDeviceFlow,
  GITHUB_CONNECTION_ID,
} from "./github.ts";
import type { GithubDeviceFlowState } from "./github.ts";
import { loadBlueskyHomeState, resolveBlueskyMcpUrl, BLUESKY_CONNECTION_ID } from "./bluesky.ts";
import {
  loadStackOverflowHomeState,
  resolveStackOverflowMcpUrl,
  STACKOVERFLOW_CONNECTION_ID,
} from "./stackoverflow.ts";
import { resolveNotionMcpUrl, NOTION_CONNECTION_ID } from "./notion.ts";

export interface WebSampleOptions {
  env?: Record<string, string | undefined>;
  vaultDir?: string;
  callbackUrl?: string;
  publicDir?: string;
}

interface ConnectionMetadata {
  id: string;
  label: string;
  connectedAt: number;
}

interface AuthorizationAttempt {
  id: string;
  status: "pending" | "connected" | "failed";
  authorizationUrl?: string;
  connectionId?: string;
  error?: string;
}

interface TokenStatus {
  stored: boolean;
  refreshable: boolean;
  expiresAt: number | null;
}

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
  }
}

const MAX_BODY_BYTES = 128 * 1024;
const STATIC_FILES: Record<string, { file: string; contentType: string }> = {
  "/integrations": { file: "index.html", contentType: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", contentType: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", contentType: "text/javascript; charset=utf-8" },
  "/styles.css": { file: "styles.css", contentType: "text/css; charset=utf-8" },
  "/icon.png": { file: "icon.png", contentType: "image/png" },
};

function jsonResponse(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function htmlResponse(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(html),
    "cache-control": "no-store",
  });
  res.end(html);
}

async function readRawBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_BODY_BYTES) {
      throw new HttpError(413, "Request body too large");
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readRawBody(req);
  if (raw.length === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Request body must be valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, "Request body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

async function readFormOrJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const raw = await readRawBody(req);
    const params = new URLSearchParams(raw);
    const result: Record<string, unknown> = {};
    for (const [key, value] of params) result[key] = value;
    return result;
  }
  return await readJsonBody(req);
}

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new HttpError(400, `Missing required field: ${field}`);
  }
  return value.trim();
}

function buildClient(body: Record<string, unknown>): { clientId: string; clientSecret?: string } | undefined {
  if (typeof body.clientId !== "string" || body.clientId.trim().length === 0) return undefined;
  const client: { clientId: string; clientSecret?: string } = { clientId: body.clientId.trim() };
  if (typeof body.clientSecret === "string" && body.clientSecret.length > 0) {
    client.clientSecret = body.clientSecret;
  }
  return client;
}

function buildTarget(body: Record<string, unknown>): string | Record<string, unknown> {
  const profile = typeof body.profile === "string" ? body.profile.trim() : "";
  const url = typeof body.url === "string" ? body.url.trim() : "";
  if (profile.length > 0 && url.length > 0) {
    throw new HttpError(400, "Provide either profile or url, not both");
  }
  if (profile.length > 0) return profile;
  if (url.length === 0) {
    throw new HttpError(400, "Provide a profile name or an MCP server URL");
  }
  const target: Record<string, unknown> = { url };
  if (typeof body.name === "string" && body.name.trim().length > 0) target.name = body.name.trim();
  if (Array.isArray(body.scopes)) target.scopes = body.scopes.map((scope) => String(scope));
  if (typeof body.resource === "string" && body.resource.trim().length > 0) target.resource = body.resource.trim();
  if (typeof body.registration === "string" && body.registration.trim().length > 0) {
    target.registration = body.registration.trim();
  }
  const client = buildClient(body);
  if (client) target.client = client;
  return target;
}

export class WebSampleApp {
  readonly multipass: Multipass;
  readonly vault: TokenVault;
  readonly env: Record<string, string | undefined>;
  readonly publicDir: string;
  readonly metadata: Map<string, ConnectionMetadata>;
  readonly attempts: Map<string, AuthorizationAttempt>;
  readonly githubFlows: Map<string, GithubDeviceFlowState>;

  constructor(options: WebSampleOptions = {}) {
    this.env = options.env ?? process.env;
    const vaultDir = options.vaultDir ?? this.env.WEB_SAMPLE_VAULT_DIR ?? join(homedir(), ".mcp-multipass", "web-sample");
    this.vault = new TokenVault({
      keyFilePath: join(vaultDir, "vault.key"),
      vaultFilePath: join(vaultDir, "vault.json"),
    });
    const multipassOptions: MultipassOptions = {
      appName: "MCP Multipass Web Sample",
      vault: this.vault,
      env: this.env,
      allowLoopback: true,
    };
    if (options.callbackUrl !== undefined) multipassOptions.callbackUrl = options.callbackUrl;
    this.multipass = new Multipass(multipassOptions);
    // Inside the standalone packaged exe import.meta.url is not a file URL; static
    // assets come from the embedded map instead of the public directory.
    this.publicDir = options.publicDir ?? (embeddedAssets ? "" : fileURLToPath(new URL("../public/", import.meta.url)));
    this.metadata = new Map();
    this.attempts = new Map();
    this.githubFlows = new Map();
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
      const method = req.method ?? "GET";

      if (method === "GET" && url.pathname === "/health") {
        jsonResponse(res, 200, {
          status: "ok",
          service: "mcp-multipass-web-sample",
          aiInvolved: false,
        });
        return;
      }

      if (method === "GET" && url.pathname === "/") {
        const listing = await loadBlogPosts(this);
        const papers = await loadHuggingFacePapers(this);
        const github = await loadGithubHomeState(this);
        const bluesky = await loadBlueskyHomeState(this);
        const stackOverflow = await loadStackOverflowHomeState(this);
        htmlResponse(res, 200, renderHomePage(listing, papers, github, bluesky, stackOverflow));
        return;
      }

      if (method === "GET" && url.pathname === "/github/signin") {
        try {
          const flow = await startGithubDeviceFlow(this);
          res.writeHead(303, {
            location: `/github/signin/${encodeURIComponent(flow.id)}`,
            "cache-control": "no-store",
          });
          res.end();
        } catch {
          htmlResponse(
            res,
            502,
            renderGithubDeviceErrorPage(
              "GitHub sign-in unavailable",
              "GitHub sign-in is unavailable right now. Try again in a moment.",
            ),
          );
        }
        return;
      }

      if (method === "GET" && url.pathname.startsWith("/github/signin/")) {
        let flowId = "";
        try {
          flowId = decodeURIComponent(url.pathname.slice("/github/signin/".length));
        } catch {
          flowId = "";
        }
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(flowId)) {
          htmlResponse(
            res,
            404,
            renderGithubDeviceErrorPage("GitHub sign-in expired", "This sign-in session is unknown or has expired."),
          );
          return;
        }
        const flow = this.githubFlows.get(flowId);
        if (!flow) {
          htmlResponse(
            res,
            404,
            renderGithubDeviceErrorPage("GitHub sign-in expired", "This sign-in session is unknown or has expired."),
          );
          return;
        }
        const result = await pollGithubDeviceFlow(this, flow);
        if (result.status === "pending") {
          htmlResponse(
            res,
            200,
            renderGithubDevicePage({
              userCode: flow.userCode,
              verificationUri: flow.verificationUri,
              intervalSeconds: result.intervalSeconds,
            }),
          );
          return;
        }
        if (result.status === "success") {
          if (flow.attemptId !== undefined) {
            const attempt = this.attempts.get(flow.attemptId);
            if (attempt) {
              attempt.status = "connected";
              attempt.connectionId = GITHUB_CONNECTION_ID;
            }
          }
          // Establish the GitHub MCP connection so the home page and the
          // Integrations page see it as connected immediately.
          await ensureGithubConnection(this);
          res.writeHead(303, { location: "/", "cache-control": "no-store" });
          res.end();
          return;
        }
        if (result.status === "expired") {
          htmlResponse(
            res,
            200,
            renderGithubDeviceErrorPage("GitHub sign-in expired", "The sign-in code expired before it was approved."),
          );
          return;
        }
        if (result.status === "denied") {
          htmlResponse(
            res,
            200,
            renderGithubDeviceErrorPage("GitHub sign-in denied", "GitHub authorization was denied."),
          );
          return;
        }
        htmlResponse(
          res,
          502,
          renderGithubDeviceErrorPage(
            "GitHub sign-in failed",
            "GitHub sign-in is unavailable right now. Try again in a moment.",
          ),
        );
        return;
      }

      if (method === "GET" && url.pathname.startsWith("/status/")) {
        let id = "";
        try {
          id = decodeURIComponent(url.pathname.slice("/status/".length));
        } catch {
          htmlResponse(res, 404, renderErrorPage(404, "No Mastodon post with that id."));
          return;
        }
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
          htmlResponse(res, 404, renderErrorPage(404, "No Mastodon post with that id."));
          return;
        }
        const connection = await ensureMastodonConnection(this);
        if (!connection.connected || connection.connectionId === null) {
          htmlResponse(
            res,
            404,
            renderErrorPage(404, "Mastodon is not connected. Return home and sign in with Mastodon."),
          );
          return;
        }
        try {
          const post = await loadMastodonPost(this, connection.connectionId, id);
          if (!post) {
            htmlResponse(res, 404, renderErrorPage(404, "No Mastodon post with that id."));
            return;
          }
          htmlResponse(res, 200, renderMastodonPostPage(post));
        } catch (error) {
          const authFailure = isMastodonAuthFailure(error);
          if (authFailure) {
            try {
              await this.multipass.disconnect(connection.connectionId);
            } catch {
              // Best effort: the connection is unusable either way.
            }
            this.metadata.delete(connection.connectionId);
            try {
              await this.vault.deleteTokens(MASTODON_CONNECTION_ID);
            } catch {
              // Best effort cleanup.
            }
          }
          htmlResponse(
            res,
            authFailure ? 401 : 502,
            renderErrorPage(authFailure ? 401 : 502, publicMastodonError(error)),
          );
        }
        return;
      }

      if (method === "GET" && url.pathname.startsWith("/mail/")) {
        let id = "";
        try {
          id = decodeURIComponent(url.pathname.slice("/mail/".length));
        } catch {
          htmlResponse(res, 404, renderErrorPage(404, "No Gmail message with that id."));
          return;
        }
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) {
          htmlResponse(res, 404, renderErrorPage(404, "No Gmail message with that id."));
          return;
        }
        if (!isGmailConfigured(this.env)) {
          htmlResponse(res, 404, renderErrorPage(404, "Gmail is not configured on this server."));
          return;
        }
        const connection = await ensureGmailConnection(this);
        if (!connection.connected || connection.connectionId === null) {
          htmlResponse(
            res,
            404,
            renderErrorPage(404, "Gmail is not connected. Return home and sign in with Google."),
          );
          return;
        }
        try {
          const message = await loadGmailMessage(this, connection.connectionId, id);
          if (!message) {
            htmlResponse(res, 404, renderErrorPage(404, "No Gmail message with that id."));
            return;
          }
          htmlResponse(res, 200, renderMailPage(message));
        } catch (error) {
          const authFailure = isGmailAuthFailure(error);
          if (authFailure) {
            try {
              await this.multipass.disconnect(connection.connectionId);
            } catch {
              // Best effort: the connection is unusable either way.
            }
            this.metadata.delete(connection.connectionId);
            try {
              await this.vault.deleteTokens("gmail");
            } catch {
              // Best effort cleanup.
            }
          }
          htmlResponse(
            res,
            authFailure ? 401 : 502,
            renderErrorPage(authFailure ? 401 : 502, publicGmailError(error)),
          );
        }
        return;
      }

      if (method === "GET" && url.pathname.startsWith("/posts/")) {
        const id = decodeURIComponent(url.pathname.slice("/posts/".length));
        const post = await loadBlogPost(this, id);
        if (!post) {
          htmlResponse(res, 404, renderNotFoundPage(`No post with id: ${id}`));
          return;
        }
        htmlResponse(res, 200, renderPostPage(post));
        return;
      }

      if (method === "GET" && url.pathname === "/feedback") {
        htmlResponse(
          res,
          200,
          renderFeedbackPage({ githubConnected: this._findGithubConnection() !== null }),
        );
        return;
      }

      if (method === "POST" && url.pathname === "/feedback") {
        const body = await readFormOrJsonBody(req);
        const values = {
          title: typeof body.title === "string" ? body.title : "",
          body: typeof body.body === "string" ? body.body : "",
        };
        const connected = this._findGithubConnection() !== null;
        try {
          const title = requireString(body.title, "title");
          const message = requireString(body.body, "body");
          const issue = await submitFeedback(this, { title, body: message });
          htmlResponse(res, 200, renderFeedbackPage({ githubConnected: true, issue, values: {} }));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          const status = error instanceof HttpError ? error.status : error instanceof FeedbackNotConnectedError ? 400 : 400;
          htmlResponse(
            res,
            status,
            renderFeedbackPage({ githubConnected: connected, error: message, values }),
          );
        }
        return;
      }

      if (method === "POST" && url.pathname === "/api/feedback") {
        const body = await readFormOrJsonBody(req);
        const title = requireString(body.title, "title");
        const message = requireString(body.body, "body");
        try {
          const issue = await submitFeedback(this, { title, body: message });
          jsonResponse(res, 200, { status: "created", issue });
        } catch (error) {
          if (error instanceof FeedbackNotConnectedError) {
            jsonResponse(res, 400, { error: error.message, connect: "/integrations" });
            return;
          }
          throw error;
        }
        return;
      }

      if (method === "GET" && url.pathname === "/api/posts") {
        jsonResponse(res, 200, await loadBlogPosts(this));
        return;
      }

      if (method === "GET" && url.pathname.startsWith("/api/posts/")) {
        const id = decodeURIComponent(url.pathname.slice("/api/posts/".length));
        const post = await loadBlogPost(this, id);
        if (!post) {
          jsonResponse(res, 404, { error: `Post not found: ${id}` });
          return;
        }
        jsonResponse(res, 200, post);
        return;
      }

      if (method === "GET" && url.pathname === "/api/profiles") {
        jsonResponse(res, 200, this._profilesPayload());
        return;
      }

      if (method === "GET" && url.pathname === "/api/connections") {
        const connections = [];
        for (const id of this.metadata.keys()) {
          connections.push(await this._describeConnection(id));
        }
        jsonResponse(res, 200, { connections });
        return;
      }

      if (method === "POST" && url.pathname === "/api/connections") {
        const body = await readJsonBody(req);
        const payload = await this._connect(body);
        jsonResponse(res, 200, payload);
        return;
      }

      if (method === "GET" && url.pathname.startsWith("/api/authorizations/")) {
        const attemptId = decodeURIComponent(url.pathname.slice("/api/authorizations/".length));
        const attempt = this.attempts.get(attemptId);
        if (!attempt) {
          jsonResponse(res, 404, { error: `Unknown authorization attempt: ${attemptId}` });
          return;
        }
        const payload: Record<string, unknown> = {
          attemptId: attempt.id,
          status: attempt.status,
        };
        if (attempt.authorizationUrl !== undefined) payload.authorizationUrl = attempt.authorizationUrl;
        if (attempt.connectionId !== undefined) payload.connectionId = attempt.connectionId;
        if (attempt.error !== undefined) payload.error = attempt.error;
        if (attempt.status === "connected" && attempt.connectionId !== undefined) {
          payload.connection = await this._describeConnection(attempt.connectionId);
        }
        jsonResponse(res, 200, payload);
        return;
      }

      if (method === "POST" && url.pathname === "/api/tools/list") {
        const body = await readJsonBody(req);
        const connection = requireString(body.connection, "connection");
        const tools = await this.multipass.tools.list(connection);
        jsonResponse(res, 200, { connection, tools });
        return;
      }

      if (method === "POST" && url.pathname === "/api/tools/call") {
        const body = await readJsonBody(req);
        const connection = requireString(body.connection, "connection");
        const tool = requireString(body.tool, "tool");
        const args = body.arguments === undefined ? {} : body.arguments;
        if (typeof args !== "object" || args === null || Array.isArray(args)) {
          throw new HttpError(400, "arguments must be a JSON object");
        }
        const result = await this.multipass.tools.call(connection, tool, args as Record<string, unknown>);
        jsonResponse(res, 200, { connection, tool, result });
        return;
      }

      if (method === "POST" && url.pathname === "/api/connections/refresh") {
        const body = await readJsonBody(req);
        const connection = requireString(body.connection, "connection");
        await this.multipass.refresh(connection);
        jsonResponse(res, 200, {
          status: "refreshed",
          connection,
          tokenStatus: await this._tokenStatus(connection),
        });
        return;
      }

      if (method === "POST" && url.pathname === "/api/disconnect") {
        const body = await readJsonBody(req);
        const connection = requireString(body.connection, "connection");
        const clearTokens = body.clearTokens !== false;
        await this.multipass.disconnect(connection);
        this.metadata.delete(connection);
        if (clearTokens) {
          try {
            await this.vault.deleteTokens(connection);
          } catch {
            // Best effort cleanup; disconnection still succeeds.
          }
        }
        jsonResponse(res, 200, { status: "disconnected", connection });
        return;
      }

      if (method === "GET" && Object.prototype.hasOwnProperty.call(STATIC_FILES, url.pathname)) {
        const entry = STATIC_FILES[url.pathname]!;
        const embedded = embeddedAssets?.[entry.file];
        const content = embedded !== undefined
          ? Buffer.from(embedded, "base64")
          : await readFile(resolve(this.publicDir, entry.file));
        res.writeHead(200, {
          "content-type": entry.contentType,
          "content-length": content.length,
          "cache-control": "no-store",
        });
        res.end(content);
        return;
      }

      jsonResponse(res, 404, { error: `No route for ${method} ${url.pathname}` });
    } catch (error) {
      if (error instanceof HttpError) {
        jsonResponse(res, error.status, { error: error.message });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      if (res.headersSent) {
        res.end();
        return;
      }
      const status = /not connected|invalid|missing|unsupported|required|disallowed|protocol|endpoint/i.test(message)
        ? 400
        : 500;
      jsonResponse(res, status, { error: message });
    }
  }

  _findGithubConnection(): string | null {
    for (const [id, metadata] of this.metadata) {
      if (id === "github" || metadata.label === "github") return id;
    }
    return null;
  }

  _hasExplicitMastodonUrl(): boolean {
    const configured = this.env.MASTODON_MCP_URL?.trim();
    return configured !== undefined && configured.length > 0;
  }

  _profilesPayload(): Record<string, unknown> {
    const localUrl = resolveLocalMcpUrl(this.env);
    const localEnabled = isLocalServersEnabled(this.env);
    const githubConfigured = true;
    const remoteProfiles = [
      {
        id: "github",
        label: "GitHub",
        kind: "profile",
        profile: "github",
        configured: githubConfigured,
      },
      {
        id: "notion",
        label: "Notion",
        kind: "profile",
        profile: "notion",
        configured: true,
      },
      {
        id: HUGGINGFACE_CONNECTION_ID,
        label: "Hugging Face",
        kind: "profile",
        profile: HUGGINGFACE_CONNECTION_ID,
        configured: true,
      },
      {
        id: BLUESKY_CONNECTION_ID,
        label: "Bluesky",
        kind: "profile",
        profile: BLUESKY_CONNECTION_ID,
        configured: true,
      },
      {
        id: STACKOVERFLOW_CONNECTION_ID,
        label: "Stack Overflow",
        kind: "profile",
        profile: STACKOVERFLOW_CONNECTION_ID,
        configured: true,
      },
    ];
    const gmailProfile = {
      id: "gmail",
      label: "Gmail",
      kind: "profile",
      profile: "gmail",
      configured: isGmailConfigured(this.env),
    };
    const mastodonProfile = {
      id: "mastodon",
      label: "Mastodon",
      kind: "profile",
      profile: "mastodon",
      configured: true,
    };
    if (!localEnabled) {
      const profiles: unknown[] = [...remoteProfiles];
      if (isGmailConfigured(this.env)) profiles.push(gmailProfile);
      if (this._hasExplicitMastodonUrl()) profiles.push(mastodonProfile);
      return { aiInvolved: false, remoteOnly: true, profiles };
    }
    return {
      aiInvolved: false,
      profiles: [
        {
          id: "local-custom",
          label: "Local custom MCP server",
          kind: "url",
          url: localUrl,
        },
        ...remoteProfiles,
        gmailProfile,
        mastodonProfile,
      ],
    };
  }

  async _connect(
    body: Record<string, unknown>,
    overrides: { label?: string; callbackUrl?: string } = {},
  ): Promise<Record<string, unknown>> {
    const profile = typeof body.profile === "string" ? body.profile.trim() : "";
    const localEnabled = isLocalServersEnabled(this.env);
    if (!localEnabled && profile === "gmail" && !isGmailConfigured(this.env)) {
      throw new HttpError(
        400,
        "The Gmail preset needs its local MCP server or Gmail credentials; connect a remote MCP server instead.",
      );
    }
    if (!localEnabled && profile === MASTODON_CONNECTION_ID && !this._hasExplicitMastodonUrl()) {
      throw new HttpError(
        400,
        "The Mastodon preset needs its local MCP server; connect a remote MCP server instead.",
      );
    }
    if (profile === MASTODON_CONNECTION_ID) {
      return await this._connectMastodon(body);
    }
    if (profile === "github") {
      return await this._connectGithubDevice();
    }
    const target =
      profile === HUGGINGFACE_CONNECTION_ID
        ? {
            url: resolveHuggingFaceMcpUrl(this.env),
            id: HUGGINGFACE_CONNECTION_ID,
            name: "Hugging Face",
          }
        : profile === BLUESKY_CONNECTION_ID
          ? {
              url: resolveBlueskyMcpUrl(this.env),
              id: BLUESKY_CONNECTION_ID,
              name: "Bluesky",
            }
          : profile === STACKOVERFLOW_CONNECTION_ID
            ? {
                url: resolveStackOverflowMcpUrl(this.env),
                id: STACKOVERFLOW_CONNECTION_ID,
                name: "Stack Overflow",
              }
            : profile === NOTION_CONNECTION_ID
              ? {
                  url: resolveNotionMcpUrl(this.env),
                  id: NOTION_CONNECTION_ID,
                  name: "Notion",
                }
              : buildTarget(body);
    const attemptId = randomUUID();
    let settleAuthorize: ((info: { authorizationUrl: string }) => void) | null = null;
    const authorizeReady = new Promise<{ authorizationUrl: string }>((resolve) => {
      settleAuthorize = resolve;
    });

    const options: ConnectOptions = {};
    if (typeof body.connectionId === "string" && body.connectionId.trim().length > 0) {
      options.connectionId = body.connectionId.trim();
    } else if (profile === "github") {
      // Use a stable connection id so stored tokens reconnect silently on the home page.
      options.connectionId = GITHUB_CONNECTION_ID;
    } else if (profile === STACKOVERFLOW_CONNECTION_ID) {
      options.connectionId = STACKOVERFLOW_CONNECTION_ID;
    } else if (profile === NOTION_CONNECTION_ID) {
      // Use a stable connection id so stored tokens reconnect silently on the home page.
      options.connectionId = NOTION_CONNECTION_ID;
    }
    if (Array.isArray(body.scopes)) options.scopes = body.scopes.map((scope) => String(scope));
    if (typeof body.resource === "string" && body.resource.trim().length > 0) options.resource = body.resource.trim();
    if (overrides.callbackUrl !== undefined) options.callbackUrl = overrides.callbackUrl;
    const client = buildClient(body);
    if (client) options.client = client;

    const label =
      overrides.label ??
      (profile === HUGGINGFACE_CONNECTION_ID
        ? "Hugging Face"
        : typeof body.profile === "string" && body.profile.trim().length > 0
        ? body.profile.trim()
        : typeof body.url === "string" && body.url.trim().length > 0
          ? body.url.trim()
          : "connection");

    options.authorize = async (authorizationUrl: string) => {
      this.attempts.set(attemptId, {
        id: attemptId,
        status: "pending",
        authorizationUrl,
      });
      settleAuthorize?.({ authorizationUrl });
    };

    const connectPromise = this.multipass
      .connect(target as Parameters<Multipass["connect"]>[0], options)
      .then(async (connectionId) => {
        this.metadata.set(connectionId, {
          id: connectionId,
          label,
          connectedAt: Date.now(),
        });
        const attempt = this.attempts.get(attemptId);
        if (attempt) {
          attempt.status = "connected";
          attempt.connectionId = connectionId;
        }
        return connectionId;
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        const attempt = this.attempts.get(attemptId);
        if (attempt) {
          attempt.status = "failed";
          attempt.error = message;
        } else {
          this.attempts.set(attemptId, { id: attemptId, status: "failed", error: message });
        }
        throw error;
      });
    void connectPromise.catch(() => undefined);

    const outcome = await Promise.race([
      connectPromise.then(
        (connectionId) => ({ kind: "connected" as const, connectionId }),
        (error: unknown) => ({ kind: "error" as const, error }),
      ),
      authorizeReady.then((info) => ({ kind: "authorization" as const, ...info })),
    ]);

    if (outcome.kind === "authorization") {
      return {
        status: "authorization_required",
        attemptId,
        authorizationUrl: outcome.authorizationUrl,
      };
    }
    if (outcome.kind === "error") {
      const message = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
      throw new HttpError(400, message);
    }
    return {
      status: "connected",
      connectionId: outcome.connectionId,
      connection: await this._describeConnection(outcome.connectionId),
    };
  }

  /**
   * GitHub preset connect: starts the OAuth device flow (RFC 8628) with the
   * public client id and returns the device-code page URL to open.
   */
  async _connectGithubDevice(): Promise<Record<string, unknown>> {
    let flow: GithubDeviceFlowState;
    try {
      flow = await startGithubDeviceFlow(this);
    } catch {
      throw new HttpError(502, publicGithubError(new Error("GitHub device flow start failed")));
    }
    const attemptId = randomUUID();
    flow.attemptId = attemptId;
    const authorizationUrl = `/github/signin/${encodeURIComponent(flow.id)}`;
    this.attempts.set(attemptId, { id: attemptId, status: "pending", authorizationUrl });
    return { status: "authorization_required", attemptId, authorizationUrl };
  }

  /**
   * Mastodon preset connect: fetches the pre-registered OAuth client from the
   * local Mastodon MCP server and connects through the generic flow with a
   * fixed connection id and the Mastodon callback URL. Failures never echo raw
   * upstream text or client secrets.
   */
  async _connectMastodon(body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const mcpUrl = resolveMastodonMcpUrl(this.env);
    let client: { clientId: string; clientSecret: string; scopes: string[] };
    try {
      client = await fetchMastodonOauthClient(this);
    } catch (error) {
      throw new HttpError(502, publicMastodonError(error));
    }
    return await this._connect(
      {
        ...body,
        profile: "",
        url: mcpUrl,
        name: "Mastodon",
        scopes: client.scopes,
        registration: "pre-registered",
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        connectionId: MASTODON_CONNECTION_ID,
      },
      {
        label: "Mastodon",
        callbackUrl: mastodonCallbackUrl(this.env),
      },
    );
  }

  async _tokenStatus(connectionId: string): Promise<TokenStatus> {
    let tokens: StoredTokenSet | null = null;
    try {
      tokens = await this.vault.getTokens(connectionId);
    } catch {
      tokens = null;
    }
    return {
      stored: Boolean(tokens?.access_token),
      refreshable: Boolean(tokens?.refresh_token),
      expiresAt: typeof tokens?.expires_at === "number" ? tokens.expires_at : null,
    };
  }

  async _describeConnection(connectionId: string): Promise<Record<string, unknown>> {
    const metadata = this.metadata.get(connectionId);
    return {
      id: connectionId,
      label: metadata?.label ?? connectionId,
      connectedAt: metadata?.connectedAt ?? null,
      tokenStatus: await this._tokenStatus(connectionId),
    };
  }
}

export function createWebSampleApp(options: WebSampleOptions = {}): WebSampleApp {
  return new WebSampleApp(options);
}
