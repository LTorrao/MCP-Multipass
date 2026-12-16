# AGENTS.md — Repository conventions for AI coding agents

Conventions for any AI coding agent working in this repository.

## Workflow: ODD

This project uses ODD. The authoritative sprint scope, specs, tasks, and decision log live in [`odd/tasks/mvp-sprint.md`](odd/tasks/mvp-sprint.md). Read the entire feature document up to `## Log` before making changes. Specs `S1`–`S8` there are authoritative over any summary; `README.md` is the authoritative project brief.

- Work only within the task's allowed edit surfaces; do not widen scope.
- Preserve unrelated tracked and untracked files.
- Do not commit, stage, push, or publish unless explicitly instructed by the task owner.
- Keep the ODD log and task status accurate when instructed.

## Language and style

- All code, comments, documentation, commit messages, and DEVLOG entries are in **English**.
- Markdown: concise and technical. Prefer tables and short lists; avoid duplication between docs — cross-reference instead.
- Ground documentation in `README.md` and the feature document specs; do not invent provider-specific APIs or unverified claims.

## License

- Apache 2.0 (`LICENSE`). All contributed code and docs are under Apache 2.0; do not add conflicting license headers.

## Monorepo layout

```
packages/    # TypeScript reference SDK (core, mcp-client, oauth, discovery, token-vault, sdk-js)
examples/    # web (TypeScript), csharp, unreal, custom-mcp-server
tests/       # unit, integration, conformance, interoperability, security
docs/        # ARCHITECTURE, SPECIFICATION, SECURITY_MODEL, CAPABILITY_SCHEMA
odd/         # ODD feature/task tracking
```

- The long-term target tree is in `README.md`; only sprint-scope packages are built now. Do not create post-sprint packages (OIDC, registry, capability-schema, gateway, UI frameworks, other SDKs) without an explicit task.
- Native C# and C++ Unreal deliverables are native in their own toolchains; do not embed another language runtime.
- Keep provider-specific code out of the SDK: criterion S3.6 requires connecting a compatible MCP server by URL with no provider-specific integration code.

## Testing expectations

- ODD test-first by default for behavior changes: add behavior-level tests (RED), implement the minimum change (GREEN), preserve existing behavior, then refactor.
- Tests must be deterministic and runnable offline via the local custom MCP server and local OAuth test fallback; do not require real GitHub/Notion credentials for deterministic tests.
- Use the test directories by concern: `tests/unit`, `tests/integration`, `tests/conformance`, `tests/interoperability`, `tests/security`.
- Run focused tests first; report observed results honestly. Never claim RED/GREEN evidence that was not observed.
- Test scratch state lives in a fresh system temp directory outside the worktree.

## Secrets

- **Never commit credentials, tokens, client secrets, private keys, or `.env` files.**
- Local secrets live in gitignored env files (`.env`, `.env.*`, `*.local`); commit only `.env.example` templates with placeholder values.
- Never include real tokens or secrets in docs, tests, DEVLOG, logs, or error messages.
- No AI model or AI service is part of any MVP flow; do not introduce AI dependencies.
