# MCP Multipass — Demo Rehearsal

Materials for the person rehearsing, presenting, or recording the MCP Multipass demo. Judges and reviewers do not need this file — everything they need is in `README.md`.

## Rehearsal aid: scripted demo recording

`scripts/demo-video/record.ts` builds a deterministic, offline narrated video of the MVP flow. It is a **rehearsal aid only** — the submission video is recorded live by a human presenter.

- It runs entirely offline against the local custom MCP server and the local OAuth test fixture, drives the web sample page with headless Chromium, and captures the real terminal output of the TypeScript and C# test suites.
- Narration uses the built-in Windows speech synthesizer (`System.Speech`, PowerShell) — a plain offline text-to-speech engine, **not an AI model or AI service**. No AI is involved anywhere in the recording pipeline or in the product itself.

Generate it with:

```bash
npm install --prefix scripts/demo-video
node scripts/demo-video/record.ts
```

Outputs (gitignored) under `scripts/demo-video/out/`: `demo.mp4` (~2m14s, 1280x720, narrated), `demo.srt` (subtitles), and `narration.md` (timed script). Requires Windows PowerShell speech synthesis and an installed Chromium/Chrome.

## Live presentation

The shot list, narration script, and expected outputs for the live presentation are in [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md). Follow its "Before recording" checklist, present the six MVP criteria in one page (multi-server connect, discovery, OAuth 2.1 PKCE, encrypted vault, tool listing, tool calling), and close with the repository test suites.
