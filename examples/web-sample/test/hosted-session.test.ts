import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createHostedSessionHandler, type HostedSessionStore } from "../src/hosted/session.ts";

const origin = "https://judges.example.test";
const route = `${origin}/api/judge/session`;
const cookieName = "__Host-judge-session";
const cookieAttributes = "; Secure; HttpOnly; SameSite=Lax; Path=/";
const expiredCookie = `${cookieName}=; Max-Age=0${cookieAttributes}`;
const lifetimeMs = 30 * 60 * 1000;
const available = '{"available":true}';
const unavailable = '{"available":false}';

function fixture() {
  const records = new Map<string, number>();
  const calls = { create: 0, lookup: 0, delete: 0 };
  const writes: Array<{ digest: string; expiresAt: number }> = [];
  const state = { now: 1_800_000_000_000, lookupDelay: 0, fail: false, collide: 0 };
  const store: HostedSessionStore = {
    async createIfAbsent(digest, expiresAt) {
      calls.create++;
      writes.push({ digest, expiresAt });
      if (state.fail) throw new Error("private store diagnostics");
      if (state.collide > 0) {
        state.collide--;
        return false;
      }
      if (records.has(digest)) return false;
      records.set(digest, expiresAt);
      return true;
    },
    async lookup(digest) {
      calls.lookup++;
      if (state.fail) throw new Error("private store diagnostics");
      state.now += state.lookupDelay;
      return records.get(digest);
    },
    async delete(digest) {
      calls.delete++;
      if (state.fail) throw new Error("private store diagnostics");
      records.delete(digest);
    },
  };
  const instance = () => createHostedSessionHandler({ origin, store, now: () => state.now });
  return { a: instance(), b: instance(), calls, writes, state };
}

function request(method: string, cookie?: string, browserOrigin: string | null = origin, url = route) {
  const headers = new Headers();
  if (cookie !== undefined) headers.set("cookie", cookie);
  if (browserOrigin !== null) headers.set("origin", browserOrigin);
  return new Request(url, { method, headers });
}

async function check(response: Response, status: number, body: string, cookie: string | null = null) {
  assert.equal(response.status, status);
  assert.equal(await response.text(), body);
  assert.equal(response.headers.get("content-type"), "application/json; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(response.headers.getSetCookie(), cookie === null ? [] : [cookie]);
}

async function created(response: Response) {
  const setCookie = response.headers.get("set-cookie") ?? "";
  const pair = setCookie.split(";", 1)[0];
  assert.match(pair, /^__Host-judge-session=[A-Za-z0-9_-]{43}$/);
  await check(response, 201, available, `${pair}; Max-Age=1800${cookieAttributes}`);
  return pair;
}

test("GET only reads availability; two clients stay isolated across handler instances and logout", async () => {
  const { a, b, calls, state, writes } = fixture();
  await check(await a(request("GET", undefined, null)), 200, unavailable);
  assert.deepEqual(calls, { create: 0, lookup: 0, delete: 0 });

  const first = await created(await a(request("POST")));
  await check(await b(request("GET", undefined, null)), 200, unavailable);
  const second = await created(await b(request("POST")));
  assert.notEqual(first, second);
  assert.deepEqual(writes, [first, second].map((pair) => ({
    digest: createHash("sha256").update(pair.slice(cookieName.length + 1)).digest("hex"),
    expiresAt: state.now + lifetimeMs,
  })));
  await check(await b(request("GET", `theme=dark; ${first}`, null)), 200, available);
  await check(await a(request("GET", second, null)), 200, available);
  await check(await b(request("POST", first)), 200, available);
  assert.equal(calls.create, 2);

  await check(await b(request("DELETE", first)), 200, unavailable, expiredCookie);
  await check(await a(request("GET", first, null)), 200, unavailable);
  await check(await a(request("GET", second, null)), 200, available);
  await check(await a(request("DELETE")), 200, unavailable, expiredCookie);
  assert.equal(calls.delete, 1);
  assert.equal(calls.create, 2);
});

test("expiry is enforced at the exact deadline even if lookup began earlier", async () => {
  const { a, b, calls, state } = fixture();
  const cookie = await created(await a(request("POST")));
  state.now += lifetimeMs - 1;
  await check(await b(request("GET", cookie, null)), 200, available);
  state.lookupDelay = 1;
  await check(await b(request("GET", cookie, null)), 200, unavailable);
  assert.equal(calls.create, 1);
  assert.equal(calls.delete, 0);
  state.lookupDelay = 0;
  const replacement = await created(await b(request("POST", cookie)));
  assert.notEqual(replacement, cookie);
  await check(await a(request("GET", replacement, null)), 200, available);
  await check(await a(request("GET", cookie, null)), 200, unavailable);
});

test("POST and DELETE require the exact browser origin without touching the store", async () => {
  const { a, b, calls } = fixture();
  const cookie = await created(await a(request("POST")));
  for (const method of ["POST", "DELETE"]) {
    for (const badOrigin of [null, "null", "https://other.example.test", `${origin}/`]) {
      await check(await b(request(method, cookie, badOrigin)), 403, '{"error":"forbidden"}');
    }
  }
  assert.deepEqual(calls, { create: 1, lookup: 0, delete: 0 });
  await check(await a(request("GET", cookie, null)), 200, available);
});

test("rejects malformed or duplicate session cookies without changing either session", async () => {
  const { a, b, calls } = fixture();
  const first = await created(await a(request("POST")));
  const second = await created(await b(request("POST")));
  const malformed = [
    cookieName,
    `${cookieName}=`,
    `${cookieName}=malformed`,
    `${cookieName}=%${"A".repeat(42)}`,
    `${cookieName}=${"A".repeat(42)}B`,
    `${first}; ${second}`,
    `${first}, ${second}`,
  ];
  for (const method of ["GET", "POST", "DELETE"]) {
    for (const cookie of malformed) {
      await check(await a(request(method, cookie)), 400, '{"error":"invalid_cookie"}');
    }
  }
  assert.deepEqual(calls, { create: 2, lookup: 0, delete: 0 });
  await check(await b(request("GET", first, null)), 200, available);
  await check(await a(request("GET", second, null)), 200, available);
});

test("an unknown opaque ID is never adopted as a server-created session", async () => {
  const { a, b, calls, writes } = fixture();
  const unknown = `${cookieName}=${"A".repeat(43)}`;
  await check(await a(request("GET", unknown, null)), 200, unavailable);
  const cookie = await created(await a(request("POST", unknown)));
  assert.notEqual(cookie, unknown);
  assert.equal(calls.create, 1);
  assert.equal(writes.length, 1);
  await check(await b(request("GET", cookie, null)), 200, available);
  await check(await b(request("GET", unknown, null)), 200, unavailable);
});

test("only the configured HTTPS route and supported methods are accepted", async () => {
  const { a, calls } = fixture();
  for (const url of [route.replace("https:", "http:"), route.replace("judges.", "other.")]) {
    for (const method of ["GET", "POST", "DELETE"]) {
      await check(await a(request(method, undefined, origin, url)), 403, '{"error":"forbidden"}');
    }
  }
  await check(await a(request("GET", undefined, origin, `${route}/other`)), 404, '{"error":"not_found"}');
  const unsupported = await a(request("PUT"));
  assert.equal(unsupported.headers.get("allow"), "GET, POST, DELETE");
  await check(unsupported, 405, '{"error":"method_not_allowed"}');
  assert.deepEqual(calls, { create: 0, lookup: 0, delete: 0 });
});

test("atomic-create collisions are bounded and store failures expose no details or cookie", async () => {
  const { a, b, calls, state, writes } = fixture();
  state.collide = 10;
  const failure = '{"error":"session_unavailable"}';
  await check(await a(request("POST")), 503, failure);
  assert.equal(calls.create, 3);
  assert.equal(new Set(writes.map(({ digest }) => digest)).size, 3);

  state.collide = 1;
  const cookie = await created(await b(request("POST")));
  assert.equal(calls.create, 5);
  state.fail = true;
  await check(await a(request("POST")), 503, failure);
  for (const method of ["GET", "POST", "DELETE"]) {
    await check(await a(request(method, cookie)), 503, failure);
  }
  state.fail = false;
  await check(await b(request("GET", cookie, null)), 200, available);
});

test("configuration must be a canonical HTTPS origin", () => {
  const store: HostedSessionStore = {
    async createIfAbsent() { throw new Error("not called"); },
    async lookup() { throw new Error("not called"); },
    async delete() { throw new Error("not called"); },
  };
  for (const invalid of ["invalid", "http://judges.example.test", `${origin}/`, `${origin}/path`]) {
    assert.throws(
      () => createHostedSessionHandler({ origin: invalid, store, now: () => 0 }),
      { message: "Expected a canonical HTTPS origin" },
    );
  }
});
