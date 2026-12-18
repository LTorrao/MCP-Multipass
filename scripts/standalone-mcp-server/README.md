# Standalone local MCP server (Windows exe)

Builds a self-contained Windows executable of the deterministic local custom MCP server (`examples/custom-mcp-server/src/server.ts`) for the packaged Unreal sample. The exe has the same 9 tools and HTTP/MCP behavior as the TypeScript source, needs no Node.js installation on the target machine, and carries its own copy of the `sample-files/` directory (embedded at build time).

## Build

Requires Node.js 24 on Windows x64 (the build copies the host `node.exe` and injects the Node single executable application blob with `postject`).

```bash
cd scripts/standalone-mcp-server
npm ci
npm run build
```

Dependencies (`esbuild`, `postject`) are pinned in `package.json` / `package-lock.json`, following the same pattern as `scripts/demo-video/`. Generated `build/`, `dist/` and `node_modules/` are gitignored.

The build:

1. Bundles `examples/custom-mcp-server/src/server.ts` and `tools.ts` with esbuild into a single CommonJS file. An esbuild plugin embeds the `sample-files/` directory tree so `list_files` works without companion files.
2. Generates a Node SEA preparation blob (`node --experimental-sea-config`).
3. Copies the host `node.exe` and injects the blob with `postject` (`NODE_SEA_BLOB` + the Node SEA sentinel fuse).

Default output: `scripts/standalone-mcp-server/dist/mcp-server.exe`. Use `node build.mjs --out <path>` to write elsewhere, for example:

```bash
node build.mjs --out "X:/MCP-Multipass/dist/unreal/Windows/McpServer/mcp-server.exe"
```

## Verify

```bash
cd scripts/standalone-mcp-server
npm run smoke
# or against a specific exe:
node smoke.mjs "X:/MCP-Multipass/dist/unreal/Windows/McpServer/mcp-server.exe"
```

`smoke.mjs` starts the exe on `SMOKE_PORT` (default `8791`), checks `/health`, `tools/list` (9 tools), `posts_list` (3 posts), `tasks_create`/`tasks_list`, embedded `list_files`, `echo` and `time`, then stops it.

## Environment

The exe honors the same environment variables as the source server: `PORT` / `MCP_PORT` (default `8786`, `MCP_PORT` wins) and `MCP_HOST` (default `127.0.0.1`). The packaged Unreal sample launches it with no arguments, so it listens on `http://127.0.0.1:8786/mcp`.

## Where it is packaged

`examples/unreal-sample/README.md` documents the game side. For the Windows release archive, place the exe at `dist/unreal/Windows/McpServer/mcp-server.exe` next to `UnrealSample.exe`, then rebuild `dist/MCP-Multipass-UnrealSample-Win64.zip` excluding `*.pdb`.
