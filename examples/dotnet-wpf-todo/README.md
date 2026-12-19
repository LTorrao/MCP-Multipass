# Multipass Todo — WPF desktop sample

A desktop todo-list app (WPF, .NET 9) that feels like a normal local task manager, with GitHub sign-in (device flow) through the native C# SDK (`packages/sdk-dotnet`). No AI model or AI service is involved.

## Features

- Clean todo window: add a task (title + optional notes), toggle done (strikethrough styling), delete, open/done counts in the status bar.
- Local persistence: tasks are stored as JSON in `%LOCALAPPDATA%\McpMultipass.WpfTodo\tasks.json`. The app works fully offline; edits and deletes are tracked as pending changes.
- Integrations panel: a single **GitHub (device flow)** box — one button that toggles between **Sign in with GitHub** and **Sign out**, the sign-in state, and the user code while approving.
- Sync engine (non-UI, via the `tasks_*` tools on a local MCP server; exercised by the test suite):
  1. Push pending remote deletes (`tasks_delete`).
  2. Push locally-dirty tasks: new ones via `tasks_create` (plus `tasks_update` if already done), edited ones via `tasks_update`.
  3. Pull `tasks_list` and merge remote changes into the local store; new remote tasks are added locally.
  4. Remove local copies of tasks that were deleted on the server.
- GitHub sign-in (device flow): the Integrations panel runs the OAuth 2.0 Device Authorization Grant (RFC 8628) using the public OAuth App client id — no client secret and no loopback callback. It shows the user code and `https://github.com/login/device`, opens the browser, polls until approved, and reuses a stored token on the next launch. **Sign out** clears the stored token.
- Tokens (when a server requires OAuth) are stored encrypted in a per-app vault at `%LOCALAPPDATA%\McpMultipass.WpfTodo\vault\` (`vault.key`, `vault.json`). The local custom MCP server needs no authorization.

## Prerequisites

- Windows with the .NET 9 SDK (WPF) installed.
- Node.js (for the local custom MCP server).

## Run

From the repository root, one command:

```bash
dotnet run --project examples/dotnet-wpf-todo
```

The app works fully offline; tasks are saved locally. Sign in with GitHub from the Integrations panel when you want a live connection.

## Build and tests

```bash
dotnet build examples/dotnet-wpf-todo
dotnet run --project examples/dotnet-wpf-todo/McpMultipass.WpfTodo.Tests/McpMultipass.WpfTodo.Tests.csproj
```

The test project runs offline and deterministically: it spawns `examples/custom-mcp-server/src/server.ts` on a free loopback port, uses a temporary task store and vault directory, and verifies local persistence, offline behavior, connection/tool listing, push/pull/delete sync, auto-start with cleanup, reuse of an existing server, and GitHub device-flow sign-in (pending -> approved polling, vault storage, token reuse, sign-out). Test scratch lives in the system temp directory.

## Project layout

| Path | Purpose |
|---|---|
| `TodoTask.cs` | Task model (local id, remote id, title, notes, done, dirty flag). |
| `TaskStore.cs` | Non-UI local store with JSON persistence and pending-change tracking. |
| `TaskSyncService.cs` | Non-UI sync engine built on the C# SDK (`Multipass`, `TokenVault`). |
| `LocalMcpServer.cs` | Auto-starts/reuses the bundled local custom MCP server for the default URL. |
| `GitHubSignInService.cs` | Non-UI GitHub device-flow sign-in; stores the token in the app vault. |
| `MainWindow.xaml` / `.xaml.cs` | Todo window, Integrations panel, and status bar. |
| `McpMultipass.WpfTodo.Tests/` | Offline console test runner (no test framework dependency). |
