import {
  detectRegistrationMethod,
  discoverAuthorizationServerMetadata,
  discoverProtectedResourceMetadata,
} from "../../packages/discovery/src/index.ts";

const enabledAll = process.env.MCP_MULTIPASS_LIVE_INTEROP === "1";
const targets = [
  {
    name: "github",
    url: "https://api.githubcopilot.com/mcp/",
    enabled: enabledAll || process.env.MCP_MULTIPASS_LIVE_GITHUB === "1",
    expectDynamicRegistration: false,
  },
  {
    name: "notion",
    url: "https://mcp.notion.com/mcp",
    enabled: enabledAll || process.env.MCP_MULTIPASS_LIVE_NOTION === "1",
    expectDynamicRegistration: true,
  },
];

const active = targets.filter((target) => target.enabled);
if (active.length === 0) {
  console.log(
    "Skipping live interop metadata check. Set MCP_MULTIPASS_LIVE_INTEROP=1 (or MCP_MULTIPASS_LIVE_GITHUB=1 / MCP_MULTIPASS_LIVE_NOTION=1) to enable.",
  );
} else {
  let failed = false;
  for (const target of active) {
    try {
      const resourceMetadata = await discoverProtectedResourceMetadata(target.url);
      const issuer = resourceMetadata.authorization_servers?.[0];
      if (!issuer) {
        throw new Error(`${target.name}: protected-resource metadata did not advertise an authorization server`);
      }
      const asMetadata = await discoverAuthorizationServerMetadata(issuer);
      const method = detectRegistrationMethod(asMetadata);
      console.log(`[${target.name}] resource: ${resourceMetadata.resource}`);
      console.log(`[${target.name}] issuer: ${asMetadata.issuer}`);
      console.log(`[${target.name}] authorization_endpoint: ${asMetadata.authorization_endpoint}`);
      console.log(`[${target.name}] token_endpoint: ${asMetadata.token_endpoint}`);
      console.log(
        `[${target.name}] registration_endpoint: ${asMetadata.registration_endpoint ?? "(none; pre-registered client required)"}`,
      );
      console.log(`[${target.name}] detected registration method: ${method}`);
      if (target.expectDynamicRegistration) {
        if (method !== "dynamic") {
          throw new Error(`${target.name}: expected dynamic client registration support in AS metadata`);
        }
      } else if (method !== "none") {
        throw new Error(`${target.name}: expected no dynamic registration endpoint in AS metadata`);
      }
    } catch (error) {
      failed = true;
      console.error(`[${target.name}] live metadata discovery failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failed) process.exitCode = 1;
}
