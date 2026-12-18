import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const testFiles = [
  "packages/discovery/test/discovery.test.ts",
  "packages/oauth/test/oauth.test.ts",
  "packages/token-vault/test/token-vault.test.ts",
  "packages/mcp-client/test/mcp-client.test.ts",
  "packages/core/test/core.test.ts",
  "packages/sdk-js/test/sdk.test.ts",
  "examples/custom-mcp-server/test/gmail-server.test.ts",
  "examples/custom-mcp-server/test/mastodon-server.test.ts",
];

console.log(`[unit] running ${testFiles.length} package unit test files`);
const result = spawnSync(process.execPath, ["--test", ...testFiles], {
  cwd: repoRoot,
  stdio: "inherit",
});
if (result.error) {
  console.error(`[unit] failed to start test runner: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
