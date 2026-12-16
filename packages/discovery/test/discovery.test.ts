import test from "node:test";
import assert from "node:assert/strict";
import {
  assertAllowedEndpoint,
  authorizationServerMetadataUrls,
  buildProtectedResourceMetadataUrl,
  detectRegistrationMethod,
  discoverAuthorizationServerMetadata,
  discoverProtectedResourceMetadata,
  parseWwwAuthenticate,
} from "../src/index.ts";

test("parseWwwAuthenticate extracts resource_metadata and scope", () => {
  const parsed = parseWwwAuthenticate(
    'Bearer resource_metadata="https://api.githubcopilot.com/.well-known/oauth-protected-resource/mcp", scope="repo read:user"',
  );
  assert.equal(parsed.scheme, "Bearer");
  assert.equal(parsed.resourceMetadataUrl, "https://api.githubcopilot.com/.well-known/oauth-protected-resource/mcp");
  assert.equal(parsed.scope, "repo read:user");
});

test("buildProtectedResourceMetadataUrl inserts well-known before the server path", () => {
  assert.equal(
    buildProtectedResourceMetadataUrl("https://api.githubcopilot.com/mcp/"),
    "https://api.githubcopilot.com/.well-known/oauth-protected-resource/mcp",
  );
  assert.equal(
    buildProtectedResourceMetadataUrl("https://mcp.notion.com/mcp"),
    "https://mcp.notion.com/.well-known/oauth-protected-resource/mcp",
  );
  assert.equal(
    buildProtectedResourceMetadataUrl("https://service.example.com/"),
    "https://service.example.com/.well-known/oauth-protected-resource",
  );
});

test("discoverProtectedResourceMetadata uses the WWW-Authenticate resource_metadata URL", async () => {
  const requested: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    requested.push(String(input));
    return new Response(
      JSON.stringify({
        resource: "https://service.example.com/mcp",
        authorization_servers: ["https://auth.example.com"],
        scopes_supported: ["mcp:tools"],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  const metadata = await discoverProtectedResourceMetadata("https://service.example.com/mcp", {
    fetchImpl,
    wwwAuthenticate: 'Bearer resource_metadata="https://service.example.com/custom-prm"',
  });
  assert.deepEqual(requested, ["https://service.example.com/custom-prm"]);
  assert.deepEqual(metadata.authorization_servers, ["https://auth.example.com"]);
});

test("discoverProtectedResourceMetadata falls back to the well-known URL", async () => {
  const requested: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    requested.push(String(input));
    return new Response(
      JSON.stringify({
        resource: "https://service.example.com/mcp",
        authorization_servers: ["https://auth.example.com"],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  const metadata = await discoverProtectedResourceMetadata("https://service.example.com/mcp", { fetchImpl });
  assert.deepEqual(requested, ["https://service.example.com/.well-known/oauth-protected-resource/mcp"]);
  assert.equal(metadata.resource, "https://service.example.com/mcp");
});

test("discoverAuthorizationServerMetadata handles the GitHub metadata URL quirk", async () => {
  const requested: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    requested.push(url);
    if (url === "https://github.com/.well-known/oauth-authorization-server/login/oauth") {
      return new Response(
        JSON.stringify({
          issuer: "https://github.com/login/oauth",
          authorization_endpoint: "https://github.com/login/oauth/authorize",
          token_endpoint: "https://github.com/login/oauth/access_token",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const metadata = await discoverAuthorizationServerMetadata("https://github.com/login/oauth", { fetchImpl });
  assert.equal(metadata.issuer, "https://github.com/login/oauth");
  assert.equal(metadata.token_endpoint, "https://github.com/login/oauth/access_token");
  assert.deepEqual(requested, [
    "https://github.com/login/oauth/.well-known/oauth-authorization-server",
    "https://github.com/.well-known/oauth-authorization-server/login/oauth",
  ]);
});

test("discoverAuthorizationServerMetadata handles a root issuer fixture", async () => {
  const requested: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    requested.push(String(input));
    return new Response(
      JSON.stringify({
        issuer: "http://127.0.0.1:8787",
        authorization_endpoint: "http://127.0.0.1:8787/authorize",
        token_endpoint: "http://127.0.0.1:8787/token",
        code_challenge_methods_supported: ["S256"],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  const metadata = await discoverAuthorizationServerMetadata("http://127.0.0.1:8787", { fetchImpl });
  assert.equal(metadata.authorization_endpoint, "http://127.0.0.1:8787/authorize");
  assert.deepEqual(requested, ["http://127.0.0.1:8787/.well-known/oauth-authorization-server"]);
  assert.deepEqual(authorizationServerMetadataUrls("http://127.0.0.1:8787"), [
    "http://127.0.0.1:8787/.well-known/oauth-authorization-server",
  ]);
});

test("detectRegistrationMethod selects dynamic, pre-registered, or none", () => {
  const dynamicMetadata = {
    issuer: "https://auth.example.com",
    authorization_endpoint: "https://auth.example.com/authorize",
    token_endpoint: "https://auth.example.com/token",
    registration_endpoint: "https://auth.example.com/register",
  };
  const staticMetadata = {
    issuer: "https://auth.example.com",
    authorization_endpoint: "https://auth.example.com/authorize",
    token_endpoint: "https://auth.example.com/token",
  };
  assert.equal(detectRegistrationMethod(dynamicMetadata), "dynamic");
  assert.equal(detectRegistrationMethod(staticMetadata, { clientId: "client-1" }), "pre-registered");
  assert.equal(detectRegistrationMethod(staticMetadata), "none");
  assert.equal(detectRegistrationMethod(null, { clientId: "client-1" }), "pre-registered");
});

test("assertAllowedEndpoint enforces https plus loopback exceptions", () => {
  assert.equal(assertAllowedEndpoint("https://api.githubcopilot.com/mcp/").hostname, "api.githubcopilot.com");
  assert.equal(assertAllowedEndpoint("http://127.0.0.1:8787/authorize").hostname, "127.0.0.1");
  assert.equal(assertAllowedEndpoint("http://localhost:8786/mcp").hostname, "localhost");
  assert.throws(() => assertAllowedEndpoint("http://example.com/mcp"), /https/i);
  assert.throws(() => assertAllowedEndpoint("https://10.0.0.5/mcp"), /private|disallowed/i);
  assert.throws(() => assertAllowedEndpoint("http://127.0.0.1:8787", { allowLoopback: false }), /loopback/i);
});
