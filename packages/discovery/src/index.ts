export interface ProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  scopes_supported?: string[];
  bearer_methods_supported?: string[];
  [key: string]: unknown;
}

export interface AuthorizationServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  response_types_supported?: string[];
  grant_types_supported?: string[];
  code_challenge_methods_supported?: string[];
  scopes_supported?: string[];
  token_endpoint_auth_methods_supported?: string[];
  [key: string]: unknown;
}

export interface PreRegisteredClient {
  clientId: string;
  clientSecret?: string;
  redirectUri?: string;
  tokenEndpointAuthMethod?: string;
}

export type RegistrationMethod = "dynamic" | "pre-registered" | "none";

export class DiscoveryError extends Error {
  readonly code: string;

  constructor(message: string, code = "discovery_error") {
    super(message);
    this.name = "DiscoveryError";
    this.code = code;
  }
}

export interface ParsedWwwAuthenticate {
  scheme: string;
  params: Record<string, string>;
  resourceMetadataUrl?: string;
  scope?: string;
}

export function parseWwwAuthenticate(header: string): ParsedWwwAuthenticate {
  const trimmed = header.trim();
  const spaceIndex = trimmed.indexOf(" ");
  const scheme = spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex);
  const rest = spaceIndex === -1 ? "" : trimmed.slice(spaceIndex + 1);
  const params: Record<string, string> = {};
  const pattern = /([A-Za-z0-9_.-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^,\s]+))/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(rest)) !== null) {
    const key = (match[1] ?? "").toLowerCase();
    const quoted = match[2];
    const raw = quoted !== undefined ? quoted.replace(/\\(.)/g, "$1") : (match[3] ?? "");
    if (key.length > 0) {
      params[key] = raw;
    }
  }
  return {
    scheme,
    params,
    resourceMetadataUrl: params.resource_metadata,
    scope: params.scope,
  };
}

export interface EndpointPolicyOptions {
  allowLoopback?: boolean;
}

function normalizeHostname(hostname: string): string {
  return hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
}

function isLoopbackHostname(hostname: string): boolean {
  const host = normalizeHostname(hostname).toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split(".");
  if (parts.length !== 4) return false;
  const octets = parts.map((part) => Number(part));
  if (octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return false;
  const [a, b] = octets as [number, number, number, number];
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function assertAllowedEndpoint(input: string | URL, options: EndpointPolicyOptions = {}): URL {
  const allowLoopback = options.allowLoopback ?? true;
  let url: URL;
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

export function buildProtectedResourceMetadataUrl(serverUrl: string): string {
  const url = assertAllowedEndpoint(serverUrl);
  const path = url.pathname.replace(/\/+$/, "");
  return `${url.origin}/.well-known/oauth-protected-resource${path}`;
}

export interface DiscoverProtectedResourceOptions {
  fetchImpl?: typeof fetch;
  wwwAuthenticate?: string | null;
  allowLoopback?: boolean;
}

export async function discoverProtectedResourceMetadata(
  serverUrl: string,
  options: DiscoverProtectedResourceOptions = {},
): Promise<ProtectedResourceMetadata> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const server = assertAllowedEndpoint(serverUrl, { allowLoopback: options.allowLoopback });
  let metadataUrl: string;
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
  const response = await fetchImpl(metadataUrl, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    throw new DiscoveryError(
      `Protected-resource metadata request failed with HTTP ${response.status}`,
      "protected_resource_metadata_unavailable",
    );
  }
  const body = (await response.json()) as unknown;
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new DiscoveryError("Protected-resource metadata is not a JSON object", "invalid_metadata");
  }
  const record = body as Record<string, unknown>;
  if (typeof record.resource !== "string" || record.resource.length === 0) {
    throw new DiscoveryError("Protected-resource metadata is missing resource", "invalid_metadata");
  }
  if (
    !Array.isArray(record.authorization_servers) ||
    record.authorization_servers.some((value) => typeof value !== "string" || value.length === 0)
  ) {
    throw new DiscoveryError("Protected-resource metadata is missing authorization_servers", "invalid_metadata");
  }
  for (const issuer of record.authorization_servers as string[]) {
    assertAllowedEndpoint(issuer, { allowLoopback: options.allowLoopback });
  }
  return record as ProtectedResourceMetadata;
}

export function authorizationServerMetadataUrls(issuerUrl: string): string[] {
  const issuer = assertAllowedEndpoint(issuerUrl);
  const path = issuer.pathname.replace(/\/+$/, "");
  const origin = issuer.origin;
  if (path.length === 0) {
    return [`${origin}/.well-known/oauth-authorization-server`];
  }
  const candidates = [
    `${origin}${path}/.well-known/oauth-authorization-server`,
    `${origin}/.well-known/oauth-authorization-server${path}`,
  ];
  return [...new Set(candidates)];
}

export interface DiscoverAuthorizationServerOptions {
  fetchImpl?: typeof fetch;
  allowLoopback?: boolean;
}

export async function discoverAuthorizationServerMetadata(
  issuerUrl: string,
  options: DiscoverAuthorizationServerOptions = {},
): Promise<AuthorizationServerMetadata> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const candidates = authorizationServerMetadataUrls(issuerUrl);
  const attempted: string[] = [];
  for (const candidate of candidates) {
    assertAllowedEndpoint(candidate, { allowLoopback: options.allowLoopback });
    attempted.push(candidate);
    let response: Response;
    try {
      response = await fetchImpl(candidate, {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(15000),
      });
    } catch {
      continue;
    }
    if (!response.ok) continue;
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      continue;
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) continue;
    const record = body as Record<string, unknown>;
    if (
      typeof record.issuer !== "string" ||
      typeof record.authorization_endpoint !== "string" ||
      typeof record.token_endpoint !== "string"
    ) {
      continue;
    }
    assertAllowedEndpoint(record.authorization_endpoint, { allowLoopback: options.allowLoopback });
    assertAllowedEndpoint(record.token_endpoint, { allowLoopback: options.allowLoopback });
    if (typeof record.registration_endpoint === "string") {
      assertAllowedEndpoint(record.registration_endpoint, { allowLoopback: options.allowLoopback });
    }
    return record as AuthorizationServerMetadata;
  }
  throw new DiscoveryError(
    `Authorization server metadata unavailable for issuer ${issuerUrl} (tried: ${attempted.join(", ")})`,
    "authorization_server_metadata_unavailable",
  );
}

export function detectRegistrationMethod(
  metadata: AuthorizationServerMetadata | null | undefined,
  preRegisteredClient?: PreRegisteredClient | null,
): RegistrationMethod {
  if (metadata && typeof metadata.registration_endpoint === "string" && metadata.registration_endpoint.length > 0) {
    return "dynamic";
  }
  if (preRegisteredClient && typeof preRegisteredClient.clientId === "string" && preRegisteredClient.clientId.length > 0) {
    return "pre-registered";
  }
  return "none";
}
