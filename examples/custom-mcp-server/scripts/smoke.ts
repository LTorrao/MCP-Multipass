import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const serverPath = fileURLToPath(new URL("../src/server.ts", import.meta.url));
const port = Number(process.env.SMOKE_PORT ?? "8791");
const baseUrl = `http://127.0.0.1:${port}`;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

async function waitForHealth(timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) {
        const body = await response.json();
        if (body && body.status === "ok") {
          return;
        }
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Server did not become healthy: ${String(lastError)}`);
}

async function rpc(id: number, method: string, params?: unknown): Promise<any> {
  const response = await fetch(`${baseUrl}/mcp`, {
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

async function main(): Promise<void> {
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });

  try {
    await waitForHealth();

    const health = await fetch(`${baseUrl}/health`);
    assert(health.ok, `Health endpoint returned ${health.status}`);
    const healthBody = await health.json();
    assert(healthBody.status === "ok", "Health payload missing status ok");

    const init = await rpc(1, "initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "custom-mcp-smoke", version: "1.0.0" },
    });
    assert(init.jsonrpc === "2.0", "initialize: missing jsonrpc 2.0");
    assert(init.id === 1, "initialize: id mismatch");
    assert(typeof init.result?.protocolVersion === "string", "initialize: missing protocolVersion");
    assert(init.result?.serverInfo?.name === "custom-mcp-server", "initialize: unexpected serverInfo.name");
    assert(typeof init.result?.capabilities?.tools === "object", "initialize: missing tools capability");

    const initialized = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    assert(initialized.status === 202, `notifications/initialized returned ${initialized.status}`);

    const listed = await rpc(2, "tools/list", {});
    const toolNames: string[] = (listed.result?.tools ?? []).map((tool: any) => tool.name);
    for (const expected of ["echo", "time", "list_files"]) {
      assert(toolNames.includes(expected), `tools/list: missing tool ${expected}`);
    }
    for (const tool of listed.result?.tools ?? []) {
      assert(tool.inputSchema && tool.inputSchema.type === "object", `tools/list: invalid schema for ${tool.name}`);
    }

    const echo = await rpc(3, "tools/call", {
      name: "echo",
      arguments: { message: "hello mcp" },
    });
    assert(echo.result?.isError !== true, "tools/call echo: unexpected isError");
    assert(echo.result?.content?.[0]?.type === "text", "tools/call echo: missing text content");
    assert(echo.result.content[0].text === "hello mcp", "tools/call echo: wrong text");

    const time = await rpc(4, "tools/call", { name: "time", arguments: {} });
    assert(time.result?.isError !== true, "tools/call time: unexpected isError");
    const timeText = time.result?.content?.[0]?.text;
    assert(typeof timeText === "string" && !Number.isNaN(Date.parse(timeText)), "tools/call time: invalid timestamp");

    const files = await rpc(5, "tools/call", { name: "list_files", arguments: { path: "." } });
    assert(files.result?.isError !== true, "tools/call list_files: unexpected isError");
    const filesText = files.result?.content?.[0]?.text ?? "";
    assert(filesText.includes("hello.txt"), "tools/call list_files: expected hello.txt in listing");

    const unknownMethod = await rpc(6, "does/not/exist", {});
    assert(unknownMethod.error?.code === -32601, "unknown method: expected -32601");

    console.log("PASS: custom MCP server smoke check");
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 2000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        child.kill("SIGTERM");
      });
    }
    if (stderr.trim().length > 0) {
      console.error("Server stderr:", stderr.trim());
    }
  }
}

main().catch((error) => {
  console.error("FAIL: custom MCP server smoke check");
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
