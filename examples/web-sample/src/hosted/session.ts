import { createHash, randomBytes } from "node:crypto";

const sessionPath = "/api/judge/session";
const cookieName = "__Host-judge-session";
const cookieAttributes = "; Secure; HttpOnly; SameSite=Lax; Path=/";
const lifetimeSeconds = 30 * 60;
const maxCreateAttempts = 3;
// The final character of a canonical 32-byte base64url ID has two zero padding bits.
const sessionIdPattern = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;

/** A shared store keyed only by SHA-256 digests, with expiry in Unix milliseconds. */
export interface HostedSessionStore {
  /** Atomically insert without replacing an existing entry; false means the key already exists. */
  createIfAbsent(digest: string, expiresAt: number): Promise<boolean>;
  lookup(digest: string): Promise<number | undefined>;
  /** Revocation must be visible to subsequent lookups; a missing entry is a no-op. */
  delete(digest: string): Promise<void>;
}

interface HostedSessionOptions {
  origin: string;
  store: HostedSessionStore;
  now: () => number;
}

function response(status: number, body: { available: boolean } | { error: string }, extra?: HeadersInit): Response {
  const headers = new Headers(extra);
  headers.set("Cache-Control", "no-store");
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(body), { status, headers });
}

// null signals malformed/ambiguous input, while undefined means no session cookie.
function readSessionId(header: string | null): string | undefined | null {
  if (header === null) return undefined;
  if (header.includes(",")) return null; // Reject ambiguous comma-combined Cookie headers.
  let id: string | undefined;
  for (const part of header.split(";")) {
    const pair = part.trim();
    const separator = pair.indexOf("=");
    const name = separator < 0 ? pair : pair.slice(0, separator).trimEnd();
    if (name !== cookieName) continue;
    if (separator !== cookieName.length || id !== undefined) return null;
    const value = pair.slice(separator + 1);
    if (!sessionIdPattern.test(value)) return null;
    id = value;
  }
  return id;
}

function digestId(id: string): string {
  return createHash("sha256").update(id).digest("hex");
}

/** Resolves the SHA-256 judge-session digest of a request's cookie: undefined without a cookie, null when malformed. */
export function judgeSessionDigest(request: Request): string | undefined | null {
  const id = readSessionId(request.headers.get("Cookie"));
  return id === undefined || id === null ? id : digestId(id);
}

function sessionCookie(value: string, maxAge: number): string {
  return `${cookieName}=${value}; Max-Age=${maxAge}${cookieAttributes}`;
}

export function createHostedSessionHandler({ origin, store, now }: HostedSessionOptions) {
  const configured = URL.parse(origin);
  if (configured?.protocol !== "https:" || configured.origin !== origin) {
    throw new Error("Expected a canonical HTTPS origin");
  }

  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (url.protocol !== "https:" || url.origin !== origin) {
      return response(403, { error: "forbidden" });
    }
    if (url.pathname !== sessionPath) return response(404, { error: "not_found" });

    const method = request.method;
    if (method !== "GET" && method !== "POST" && method !== "DELETE") {
      return response(405, { error: "method_not_allowed" }, { Allow: "GET, POST, DELETE" });
    }
    if (method !== "GET" && request.headers.get("Origin") !== origin) {
      return response(403, { error: "forbidden" });
    }
    const id = readSessionId(request.headers.get("Cookie"));
    if (id === null) return response(400, { error: "invalid_cookie" });

    try {
      const digest = id === undefined ? undefined : digestId(id);
      if (method === "DELETE") {
        if (digest !== undefined) await store.delete(digest);
        return response(200, { available: false }, { "Set-Cookie": sessionCookie("", 0) });
      }

      const expiresAt = digest === undefined ? undefined : await store.lookup(digest);
      const available = expiresAt !== undefined && now() < expiresAt;
      if (method === "GET" || available) return response(200, { available });

      for (let attempt = 0; attempt < maxCreateAttempts; attempt++) {
        const candidate = randomBytes(32).toString("base64url");
        if (await store.createIfAbsent(digestId(candidate), now() + lifetimeSeconds * 1000)) {
          return response(201, { available: true }, { "Set-Cookie": sessionCookie(candidate, lifetimeSeconds) });
        }
      }
    } catch {
      // Do not expose store diagnostics or session identifiers.
    }
    return response(503, { error: "session_unavailable" });
  };
}
