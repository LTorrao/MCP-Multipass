# MCP Multipass — Live Presentation Script

3:30 target (hard max 4:00). Four parts, mapped to the judging criteria. Companion to `docs/DEMO_SCRIPT.md` (video) and `README.md` (judge evidence).

## Timing at a glance

| Part | Time | Judging criteria |
| --- | --- | --- |
| 1. User and problem | 0:00–1:05 | Business value (30%), Market readiness (25%) |
| 2. Design + how Nexus was used | 1:05–2:05 | Technical execution (20%) |
| 3. Live run with a real input | 2:05–3:05 | Presentation and demonstration (20%), Documentation (5%) |
| 4. Favorite Nexus feature | 3:05–3:35 | Close |

Spoken text below is ~500 words at a calm ~150 wpm. `[brackets]` are the only things to fill in before you present.

## Before you walk on stage

1. Two terminals already open and running:
   - `node examples/custom-mcp-server/src/server.ts` (port 8786)
   - `node examples/web-sample/src/server.ts` (port 8800)
2. Browser tab open on `http://127.0.0.1:8800`, signed in to GitHub and Notion.
3. `examples/web-sample/.env.local` has `GITHUB_CLIENT_SECRET`; Notion needs no credentials.
4. A second browser tab on `README.md` "Run the MVP locally" for the documentation beat.
5. Fallback if the venue network dies: the local custom server on 8786 works offline; the Windows zips (`MCP-Multipass-WebSample-Win64.zip`, `MCP-Multipass-WpfRepos-Win64.zip`) need no Node or .NET.

---

## Part 1 — User and problem (0:00–1:05)

> Hi, I'm [your name]. My user is a small startup — a team shipping a blog, a SaaS dashboard, or a game — whose customers already live in GitHub, Notion, or any other service that exposes an MCP server. Today every one of those integrations is bespoke work: a provider-specific OAuth flow, token storage, refresh logic, and an API client — per provider, per language, forever.
>
> MCP solved that for AI agents. But a normal website, a C# desktop app, or an Unreal game can't use it without putting an AI model in the middle.
>
> MCP Multipass fixes that: one SDK that treats MCP as the USB-C of application connectivity — discovery, authorization, secure token storage, and tool calls for any compatible MCP server, with no AI required.
>
> This isn't a mockup. It's a working MVP on `main`: a TypeScript reference SDK with zero external dependencies, a native C# SDK, a native Unreal C++ plugin, and three samples that connect to real GitHub, real Notion, and a local server. A startup could embed it today: add one URL, and every new MCP server the ecosystem ships becomes a service your app can already use.

*Point at the README "What the MVP proves" list — six criteria — then move to Part 2.*

## Part 2 — Design and how Nexus was used (1:05–2:05)

> Architecturally it's six small packages — core, discovery, OAuth, MCP client, token vault, and the SDK facade — mirrored as native SDKs in .NET and Unreal C++. One flow: give it a URL; it reads protected-resource metadata, finds the authorization server, picks a registration method — dynamic registration where supported, a pre-registered client where not — runs OAuth 2.1 with PKCE and state, catches the loopback callback, stores tokens encrypted per connection in the vault, refreshes them, then lists and calls tools. Criterion six is the proof: a new compatible server connects by URL with zero provider-specific code.
>
> I built this with a coding agent — Gentle Shell, the Pi harness — running on Fireworks Nexus. I drove it through Organic Driven Development: a feature document with eight specs and ten tasks, test-first against a local OAuth fixture so every test runs offline, and workers given narrow edit surfaces per task. Nexus held those six criteria across three languages in one session. [Optional one concrete detail from your own run — e.g. "the C# SDK core subset landed in one task and its nine tests went green in one pass."]

*Show `odd/tasks/mvp-sprint.md` briefly (specs S1–S8, tasks T1–T10 with commits).*

## Part 3 — Live run with a real input (2:05–3:05)

*Screen: browser at `http://127.0.0.1:8800`.*

> Three servers, three auth situations, one interface. First, the local custom MCP server — no auth at all.

1. In **Connect by URL**, enter `http://127.0.0.1:8786/mcp` → Connect.
2. Click **Tools** → `echo`, `time`, `list_files` appear.
3. Run `echo` with the real input `hello live demo` → result comes back unchanged.

> That's a real MCP tool call with no AI in the loop. Now Notion — a remote MCP server that uses OAuth 2.1 with dynamic client registration. No client ID or secret is configured for it.

4. Click the **Notion** preset → approve in the browser → land back on the callback page.
5. Notion card shows connected, token stored + refreshable — never the token value.
6. Click **Tools** → about 75 tools; run `notion-get-self` → your workspace and user come back.

> The SDK discovered Notion's metadata, registered itself, ran PKCE with a loopback callback, and put the tokens in the encrypted vault. GitHub is the same flow with a pre-registered OAuth App client — and the same SDK drives a C# app and an Unreal plugin.

*Optional if time: click GitHub → Tools → `get_me` → your handle.*

> Every command is in the README, with a newcomer walkthrough in `GUIDEME.md` and the suite in `tests/`: fifty TypeScript tests, eight C# tests, and an Unreal smoke test that lists nine tools and echoes a message — all reproducible offline.

*Cut to terminal: `node tests/scripts/run-all.ts` → ends `tests 50 / pass 50 / fail 0`.*

## Part 4 — Favorite Nexus feature (3:05–3:35)

> My favorite feature about Fireworks Nexus is how it holds a long, precise spec across a multi-language codebase without drifting. In one session it moved from the TypeScript SDK to a native C# SDK to an Unreal C++ plugin and kept the same six acceptance criteria — PKCE, vault encryption, tool calls — consistent in all three, with tests that actually pass.
>
> MCP Multipass is on GitHub, the release zips run with no setup, and the README has every command to reproduce what you just saw. Thank you.

---

## Likely questions (one-line answers)

| Question | Answer |
| --- | --- |
| Is an AI model involved at runtime? | No. The protocol is MCP; the client is ordinary code. AI is only one possible consumer of MCP. |
| Where do tokens live? | Per-connection encrypted vault (`vault.key` + `vault.json` under the app's vault dir); never logged or shown. |
| Which providers are proven? | GitHub (pre-registered OAuth App + device flow in C#), Notion (dynamic client registration), and a local no-auth MCP server. |
| What if a server has no dynamic registration? | The SDK falls back to a pre-registered client from configuration — GitHub is the live proof. |
| What's next? | More native SDKs, UI components, and a capability schema — out of scope for this sprint, listed in the README. |
