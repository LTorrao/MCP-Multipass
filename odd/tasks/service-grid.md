# Service grid: Telegram and Stack Overflow home boxes

## Specs

- S1: Home hero title becomes "Daily things over MCP" and the intro line becomes "This page is ordinary software loading live data over MCP from Hugging Face, GitHub, Telegram and Stack Overflow". User (verbatim): «change the title in the webpage from "Daily papers over MCP This page is ordinary software loading live data over MCP from the hosted Hugging Face MCP server."».
- S2 (amended by L4): Add a Bluesky box showing the top 10 trending topics (#hashtags). Server: `https://bluesky.caseyjhand.com/mcp` (public hosted cyanheads bluesky-mcp-server; anonymous read access; tool `bsky_get_trending {limit:10}` returning `structuredContent.trends[]`). No sign-in required.
- S3: Add a Stack Overflow box showing the 10 most recently commented posts. User-supplied server: `https://mcp.stackoverflow.com/` (official Stack Overflow MCP; OAuth authorization server at the origin root with DCR at `/register`; tools `so_search` and `get_content`). The server publishes no RFC 9728 well-known metadata; the SDK must fall back to synthesizing authorization-server endpoints from the resource URL origin.
- S4 (amended by L4, L6): Five service boxes (Hugging Face papers, GitHub repositories, Bluesky trends, Stack Overflow posts, Notion projects) are presented in a single 5x1 row (5 columns), each box with its own background colour inspired by the service (Hugging Face yellow, GitHub dark, Bluesky blue, Stack Overflow orange, Notion grey). The columns are wider relative to the page (the home container grows beyond the 720px article width) and the box text font is smaller than the article body.
- S5 (added by L6): A Notion box shows the user's top 10 most recent projects (recently viewed pages/databases) after sign-in. Server: `https://mcp.notion.com/mcp` (official hosted Notion MCP; OAuth 2.0 with RFC 9728/8414 metadata and dynamic client registration at `/register`; tool `notion-list-pages {source:"recent", limit:10}`). Sign-in/sign-out from the page; stable connection id `notion`. Chosen over `notion-search` date sorting because sorting/filtering by last-edited requires a Business/Enterprise plan; `notion-list-pages` recent works on every plan.
- S5: Each new box follows the established home-box pattern: env-overridable MCP URL (`TELEGRAM_MCP_URL`, `STACKOVERFLOW_MCP_URL`), silent vault reconnect under a stable connection id, interactive sign-in button with graceful unconfigured/unavailable states.

## Tasks

- T1 (S1,S4): RED tests for hero title and 2x2 grid markup in home rendering. Route: inline. Commit: feat(web-sample).
- T2 (S2): RED test + src/telegram.ts loader + render section + app wiring. Route: inline. Commit: feat(web-sample).
- T3 (S3): RED test + src/stackoverflow.ts loader + render section + app wiring. Route: inline. Commit: feat(web-sample).
- T4 (S3): SDK fallback for metadata-less authorization servers in packages/sdk-js + unit test. Route: inline. Commit: feat(sdk-js).
- T5 (S4): CSS service grid with brand colours. Route: inline. Commit: feat(web-sample).
- T6 (S1-S5): Docs, .env.example, smoke script updates; full web suite + run-all + smoke. Route: inline. Commit: docs/test.

## Log

- L1 (user, verbatim): «ok, but change the title in the webpage from "Daily papers over MCP This page is ordinary software loading live data over MCP from the hosted Hugging Face MCP server." to "Daily things over MCP This page is ordinary software loading live data over MCP from Hugging Face, GitHub, Telegram and Stack Overflow" and add a Telegram box (10 most recent chats) using https://github.com/mcp/mcp-telegram/mcp-telegram and a StackOverflow box (10 most recently commented posts) using https://github.com/mcp/com.stackoverflow.mcp/mcp, and present the 4 boxes in a 2x2 grid, each box with its own background colour inspired by the service it demonstrates.»
- L2: Both user-supplied GitHub URLs return 404; live probing identified the real hosted endpoints (S2, S3 above).
- L4 (user, verbatim): «actually, replace Telegram with Bluesky (top ten #hashtags) and actually use a 4x1 line (4 collumns)»
- L5: Probed `https://bluesky.caseyjhand.com/mcp` live (2026-12-18): anonymous initialize + `bsky_get_trending {limit:10}` return `structuredContent.trends[]` (displayName, description, link, postCount, category, status); no auth at all, matching the Hugging Face anonymous pattern.
- L3: Implementation status: T1-T6 done. sdk-js fallback tested RED->GREEN (packages/sdk-js/test/sdk-fallback.test.ts) against a fake metadata-less OAuth server; web suite 33/33 after updating the /api/profiles expectations in huggingface.test.ts for the two new profiles; service-grid tests 5/5 (10-chat/10-post limits asserted, sign-in/sign-out states asserted).
- L6 (user, verbatim): «Ok, please add a column and box for Notion, with a login/logout button, and with the top 10 most recent projects (https://mcp.notion.com/mcp). Additionally, the collumns should be larger (wider, relative to the page) and their text font smaller, please.»
- L7: Probed `https://mcp.notion.com/mcp` live (2026-12-18): 401 unauthenticated; full RFC 9728 protected-resource metadata (`resource_name: Notion MCP (Beta)`, scopes `default`) and RFC 8414 AS metadata (`/authorize`, `/token`, `/register`). Official docs: tool `notion-list-pages {source, limit 1-200, cursor}` returns `{type: "page"|"database", url, title?, icon?}`; `source: "recent"` ranks by recency of views.