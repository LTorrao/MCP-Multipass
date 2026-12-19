import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { bakedEnvPlugin, computeBakedEnv } from "../../../scripts/standalone-web-sample/build.mjs";

test("computeBakedEnv bakes only non-empty GitHub credentials with process env winning", () => {
  const dotenv = [
    "# comment",
    "GITHUB_CLIENT_ID=from-dotenv",
    'GITHUB_CLIENT_SECRET="secret-from-dotenv"',
    "GITHUB_MCP_URL=https://example.invalid/mcp",
  ].join("\n");

  assert.deepEqual(
    computeBakedEnv(
      { GITHUB_CLIENT_ID: "test-client-id", GITHUB_CLIENT_SECRET: "" },
      dotenv,
    ),
    { GITHUB_CLIENT_ID: "test-client-id", GITHUB_CLIENT_SECRET: "secret-from-dotenv" },
  );

  assert.deepEqual(
    computeBakedEnv(
      { GITHUB_CLIENT_ID: "test-client-id", GITHUB_CLIENT_SECRET: "test-client-value" },
      dotenv,
    ),
    { GITHUB_CLIENT_ID: "test-client-id", GITHUB_CLIENT_SECRET: "test-client-value" },
  );

  assert.deepEqual(computeBakedEnv({}, "GITHUB_CLIENT_ID=\nGITHUB_CLIENT_SECRET=''"), {});
  assert.deepEqual(computeBakedEnv({}, ""), {});
});

test("bakedEnvPlugin replaces baked-env.ts with the build-time GitHub credentials", async () => {
  const plugin = bakedEnvPlugin({
    GITHUB_CLIENT_ID: "test-client-id",
    GITHUB_CLIENT_SECRET: "test-client-value",
  });
  let onLoad: ((args: { path: string }) => Promise<{ contents: string } | undefined>) | null = null;
  let filter: RegExp | null = null;
  plugin.setup({
    onLoad(options: { filter: RegExp }, callback: typeof onLoad) {
      filter = options.filter;
      onLoad = callback;
    },
  });
  assert.ok(filter);
  assert.ok(onLoad);
  assert.match("X:\\repo\\examples\\web-sample\\src\\baked-env.ts", filter);
  assert.match("/repo/examples/web-sample/src/baked-env.ts", filter);

  const result = await onLoad({ path: "X:\\repo\\examples\\web-sample\\src\\baked-env.ts" });
  assert.ok(result);
  assert.match(result.contents, /export const BAKED_ENV/);
  assert.match(result.contents, /"GITHUB_CLIENT_ID":"test-client-id"/);
  assert.match(result.contents, /"GITHUB_CLIENT_SECRET":"test-client-value"/);
});

test("committed baked-env.ts stays empty", async () => {
  const source = await readFile(
    fileURLToPath(new URL("../src/baked-env.ts", import.meta.url)),
    "utf8",
  );
  assert.match(source, /export const BAKED_ENV: Record<string, string> = \{\};/);
  assert.doesNotMatch(source, /GITHUB_CLIENT_ID|GITHUB_CLIENT_SECRET|test-client/);
});
