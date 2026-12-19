// Copyright contributors to the MCP Multipass project (Apache 2.0).

// Smoke check for the standalone mcp-server.exe: starts the exe on SMOKE_PORT,
// verifies /health, initialize, tools/list (9 tools), posts_list (3 posts),
// tasks_create/tasks_list, list_files (embedded sample files), echo and time.

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const exeName = process.platform === "win32" ? "mcp-server.exe" : "mcp-server";
const exePath = resolve(process.argv[2] ?? process.env.MCP_SERVER_EXE ?? resolve(scriptDir, "dist", exeName));
const port = Number(process.env.SMOKE_PORT ?? "8791");
const baseUrlIpv4 = `http://127.0.0.1:${port}`;

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function waitForHealth(timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrlIpv4}/health`);
      if (response.ok) {
        const body = await response.json();
        if (body && body.status === "ok") {
          return body;
        }
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error(`Server did not become healthy: ${String(lastError)}`);
}

async function rpc(id, method, params) {
  const response = await fetch(`${baseUrlIpv4}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  assert(response.ok, `RPC ${method} returned HTTP ${response.status}`);
  return await response.json();
}

async function main() {
  assert(existsSync(exePath), `Standalone server exe not found: ${exePath}`);
  const child = spawn(exePath, [], {
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += String(chunk);
  });
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });

  try {
    const health = await waitForHealth();
    assert(health.status === "ok", "health: missing status ok");
    assert(health.service === "custom-mcp-server", "health: unexpected service");
    assert(Array.isArray(health.tools) && health.tools.length === 9, `health: expected 9 tools, got ${health.tools?.length}`);
    console.log(`PASS: /health ok (${health.tools.length} tools)`);

    const init = await rpc(1, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "standalone-mcp-smoke", version: "1.0.0" },
    });
    assert(init.result?.serverInfo?.name === "custom-mcp-server", "initialize: unexpected serverInfo.name");

    const listed = await rpc(2, "tools/list", {});
    const tools = listed.result?.tools ?? [];
    assert(tools.length === 9, `tools/list: expected 9 tools, got ${tools.length}`);
    for (const expected of ["echo", "time", "list_files", "posts_list", "posts_get", "tasks_list", "tasks_create", "tasks_update", "tasks_delete"]) {
      assert(tools.some((tool) => tool.name === expected), `tools/list: missing tool ${expected}`);
    }
    console.log("PASS: tools/list returned 9 tools");

    const posts = await rpc(3, "tools/call", { name: "posts_list", arguments: {} });
    assert(posts.result?.isError !== true, "posts_list: unexpected isError");
    const postSummaries = JSON.parse(posts.result.content[0].text);
    assert(Array.isArray(postSummaries) && postSummaries.length === 3, `posts_list: expected 3 posts, got ${postSummaries.length}`);
    assert(postSummaries[0].id === "connect-anything", "posts_list: expected newest post first");
    console.log("PASS: posts_list returned 3 posts");

    const created = await rpc(4, "tools/call", { name: "tasks_create", arguments: { title: "Standalone smoke task", notes: "created by smoke.mjs" } });
    assert(created.result?.isError !== true, "tasks_create: unexpected isError");
    const task = JSON.parse(created.result.content[0].text);
    assert(task.id === "task-1" && task.title === "Standalone smoke task" && task.done === false, "tasks_create: unexpected task");

    const tasks = await rpc(5, "tools/call", { name: "tasks_list", arguments: {} });
    assert(tasks.result?.isError !== true, "tasks_list: unexpected isError");
    const taskList = JSON.parse(tasks.result.content[0].text);
    assert(taskList.length === 1 && taskList[0].id === task.id, "tasks_list: created task not listed");
    console.log("PASS: tasks_create/tasks_list work");

    const files = await rpc(6, "tools/call", { name: "list_files", arguments: { path: "." } });
    assert(files.result?.isError !== true, "list_files: unexpected isError");
    const filesText = files.result.content[0].text;
    assert(filesText.includes("hello.txt") && filesText.includes("subdir/"), "list_files: embedded sample files missing");
    const nested = await rpc(7, "tools/call", { name: "list_files", arguments: { path: "subdir" } });
    assert(nested.result?.isError !== true && nested.result.content[0].text.includes("nested.txt"), "list_files: nested sample file missing");
    const missing = await rpc(8, "tools/call", { name: "list_files", arguments: { path: "missing" } });
    assert(missing.result?.isError === true && missing.result.content[0].text.includes("Directory not found: missing"), "list_files: missing dir behavior changed");
    console.log("PASS: embedded sample-files listing works");

    const echo = await rpc(9, "tools/call", { name: "echo", arguments: { message: "hello standalone" } });
    assert(echo.result?.content?.[0]?.text === "hello standalone", "echo: wrong result");
    const time = await rpc(10, "tools/call", { name: "time", arguments: {} });
    assert(!Number.isNaN(Date.parse(time.result?.content?.[0]?.text)), "time: invalid timestamp");
    console.log("PASS: echo/time work");

    console.log("PASS: standalone MCP server smoke check");
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise((resolveStop) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolveStop();
        }, 2000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolveStop();
        });
        child.kill("SIGTERM");
      });
    }
    if (stderr.trim().length > 0) {
      console.error("Server stderr:", stderr.trim());
    }
    if (stdout.trim().length > 0) {
      console.log(`Server stdout: ${stdout.trim()}`);
    }
  }
}

main().catch((error) => {
  console.error("FAIL: standalone MCP server smoke check");
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
