# MVP Demo Video Script

Target length: 3–5 minutes. One take is fine; cuts between the browser clip and terminal clips are fine too.

The demo shows the six MVP criteria in one page with no AI model involved: multi-server connection, discovery, OAuth 2.1 PKCE + dynamic client registration, encrypted token vault, tool listing, and tool invocation across GitHub, Notion and a local custom MCP server.

## Before recording (checklist)

1. Web sample is running on `http://127.0.0.1:8800` (terminal: `node examples/web-sample/src/server.ts`).
2. Local custom MCP server is running on `http://127.0.0.1:8786/mcp` (terminal: `node examples/custom-mcp-server/src/server.ts`).
3. `examples/web-sample/.env.local` contains `GITHUB_CLIENT_SECRET`.
4. Browser has `http://127.0.0.1:8800` open and you are signed in to GitHub and Notion.
5. Optional: close extra tabs and notifications so the page fills the frame.

If you want a clean slate, click Disconnect on each connection in the page (or restart the server) and reconnect during the recording. Reconnecting GitHub is automatic; Notion asks for approval once more.

## Shot list

| # | On screen | Narration (suggested) |
| --- | --- | --- |
| 1 | Page `http://127.0.0.1:8800` loaded, Connections empty or listed | "This is the MCP Multipass web sample. One page, no AI model or AI service involved. The goal: connect several MCP servers, each with its own auth, and call their tools from one place." |
| 2 | Click **Notion**; browser goes to `app.notion.com` consent; sign in and approve; lands back on the callback page | "Notion is a remote MCP server that uses OAuth 2.1 with dynamic client registration. No client ID or secret is configured for it: the SDK discovers the OAuth metadata, registers itself, runs PKCE, and waits for the loopback callback on 127.0.0.1:8765." |
| 3 | Back on the page: Notion card shows *connected*, token stored + refreshable, expiry | "The access token is in the encrypted vault, with a refresh token. Nothing is written in plain text." |
| 4 | Click **Tools** on Notion; list renders (75 tools); pick `notion-get-self`, run it; result shows workspace name and user | "The client speaks MCP Streamable HTTP. It lists 75 Notion tools and calls notion-get-self, which returns the workspace and the signed-in user." |
| 5 | Click **GitHub**; consent page (already signed in) → approve; back on the page, connected; list tools (49); run `get_me`; result shows `LTorrao` | "GitHub uses a pre-registered OAuth App client from the environment file. Same flow: PKCE, loopback callback, encrypted token, tool list, tool call." |
| 6 | Click **Local custom MCP server (http://127.0.0.1:8786/mcp)**; connected without auth; list tools (`echo`, `time`, `list_files`); run `echo` with `hello live demo`; result `hello live demo` | "The same client connects to a plain local MCP server with no OAuth at all. Three servers, three auth situations, one interface." |
| 7 | Cut to terminal: `node tests/scripts/run-all.ts` scrolling, ends with 50 passing tests | "The whole thing is covered by the repository test suite: unit, integration, conformance, security and interop. Fifty tests pass locally." |
| 8 | Optional terminal cut: `dotnet run --project packages/sdk-dotnet/tests/McpMultipass.Sdk.Tests/McpMultipass.Sdk.Tests.csproj` ends 8/8; then the Unreal smoke line `MCP SMOKE TEST PASS: 3 tools; echo -> hello from unreal` | "The same flow exists as a C# SDK core subset with 8 passing tests, and as an Unreal Engine plugin with a smoke test that lists three tools and echoes a message. README has every command." |

## Terminal commands and expected output (for captions or cutaways)

TypeScript suites:

```
node tests/scripts/run-all.ts
```

Expected tail: `tests 50`, `pass 50`, `fail 0` (unit 32, integration 3, conformance 5, security 8, interop 2).

C# SDK tests:

```
dotnet run --project packages/sdk-dotnet/tests/McpMultipass.Sdk.Tests/McpMultipass.Sdk.Tests.csproj
```

Expected tail: `8 passed, 0 failed`.

Unreal smoke test (see `examples/unreal-sample/README.md` for the full command):

```
MCP SMOKE TEST PASS: 3 tools; echo -> hello from unreal
```

## Automated recording (training aid)

`scripts/demo-video/record.ts` builds a deterministic, offline narrated video of the same flow against the local custom MCP server and the OAuth test fixture (plus real terminal output from the TypeScript and C# test suites). It is used to train the live presentation.

```bash
npm install --prefix scripts/demo-video
node scripts/demo-video/record.ts
```

Outputs (gitignored) under `scripts/demo-video/out/`: `demo.mp4`, `demo.srt`, `narration.md`.

## After recording

Send the video link (YouTube unlisted, Loom, etc.) or the local file path. It gets added to the README and the feature document, followed by the final submission check.
