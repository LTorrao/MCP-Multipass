import type { McpCallResult, McpTool } from "../../../packages/mcp-client/src/index.ts";
import type { Multipass } from "../../../packages/sdk-js/src/index.ts";
import type { TokenVault } from "../../../packages/token-vault/src/index.ts";
import { escapeHtml, renderMarkdown } from "./markdown.ts";
import { hasExplicitLocalMcpUrl, isLocalServersEnabled, resolveLocalMcpUrl } from "./local-mcp.ts";
import type { HuggingFaceHomeState } from "./huggingface.ts";
import type { RepositorySummary } from "./github.ts";
import type { BlueskyTrendSummary } from "./bluesky.ts";
import type { StackOverflowPostSummary } from "./stackoverflow.ts";
import type { NotionProjectSummary } from "./notion.ts";

export interface PostSummary {
  id: string;
  title: string;
  date: string;
  summary: string;
}

export interface Post extends PostSummary {
  body: string;
}

export interface MailSummary {
  id: string;
  from: string;
  subject: string;
  date: string;
  snippet: string;
}

export interface MailMessage extends MailSummary {
  body: string;
}

export interface GmailHomeState {
  configured: boolean;
  connected: boolean;
  messages: MailSummary[];
  error?: string;
}

export interface MastodonTagSummary {
  name: string;
  url: string;
  uses: number;
  accounts: number;
}

export interface MastodonPost {
  id: string;
  author: string;
  createdAt: string;
  url: string;
  text: string;
}

export interface MastodonHomeState {
  configured: boolean;
  connected: boolean;
  tags: MastodonTagSummary[];
  error?: string;
}

export interface BlogHost {
  env: Record<string, string | undefined>;
  metadata: Map<string, { id: string; label: string; connectedAt: number }>;
  vault: TokenVault;
  multipass: Multipass;
  _connect(
    body: Record<string, unknown>,
    overrides?: { label?: string; callbackUrl?: string },
  ): Promise<Record<string, unknown>>;
}

export interface GithubHomeState {
  configured: boolean;
  connected: boolean;
  repositories: RepositorySummary[];
  error?: string;
}

export interface BlueskyHomeState {
  configured: boolean;
  trends: BlueskyTrendSummary[];
  error?: string;
}

export interface StackOverflowHomeState {
  configured: boolean;
  connected: boolean;
  posts: StackOverflowPostSummary[];
  error?: string;
}

export interface NotionHomeState {
  configured: boolean;
  connected: boolean;
  projects: NotionProjectSummary[];
  error?: string;
}

export interface BlogListing {
  source: "local" | "notion";
  posts: PostSummary[];
  notice?: string;
}

export class FeedbackNotConnectedError extends Error {
  constructor() {
    super("GitHub is not connected. Open Integrations and connect the GitHub preset to file feedback.");
    this.name = "FeedbackNotConnectedError";
  }
}

function localUrl(host: BlogHost): string {
  return resolveLocalMcpUrl(host.env);
}

export function resultText(result: McpCallResult): string {
  const text = (result.content ?? [])
    .map((item) => (typeof item.text === "string" ? item.text : ""))
    .join("\n")
    .trim();
  if (result.isError) {
    throw new Error(text || "MCP tool call failed");
  }
  return text;
}

export function parseJson(text: string, label: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} did not return valid JSON`);
  }
}

function valueText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") return item;
        if (typeof item === "object" && item !== null) {
          const record = item as Record<string, unknown>;
          if (typeof record.plain_text === "string") return record.plain_text;
          const text = record.text as Record<string, unknown> | undefined;
          if (text && typeof text.content === "string") return text.content;
        }
        return "";
      })
      .join("");
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    if (typeof record.plain_text === "string") return record.plain_text;
    if (record.title !== undefined) return valueText(record.title);
    if (record.rich_text !== undefined) return valueText(record.rich_text);
    if (record.content !== undefined) return valueText(record.content);
  }
  return "";
}

function valueDate(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    if (typeof record.start === "string") return record.start;
    if (record.date !== undefined) return valueDate(record.date);
  }
  return "";
}

function slugify(value: string, fallback: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length > 0 ? slug : fallback;
}

function normalizePost(raw: unknown, index: number): Post {
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const properties =
    typeof record.properties === "object" && record.properties !== null
      ? (record.properties as Record<string, unknown>)
      : {};
  const property = (...names: string[]): unknown => {
    for (const name of names) {
      if (properties[name] !== undefined) return properties[name];
    }
    return undefined;
  };
  const title =
    valueText(record.title) ||
    valueText(property("Title", "Name", "title", "name")) ||
    `Untitled post ${index + 1}`;
  const date =
    valueDate(record.date) ||
    valueDate(property("Date", "date", "Published", "published")) ||
    valueDate(record.created_time) ||
    valueDate(record.last_edited_time) ||
    "";
  const summary =
    valueText(record.summary) || valueText(property("Summary", "summary", "Description", "description")) || "";
  const body =
    valueText(record.body) ||
    valueText(record.markdown) ||
    valueText(record.content) ||
    valueText(property("Body", "body", "Content", "content")) ||
    summary;
  const id = valueText(record.id) || valueText(record.pageId) || slugify(title, `post-${index + 1}`);
  return { id, title, date, summary, body };
}

function parsePostList(parsed: unknown, label: string): Post[] {
  const container =
    Array.isArray(parsed)
      ? parsed
      : typeof parsed === "object" && parsed !== null
        ? (() => {
            const record = parsed as Record<string, unknown>;
            for (const key of ["results", "pages", "posts", "items", "data"]) {
              if (Array.isArray(record[key])) return record[key] as unknown[];
            }
            return null;
          })()
        : null;
  if (!container) throw new Error(`${label} did not return a list of posts`);
  return container.map((item, index) => normalizePost(item, index));
}

function isLocalCustomAvailable(env: Record<string, string | undefined>): boolean {
  return isLocalServersEnabled(env) || hasExplicitLocalMcpUrl(env);
}

async function ensureLocalConnection(host: BlogHost): Promise<string> {
  if (!isLocalCustomAvailable(host.env)) {
    throw new Error("the local custom MCP server is not enabled; connect Notion or a remote MCP server by URL");
  }
  const url = localUrl(host);
  if (host.metadata.has(url)) return url;
  const outcome = await host._connect({ url, connectionId: url });
  if (outcome.status !== "connected") {
    throw new Error("Local custom MCP server requires authorization; connect it under Integrations.");
  }
  return url;
}

export function findConnection(host: BlogHost, kind: string): string | null {
  for (const [id, metadata] of host.metadata) {
    if (id === kind || metadata.label === kind) return id;
  }
  return null;
}

function findTool(tools: McpTool[], predicate: (tool: McpTool) => boolean): McpTool | undefined {
  return tools.find(predicate);
}

function parseArgumentsEnv(raw: string | undefined): Record<string, unknown> {
  if (!raw || raw.trim().length === 0) return {};
  const parsed = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Configured tool arguments must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

async function loadNotionPosts(host: BlogHost, connectionId: string): Promise<Post[]> {
  const tools = await host.multipass.tools.list(connectionId);
  const configured = host.env.NOTION_POSTS_TOOL?.trim();
  const tool = configured
    ? findTool(tools, (candidate) => candidate.name === configured)
    : findTool(tools, (candidate) => {
        const text = `${candidate.name} ${candidate.description ?? ""}`;
        return /database/i.test(text) && /(query|search|retrieve)/i.test(text);
      });
  if (!tool) {
    throw new Error(
      configured
        ? `Notion tool not found: ${configured}`
        : "No Notion database query tool found; set NOTION_POSTS_TOOL.",
    );
  }
  const args = parseArgumentsEnv(host.env.NOTION_POSTS_ARGUMENTS);
  const result = await host.multipass.tools.call(connectionId, tool.name, args);
  return parsePostList(parseJson(resultText(result), `Notion tool ${tool.name}`), `Notion tool ${tool.name}`);
}

async function loadLocalPosts(host: BlogHost): Promise<Post[]> {
  const connectionId = await ensureLocalConnection(host);
  const result = await host.multipass.tools.call(connectionId, "posts_list", {});
  return parsePostList(parseJson(resultText(result), "posts_list"), "posts_list");
}

export async function loadBlogPosts(host: BlogHost): Promise<BlogListing> {
  const notionConnection = findConnection(host, "notion");
  if (notionConnection) {
    try {
      const posts = await loadNotionPosts(host, notionConnection);
      return { source: "notion", posts };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!isLocalCustomAvailable(host.env)) {
        return {
          source: "notion",
          posts: [],
          notice: `Notion sync unavailable (${message}).`,
        };
      }
      const local = await loadLocalPostsSafe(host);
      return { ...local, notice: `Notion sync unavailable (${message}); showing local posts.` };
    }
  }
  if (!isLocalCustomAvailable(host.env)) {
    return { source: "local", posts: [] };
  }
  return await loadLocalPostsSafe(host);
}

async function loadLocalPostsSafe(host: BlogHost): Promise<BlogListing> {
  try {
    const posts = await loadLocalPosts(host);
    return { source: "local", posts };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      source: "local",
      posts: [],
      notice: `Could not load posts from the local custom MCP server (${message}). Start it on ${localUrl(host)} or connect it under Integrations.`,
    };
  }
}

export async function loadBlogPost(host: BlogHost, id: string): Promise<Post | null> {
  const listing = await loadBlogPosts(host);
  if (listing.source === "notion") {
    if (!listing.posts.some((post) => post.id === id)) return null;
    const notionConnection = findConnection(host, "notion");
    if (!notionConnection) return null;
    const posts = await loadNotionPosts(host, notionConnection);
    return posts.find((post) => post.id === id) ?? null;
  }
  if (!listing.posts.some((post) => post.id === id)) return null;
  const connectionId = await ensureLocalConnection(host);
  try {
    const result = await host.multipass.tools.call(connectionId, "posts_get", { id });
    return normalizePost(parseJson(resultText(result), "posts_get"), 0);
  } catch {
    return null;
  }
}

export async function submitFeedback(
  host: BlogHost,
  input: { title: string; body: string },
): Promise<Record<string, unknown>> {
  const connectionId = findConnection(host, "github");
  if (!connectionId) throw new FeedbackNotConnectedError();
  const tools = await host.multipass.tools.list(connectionId);
  const configured = host.env.GITHUB_ISSUE_TOOL?.trim();
  const tool = configured
    ? findTool(tools, (candidate) => candidate.name === configured)
    : findTool(tools, (candidate) => {
        const text = `${candidate.name} ${candidate.description ?? ""}`;
        return /issue/i.test(text) && /(create|open|add|write|file)/i.test(text);
      });
  if (!tool) {
    throw new Error(
      configured
        ? `GitHub issue tool not found: ${configured}`
        : "No GitHub issue creation tool found; set GITHUB_ISSUE_TOOL to a tool from the GitHub tools list.",
    );
  }
  const properties = (tool.inputSchema?.properties ?? {}) as Record<string, unknown>;
  const args: Record<string, unknown> = {};
  if ("title" in properties || Object.keys(properties).length === 0) args.title = input.title;
  if ("body" in properties || Object.keys(properties).length === 0) args.body = input.body;
  if ("method" in properties) args.method = "create";
  const repo = host.env.GITHUB_REPO?.trim();
  if (repo) {
    const [owner, name] = repo.includes("/") ? repo.split("/", 2) : ["", repo];
    if ("owner" in properties && owner) args.owner = owner;
    if ("repo" in properties) args.repo = owner ? (name ?? repo) : repo;
    if ("repository" in properties) args.repository = repo;
  }
  Object.assign(args, parseArgumentsEnv(host.env.GITHUB_ISSUE_ARGUMENTS));
  const result = await host.multipass.tools.call(connectionId, tool.name, args);
  const text = resultText(result);
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Non-JSON tool output is still a successful issue reference.
  }
  return { reference: text };
}

function layout(
  title: string,
  body: string,
  includeAppScript = false,
  mainClass = "blog-main",
): string {
  const script = includeAppScript ? `\n    <script type="module" src="/app.js"></script>` : "";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)} — MCP Multipass Blog</title>
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body class="blog-body">
    <header class="site-header">
      <div class="site-header-inner">
        <a class="site-title" href="/">MCP Multipass Blog</a>
        <nav class="site-nav" aria-label="Main">
          <a href="/">Home</a>
          <a href="/feedback">Feedback</a>
          <a href="/integrations">Integrations</a>
        </nav>
      </div>
    </header>
    <main class="${mainClass}">
${body}
    </main>
    <footer class="site-footer">
      <p>Posts and feedback delivered over MCP through MCP Multipass. No AI model or AI service is involved.</p>
    </footer>${script}
  </body>
</html>`;
}

function sourceLabel(source: "local" | "notion"): string {
  return source === "notion" ? "Notion" : "the local custom server";
}

function renderGmailSignInSection(gmail: GmailHomeState): string {
  const error = gmail.error
    ? `\n        <p class="notice">Gmail is unavailable (${escapeHtml(gmail.error)}). Sign in again to reconnect.</p>`
    : "";
  return `<section class="mail-section" id="gmail-section" aria-label="Gmail">
        <h2>Gmail</h2>
        <p class="hint">Sign in with Google to read your inbox here instead of the local posts.</p>${error}
        <button id="gmail-signin" type="button">Sign in with Google</button>
        <p id="gmail-status" class="message" aria-live="polite"></p>
      </section>`;
}

function renderGmailInboxSection(gmail: GmailHomeState): string {
  const items =
    gmail.messages.length === 0
      ? `\n        <p class="hint">Your inbox has no messages to show.</p>`
      : `\n        <ul class="mail-list">${gmail.messages
          .map(
            (message) => `\n          <li class="mail-item">
            <h3 class="mail-subject"><a href="/mail/${encodeURIComponent(message.id)}">${escapeHtml(message.subject)}</a></h3>
            <p class="mail-meta"><span class="mail-from">${escapeHtml(message.from)}</span>${message.date ? ` — <time datetime="${escapeHtml(message.date)}">${escapeHtml(message.date)}</time>` : ""}</p>
            <p class="mail-snippet">${escapeHtml(message.snippet)}</p>
          </li>`,
          )
          .join("")}
        </ul>`;
  return `<section class="mail-section" id="gmail-section" aria-label="Gmail inbox">
        <div class="mail-header">
          <h2>Inbox</h2>
          <button id="gmail-signout" type="button">Sign out</button>
        </div>
        <p id="gmail-status" class="message" aria-live="polite"></p>${items}
      </section>`;
}

export function renderMastodonSignInSection(mastodon: MastodonHomeState): string {
  if (!mastodon.configured) {
    return `<section class="mail-section" id="mastodon-section" aria-label="Mastodon">
        <h2>Mastodon</h2>
        <p class="hint">Mastodon is not configured on this server.</p>
      </section>`;
  }
  const error = mastodon.error
    ? `\n        <p class="notice">Mastodon is unavailable (${escapeHtml(mastodon.error)}). Sign in again to reconnect.</p>`
    : "";
  return `<section class="mail-section" id="mastodon-section" aria-label="Mastodon">
        <h2>Mastodon</h2>
        <p class="hint">Sign in with your Mastodon account to see the trending hashtags on your instance.</p>${error}
        <button id="mastodon-signin" type="button">Sign in with Mastodon</button>
        <p id="mastodon-status" class="message" aria-live="polite"></p>
      </section>`;
}

export function renderMastodonTagsSection(mastodon: MastodonHomeState): string {
  const items =
    mastodon.tags.length === 0
      ? `\n        <p class="hint">No trending hashtags right now.</p>`
      : `\n        <ul class="mail-list">${mastodon.tags
          .map((tag) => {
            const label = `#${escapeHtml(tag.name)}`;
            const heading = tag.url
              ? `<a href="${escapeHtml(tag.url)}" target="_blank" rel="noopener noreferrer">${label}</a>`
              : label;
            return `\n          <li class="mail-item">
            <h3 class="mail-subject">${heading}</h3>
            <p class="mail-meta">${tag.uses} posts &middot; ${tag.accounts} people today</p>
          </li>`;
          })
          .join("")}
        </ul>`;
  return `<section class="mail-section" id="mastodon-section" aria-label="Mastodon trending hashtags">
        <div class="mail-header">
          <h2>Mastodon trending hashtags</h2>
          <button id="mastodon-signout" type="button">Sign out</button>
        </div>
        <p id="mastodon-status" class="message" aria-live="polite"></p>${items}
      </section>`;
}

function renderMastodonHomeSection(mastodon: MastodonHomeState): string {
  return mastodon.connected ? renderMastodonTagsSection(mastodon) : renderMastodonSignInSection(mastodon);
}

export function renderHuggingFacePapersSection(papers: HuggingFaceHomeState): string {
  const error = papers.error
    ? `\n        <p class="notice">Top papers are unavailable (${escapeHtml(papers.error)}).</p>`
    : "";
  const items =
    papers.papers.length === 0
      ? papers.error
        ? ""
        : `\n        <p class="hint">No papers returned right now.</p>`
      : `\n        <ol class="paper-list">${papers.papers
          .map((paper) => {
            const title = paper.url
              ? `<a href="${escapeHtml(paper.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(paper.title)}</a>`
              : escapeHtml(paper.title);
            const meta = [paper.upvotes > 0 ? `${paper.upvotes} upvotes` : "", paper.id]
              .filter((part) => part.length > 0)
              .join(" · ");
            return `\n          <li class="paper-item">
            <h3 class="paper-title">${title}</h3>
            ${meta ? `<p class="paper-meta">${escapeHtml(meta)}</p>` : ""}
            ${paper.summary ? `<p class="paper-summary">${escapeHtml(paper.summary)}</p>` : ""}
          </li>`;
          })
          .join("")}
        </ol>`;
  return `<section class="papers-section" id="huggingface-section" aria-label="Hugging Face papers">
        <h2>Top 3 papers on Hugging Face</h2>
        <p class="hint">Loaded over MCP from the hosted Hugging Face MCP server (no local process).</p>${error}${items}
      </section>`;
}

export function renderGithubHomeSection(github: GithubHomeState): string {
  const items =
    !github.connected || github.repositories.length === 0
      ? ""
      : `\n        <ul class="repo-list">${github.repositories
          .map((repo) => {
            const title = repo.url
              ? `<a href="${escapeHtml(repo.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(repo.name)}</a>`
              : escapeHtml(repo.name);
            const pushed = repo.pushedAt ? new Date(repo.pushedAt).toISOString().slice(0, 10) : "";
            const meta = [pushed ? `pushed ${pushed}` : "", repo.stars !== null ? `${repo.stars} stars` : ""]
              .filter((part) => part.length > 0)
              .join(" · ");
            return `\n          <li class="repo-item">
            <h3 class="repo-name">${title}</h3>
            ${meta ? `<p class="repo-meta">${escapeHtml(meta)}</p>` : ""}
            ${repo.description ? `<p class="repo-description">${escapeHtml(repo.description)}</p>` : ""}
          </li>`;
          })
          .join("")}
        </ul>`;
  if (!github.configured) {
    return `<section class="github-section" id="github-section" aria-label="GitHub repositories">
        <h2>Your 10 most recent GitHub projects</h2>
        <p class="hint">GitHub sign-in is not configured on this server (set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET).</p>
      </section>`;
  }
  if (!github.connected) {
    const error = github.error
      ? `\n        <p class="notice">GitHub repositories are unavailable (${escapeHtml(github.error)}).</p>`
      : "";
    return `<section class="github-section" id="github-section" aria-label="GitHub repositories">
        <h2>Your 10 most recent GitHub projects</h2>
        <button id="github-signin" type="button">Sign in with GitHub</button>
        <p id="github-status" class="message" aria-live="polite"></p>${error}
      </section>`;
  }
  return `<section class="github-section" id="github-section" aria-label="GitHub repositories">
        <h2>Your 10 most recent GitHub projects</h2>
        <div class="mastodon-actions">
          <button id="github-signout" type="button">Sign out</button>
        </div>
        <p id="github-status" class="message" aria-live="polite"></p>${items}
      </section>`;
}

export function renderBlueskyHomeSection(bluesky: BlueskyHomeState): string {
  const items =
    bluesky.trends.length === 0
      ? ""
      : `\n        <ul class="trend-list">${bluesky.trends
          .map((trend) => {
            const title = trend.link
              ? `<a href="${escapeHtml(trend.link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(trend.title)}</a>`
              : escapeHtml(trend.title);
            return `\n          <li class="trend-item">
            <h3 class="trend-name">${title}</h3>
            ${trend.postCount !== null ? `<p class="trend-meta">${trend.postCount} posts</p>` : ""}
          </li>`;
          })
          .join("")}
        </ul>`;
  const error = bluesky.error
    ? `\n        <p class="notice">Bluesky trends are unavailable (${escapeHtml(bluesky.error)}).</p>`
    : "";
  return `<section class="bluesky-section" id="bluesky-section" aria-label="Bluesky trending topics">
        <h2>Trending topics on Bluesky</h2>${error}${items}
      </section>`;
}

export function renderStackOverflowHomeSection(stackOverflow: StackOverflowHomeState): string {
  const items =
    !stackOverflow.connected || stackOverflow.posts.length === 0
      ? ""
      : `\n        <ul class="stack-list">${stackOverflow.posts
          .map((post) => {
            const title = post.url
              ? `<a href="${escapeHtml(post.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(post.title)}</a>`
              : escapeHtml(post.title);
            const activity = post.activityAt
              ? new Date(post.activityAt).toISOString().slice(0, 16).replace("T", " ")
              : "";
            return `\n          <li class="stack-item">
            <h3 class="stack-title">${title}</h3>
            ${activity ? `<p class="stack-meta">active ${escapeHtml(activity)}</p>` : ""}
            ${post.summary ? `<p class="stack-summary">${escapeHtml(post.summary)}</p>` : ""}
          </li>`;
          })
          .join("")}
        </ul>`;
  if (!stackOverflow.configured) {
    return `<section class="stackoverflow-section" id="stackoverflow-section" aria-label="Stack Overflow activity">
        <h2>Recent Stack Overflow activity</h2>
        <p class="hint">Stack Overflow sign-in is not configured on this server.</p>
      </section>`;
  }
  if (!stackOverflow.connected) {
    const error = stackOverflow.error
      ? `\n        <p class="notice">Stack Overflow posts are unavailable (${escapeHtml(stackOverflow.error)}).</p>`
      : "";
    return `<section class="stackoverflow-section" id="stackoverflow-section" aria-label="Stack Overflow activity">
        <h2>Recent Stack Overflow activity</h2>
        <button id="stackoverflow-signin" type="button">Sign in with Stack Overflow</button>
        <p id="stackoverflow-status" class="message" aria-live="polite"></p>${error}
      </section>`;
  }
  return `<section class="stackoverflow-section" id="stackoverflow-section" aria-label="Stack Overflow activity">
        <h2>Recent Stack Overflow activity</h2>
        <div class="mastodon-actions">
          <button id="stackoverflow-signout" type="button">Sign out</button>
        </div>
        <p id="stackoverflow-status" class="message" aria-live="polite"></p>${items}
      </section>`;
}

export function renderNotionHomeSection(notion: NotionHomeState): string {
  const items =
    !notion.connected || notion.projects.length === 0
      ? ""
      : `\n        <ul class="notion-list">${notion.projects
          .map((project) => {
            const title = project.url
              ? `<a href="${escapeHtml(project.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(project.title)}</a>`
              : escapeHtml(project.title);
            const kind = project.type === "database" ? "database" : "page";
            return `\n          <li class="notion-item">
            <h3 class="notion-title">${title}</h3>
            <p class="notion-meta">${kind}</p>
          </li>`;
          })
          .join("")}
        </ul>`;
  if (!notion.configured) {
    return `<section class="notion-section" id="notion-section" aria-label="Your recent Notion projects">
        <h2>Your recent Notion projects</h2>
        <p class="hint">Notion sign-in is not configured on this server.</p>
      </section>`;
  }
  if (!notion.connected) {
    const error = notion.error
      ? `\n        <p class="notice">Notion projects are unavailable (${escapeHtml(notion.error)}).</p>`
      : "";
    return `<section class="notion-section" id="notion-section" aria-label="Your recent Notion projects">
        <h2>Your recent Notion projects</h2>
        <button id="notion-signin" type="button">Sign in with Notion</button>
        <p id="notion-status" class="message" aria-live="polite"></p>${error}
      </section>`;
  }
  return `<section class="notion-section" id="notion-section" aria-label="Your recent Notion projects">
        <h2>Your recent Notion projects</h2>
        <div class="mastodon-actions">
          <button id="notion-signout" type="button">Sign out</button>
        </div>
        <p id="notion-status" class="message" aria-live="polite"></p>${items}
      </section>`;
}

export function renderHomePage(
  listing: BlogListing,
  gmail: GmailHomeState | null = null,
  mastodon: MastodonHomeState | null = null,
  papers: HuggingFaceHomeState | null = null,
  github: GithubHomeState | null = null,
  bluesky: BlueskyHomeState | null = null,
  stackOverflow: StackOverflowHomeState | null = null,
  notion: NotionHomeState | null = null,
): string {
  const notice = listing.notice
    ? `\n      <aside class="notice">${escapeHtml(listing.notice)}</aside>`
    : "";
  const posts =
    listing.posts.length === 0
      ? `\n      <p class="hint">No posts yet. Start the local custom MCP server or connect Notion under <a href="/integrations">Integrations</a>.</p>`
      : listing.posts
          .map(
            (post) => `\n      <article class="post-card">
        <h2><a href="/posts/${encodeURIComponent(post.id)}">${escapeHtml(post.title)}</a></h2>
        ${post.date ? `<p class="post-date"><time datetime="${escapeHtml(post.date)}">${escapeHtml(post.date)}</time></p>` : ""}
        <p class="post-summary">${escapeHtml(post.summary)}</p>
      </article>`,
          )
          .join("");
  const githubSection = github ? `\n      ${renderGithubHomeSection(github)}` : "";
  const blueskySection = bluesky ? `\n      ${renderBlueskyHomeSection(bluesky)}` : "";
  const stackOverflowSection = stackOverflow ? `\n      ${renderStackOverflowHomeSection(stackOverflow)}` : "";
  const notionSection = notion ? `\n      ${renderNotionHomeSection(notion)}` : "";
  const gmailSection = gmail ? `\n      ${renderGmailSignInSection(gmail)}` : "";
  const mastodonSection = mastodon ? `\n      ${renderMastodonHomeSection(mastodon)}` : "";
  const papersSection = papers ? `\n      ${renderHuggingFacePapersSection(papers)}` : "";
  const serviceGrid =
    githubSection || papersSection || blueskySection || stackOverflowSection || notionSection
      ? `\n      <div class="service-grid">${papersSection}${githubSection}${blueskySection}${stackOverflowSection}${notionSection}
      </div>`
      : "";
  const showBlog = papers === null || listing.posts.length > 0 || listing.notice !== undefined || listing.source === "notion";
  if (!showBlog) {
    const body = `      <section class="blog-intro">
        <h1>Daily things over MCP</h1>
        <p>This page is ordinary software loading live data over MCP from Hugging Face, GitHub, Bluesky, Stack Overflow and Notion.</p>
      </section>${serviceGrid}`;
    const mainClass = serviceGrid ? "blog-main blog-main-wide" : "blog-main";
    return layout("Home", body, gmail !== null || mastodon !== null || github !== null, mainClass);
  }
  const body = `      <section class="blog-intro">
        <h1>Notes on connecting ordinary software</h1>
        <p>This blog is a normal website whose content is loaded over MCP from ${escapeHtml(sourceLabel(listing.source))}.</p>
      </section>${serviceGrid}${gmailSection}${mastodonSection}${notice}
      <section class="post-list" aria-label="Posts">${posts}
      </section>`;
  const mainClass = serviceGrid ? "blog-main blog-main-wide" : "blog-main";
    return layout("Home", body, gmail !== null || mastodon !== null || github !== null, mainClass);
}

export function renderMastodonPostPage(post: MastodonPost): string {
  const paragraphs = post.text
    .split(/\r?\n\r?\n/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0)
    .map((chunk) => `<p>${escapeHtml(chunk).replace(/\r?\n/g, "<br />")}</p>`)
    .join("\n");
  const external = post.url
    ? `\n        <p class="hint"><a href="${escapeHtml(post.url)}" target="_blank" rel="noopener noreferrer">View the original post</a></p>`
    : "";
  const heading = post.author ? `Post by ${escapeHtml(post.author)}` : "Mastodon post";
  const body = `      <article class="post mail-message">
        <p class="back-link"><a href="/">&larr; Back to the blog</a></p>
        <h1>${heading}</h1>
        <p class="mail-meta">${post.createdAt ? `<time datetime="${escapeHtml(post.createdAt)}">${escapeHtml(post.createdAt)}</time>` : ""}</p>
        <div class="post-body">
${paragraphs || "<p></p>"}
        </div>${external}
      </article>`;
  return layout("Mastodon post", body);
}

export function renderGmailInboxPage(gmail: GmailHomeState): string {
  const body = `      <section class="blog-intro">
        <h1>Your Gmail inbox</h1>
        <p>Emails are loaded over MCP through MCP Multipass; sign-in tokens stay in the server-side vault.</p>
      </section>
      ${renderGmailInboxSection(gmail)}`;
  return layout("Inbox", body, true);
}

export function renderMailPage(message: MailMessage): string {
  const paragraphs = message.body
    .split(/\r?\n\r?\n/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0)
    .map((chunk) => `<p>${escapeHtml(chunk).replace(/\r?\n/g, "<br />")}</p>`)
    .join("\n");
  const body = `      <article class="post mail-message">
        <p class="back-link"><a href="/">&larr; Back to inbox</a></p>
        <h1>${escapeHtml(message.subject)}</h1>
        <p class="mail-meta"><span class="mail-from">${escapeHtml(message.from)}</span>${message.date ? ` — <time datetime="${escapeHtml(message.date)}">${escapeHtml(message.date)}</time>` : ""}</p>
        <div class="post-body">
${paragraphs || "<p></p>"}
        </div>
      </article>`;
  return layout(message.subject, body);
}

export function renderPostPage(post: Post): string {
  const body = `      <article class="post">
        <p class="back-link"><a href="/">&larr; All posts</a></p>
        <h1>${escapeHtml(post.title)}</h1>
        ${post.date ? `<p class="post-date"><time datetime="${escapeHtml(post.date)}">${escapeHtml(post.date)}</time></p>` : ""}
        <div class="post-body">
${renderMarkdown(post.body)}
        </div>
      </article>`;
  return layout(post.title, body);
}

export function renderNotFoundPage(message: string): string {
  return layout(
    "Not found",
    `      <section class="post">
        <h1>Post not found</h1>
        <p>${escapeHtml(message)}</p>
        <p><a href="/">&larr; Back to all posts</a></p>
      </section>`,
  );
}

export function renderFeedbackPage(options: {
  githubConnected: boolean;
  message?: string;
  error?: string;
  issue?: Record<string, unknown>;
  values?: { title?: string; body?: string };
}): string {
  const status = options.issue
    ? (() => {
        const url = typeof options.issue.html_url === "string" ? options.issue.html_url : typeof options.issue.url === "string" ? options.issue.url : "";
        const number = options.issue.number ?? options.issue.id ?? options.issue.reference;
        const label = number !== undefined ? `Issue #${escapeHtml(String(number))}` : "Issue";
        const link = url ? ` — <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(url)}</a>` : "";
        return `<p class="success">Thanks! Your feedback was filed through GitHub: ${label}${link}</p>`;
      })()
    : "";
  const error = options.error ? `<p class="message error">${escapeHtml(options.error)}</p>` : "";
  const message = options.message ? `<p class="message">${escapeHtml(options.message)}</p>` : "";
  const connectionNote = options.githubConnected
    ? `<p class="hint">Feedback is filed as a GitHub issue through the connected GitHub MCP server.</p>`
    : `<p class="notice">GitHub is not connected yet. Open <a href="/integrations">Integrations</a> and connect the <strong>GitHub</strong> preset, then come back to file feedback.</p>`;
  const body = `      <section class="feedback">
        <h1>Reader feedback</h1>
        <p>Have an idea or a correction? Send a note to the blog maintainers.</p>
        ${connectionNote}
        ${status}
        ${error}
        ${message}
        <form class="feedback-form" method="post" action="/feedback">
          <label>
            Title
            <input name="title" type="text" required value="${escapeHtml(options.values?.title ?? "")}" />
          </label>
          <label>
            Message
            <textarea name="body" rows="6" required>${escapeHtml(options.values?.body ?? "")}</textarea>
          </label>
          <button type="submit">Send feedback</button>
        </form>
      </section>`;
  return layout("Feedback", body);
}

export function renderErrorPage(status: number, message: string): string {
  return layout(
    `Error ${status}`,
    `      <section class="post">
        <h1>Something went wrong</h1>
        <p>${escapeHtml(message)}</p>
        <p><a href="/">&larr; Back to the blog</a></p>
      </section>`,
  );
}
