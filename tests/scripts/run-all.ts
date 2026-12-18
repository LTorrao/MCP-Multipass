import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const commands: Array<{ label: string; args: string[] }> = [
  { label: "unit", args: ["tests/scripts/run-unit.ts"] },
  {
    label: "integration",
    args: ["--test", "tests/integration/local-fixtures.test.ts", "tests/integration/sample-toolsets.test.ts"],
  },
  {
    label: "conformance",
    args: ["--test", "tests/conformance/mcp-conformance.test.ts"],
  },
  {
    label: "security",
    args: ["--test", "tests/security/security.test.ts"],
  },
  {
    label: "interop",
    args: ["--test", "tests/interop/interop.test.ts"],
  },
];

let failed = false;
for (const command of commands) {
  console.log(`\n=== ${command.label} ===`);
  const result = spawnSync(process.execPath, command.args, {
    cwd: repoRoot,
    stdio: "inherit",
  });
  if (result.error) {
    failed = true;
    console.error(`[${command.label}] failed to start: ${result.error.message}`);
  } else if (result.status !== 0) {
    failed = true;
    console.error(`[${command.label}] failed with exit code ${result.status ?? "unknown"}`);
  }
}

process.exit(failed ? 1 : 0);
