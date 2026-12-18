import { assertAllowedEndpoint } from "../../discovery/src/index.ts";

export interface ClientConfig {
  clientId: string;
  clientSecret?: string;
  redirectUri?: string;
  tokenEndpointAuthMethod?: string;
}

export type RegistrationPreference = "auto" | "dynamic" | "pre-registered" | "none";

export interface ConnectionProfile {
  id: string;
  name: string;
  url: string;
  resource?: string;
  scopes?: string[];
  registration: RegistrationPreference;
  client?: ClientConfig;
  authorizationParams?: Record<string, string>;
}

export interface ProfileEnvironment {
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  GMAIL_CLIENT_ID?: string;
  GMAIL_CLIENT_SECRET?: string;
  GMAIL_MCP_URL?: string;
  [key: string]: string | undefined;
}

export const GITHUB_PROFILE_ID = "github";
export const NOTION_PROFILE_ID = "notion";
export const GMAIL_PROFILE_ID = "gmail";
export const GMAIL_DEFAULT_MCP_URL = "http://127.0.0.1:8787/mcp";
export const GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "openid",
  "email",
];

export function getGithubProfile(env: ProfileEnvironment = process.env): ConnectionProfile {
  const clientId = env.GITHUB_CLIENT_ID;
  const clientSecret = env.GITHUB_CLIENT_SECRET;
  const profile: ConnectionProfile = {
    id: GITHUB_PROFILE_ID,
    name: "GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    scopes: ["repo", "read:user", "offline_access"],
    registration: "pre-registered",
  };
  if (typeof clientId === "string" && clientId.length > 0) {
    profile.client = { clientId };
    if (typeof clientSecret === "string" && clientSecret.length > 0) {
      profile.client.clientSecret = clientSecret;
    }
  }
  return profile;
}

export function getGmailProfile(env: ProfileEnvironment = process.env): ConnectionProfile {
  const clientId = env.GMAIL_CLIENT_ID;
  const clientSecret = env.GMAIL_CLIENT_SECRET;
  const mcpUrl = env.GMAIL_MCP_URL;
  const profile: ConnectionProfile = {
    id: GMAIL_PROFILE_ID,
    name: "Gmail",
    url: typeof mcpUrl === "string" && mcpUrl.length > 0 ? mcpUrl : GMAIL_DEFAULT_MCP_URL,
    scopes: [...GMAIL_SCOPES],
    registration: "pre-registered",
    authorizationParams: { access_type: "offline", prompt: "consent" },
  };
  if (typeof clientId === "string" && clientId.length > 0) {
    profile.client = { clientId };
    if (typeof clientSecret === "string" && clientSecret.length > 0) {
      profile.client.clientSecret = clientSecret;
    }
  }
  return profile;
}

export function getNotionProfile(): ConnectionProfile {
  return {
    id: NOTION_PROFILE_ID,
    name: "Notion",
    url: "https://mcp.notion.com/mcp",
    resource: "https://mcp.notion.com/mcp",
    scopes: ["default"],
    registration: "auto",
  };
}

export interface GenericProfileOptions {
  id?: string;
  name?: string;
  scopes?: string[];
  client?: ClientConfig;
  resource?: string;
  registration?: RegistrationPreference;
  authorizationParams?: Record<string, string>;
}

export function getGenericProfile(url: string, options: GenericProfileOptions = {}): ConnectionProfile {
  const validated = assertAllowedEndpoint(url);
  const profile: ConnectionProfile = {
    id: options.id ?? url,
    name: options.name ?? validated.host,
    url: validated.toString(),
    registration: options.registration ?? "auto",
  };
  if (options.resource !== undefined) profile.resource = options.resource;
  if (options.scopes !== undefined) profile.scopes = options.scopes;
  if (options.client !== undefined) profile.client = options.client;
  if (options.authorizationParams !== undefined) profile.authorizationParams = options.authorizationParams;
  return profile;
}

export interface GenericProfileTarget extends GenericProfileOptions {
  url: string;
}

export type ConnectionTarget = string | GenericProfileTarget;

export function resolveProfile(target: ConnectionTarget, env: ProfileEnvironment = process.env): ConnectionProfile {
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
      authorizationParams: target.authorizationParams,
    });
  }
  throw new Error("Invalid connection target: expected a profile name or an object with a url");
}

export class ConnectionRegistry {
  _profiles: Map<string, ConnectionProfile>;
  _aliases: Map<string, string>;

  constructor() {
    this._profiles = new Map();
    this._aliases = new Map();
  }

  register(profile: ConnectionProfile): void {
    this._profiles.set(profile.id, profile);
    this._aliases.set(profile.id, profile.id);
  }

  get(id: string): ConnectionProfile | undefined {
    return this._profiles.get(id);
  }

  list(): ConnectionProfile[] {
    return [...this._profiles.values()];
  }

  delete(id: string): boolean {
    const removed = this._profiles.delete(id);
    if (removed) {
      for (const [alias, target] of this._aliases) {
        if (target === id) this._aliases.delete(alias);
      }
    }
    return removed;
  }

  addAlias(alias: string, id: string): void {
    this._aliases.set(alias, id);
  }

  resolveAlias(alias: string): string | undefined {
    return this._aliases.get(alias);
  }
}
