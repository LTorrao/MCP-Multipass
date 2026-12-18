import test from "node:test";
import assert from "node:assert/strict";
import {
  ConnectionRegistry,
  getGenericProfile,
  getGmailProfile,
  getGithubProfile,
  getNotionProfile,
  resolveProfile,
} from "../src/index.ts";

test("GitHub profile uses pre-registered client from env and offline_access scope", () => {
  const profile = getGithubProfile({
    GITHUB_CLIENT_ID: "gh-client-id",
    GITHUB_CLIENT_SECRET: "gh-client-secret",
  });
  assert.equal(profile.id, "github");
  assert.equal(profile.url, "https://api.githubcopilot.com/mcp/");
  assert.equal(profile.registration, "pre-registered");
  assert.equal(profile.client?.clientId, "gh-client-id");
  assert.equal(profile.client?.clientSecret, "gh-client-secret");
  assert.deepEqual(profile.scopes, ["repo", "read:user", "offline_access"]);
});

test("GitHub profile omits client when env credentials are absent", () => {
  const profile = getGithubProfile({});
  assert.equal(profile.client, undefined);
  assert.equal(profile.registration, "pre-registered");
});

test("Gmail profile uses pre-registered client, Google scopes, and offline authorization params", () => {
  const profile = getGmailProfile({
    GMAIL_CLIENT_ID: "google-client-id",
    GMAIL_CLIENT_SECRET: "google-client-secret",
  });
  assert.equal(profile.id, "gmail");
  assert.equal(profile.name, "Gmail");
  assert.equal(profile.url, "http://127.0.0.1:8787/mcp");
  assert.equal(profile.registration, "pre-registered");
  assert.equal(profile.client?.clientId, "google-client-id");
  assert.equal(profile.client?.clientSecret, "google-client-secret");
  assert.deepEqual(profile.scopes, [
    "https://www.googleapis.com/auth/gmail.readonly",
    "openid",
    "email",
  ]);
  assert.deepEqual(profile.authorizationParams, { access_type: "offline", prompt: "consent" });
  const customUrl = getGmailProfile({ GMAIL_MCP_URL: "http://127.0.0.1:9999/mcp" });
  assert.equal(customUrl.url, "http://127.0.0.1:9999/mcp");
  assert.equal(customUrl.client, undefined);
  assert.equal(resolveProfile("gmail", { GMAIL_CLIENT_ID: "id" }).id, "gmail");
});

test("Notion profile uses dynamic registration and explicit resource", () => {
  const profile = getNotionProfile();
  assert.equal(profile.id, "notion");
  assert.equal(profile.url, "https://mcp.notion.com/mcp");
  assert.equal(profile.resource, "https://mcp.notion.com/mcp");
  assert.deepEqual(profile.scopes, ["default"]);
  assert.equal(profile.registration, "auto");
});

test("generic profile accepts any allowed URL and optional client data", () => {
  const profile = getGenericProfile("https://service.example.com/mcp", {
    id: "service",
    client: { clientId: "pre-registered-client" },
  });
  assert.equal(profile.id, "service");
  assert.equal(profile.url, "https://service.example.com/mcp");
  assert.equal(profile.registration, "auto");
  assert.equal(profile.client?.clientId, "pre-registered-client");
  assert.throws(() => getGenericProfile("http://service.example.com/mcp"), /https/i);
});

test("resolveProfile resolves named profiles and generic URL objects", () => {
  const github = resolveProfile("github", {
    GITHUB_CLIENT_ID: "id",
    GITHUB_CLIENT_SECRET: "secret",
  });
  assert.equal(github.id, "github");
  const notion = resolveProfile("notion");
  assert.equal(notion.id, "notion");
  const generic = resolveProfile({ url: "http://127.0.0.1:8786/mcp" });
  assert.equal(generic.url, "http://127.0.0.1:8786/mcp");
  assert.equal(generic.id, "http://127.0.0.1:8786/mcp");
  assert.throws(() => resolveProfile("unknown-service"), /unknown/i);
});

test("ConnectionRegistry registers, resolves aliases, and lists profiles", () => {
  const registry = new ConnectionRegistry();
  const profile = getGenericProfile("https://service.example.com/mcp", { id: "service" });
  registry.register(profile);
  registry.addAlias("my-service", "service");
  assert.equal(registry.get("service")?.url, "https://service.example.com/mcp");
  assert.equal(registry.resolveAlias("my-service"), "service");
  assert.equal(registry.list().length, 1);
  assert.equal(registry.delete("service"), true);
  assert.equal(registry.get("service"), undefined);
});
