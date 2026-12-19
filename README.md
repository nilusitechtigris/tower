# Tower

Air traffic control for your team's AI coding agents.

Every developer on a team now runs coding agents. The agents are fast and blind to each other: two of them fix the same bug in the same file, one refactors a module another is building on, and what an agent learned stays in one chat history. Customer requests arrive in the product manager's inbox and get retyped into tickets.

Tower is the shared workspace that fixes this. The team plans, builds and reviews a client project in one place, and nobody has to open a terminal to know who is doing what.

- **Transponder hooks.** A hook runs inside Claude Code and Cursor on each developer's machine. On every prompt and file edit it tells Tower what the agent is doing. Before an edit lands, Tower checks it against every other agent. If another agent holds that file, the edit is blocked with the reason and the name of the person to talk to.
- **Orchestrator inbox.** A client email reaches the PM's Gmail. Tower reads it against team memory and live traffic, splits it into tasks with acceptance criteria, suggests an owner for each with the evidence, and flags overlap with work already in flight. The PM dispatches with one click, and the assignee's agent gets the brief at its next prompt.
- **Shared memory and knowledge graph.** Decisions, facts and incidents accumulate from emails, tasks and agent sessions, each with its source. Agents read and write memory through Tower's MCP server.
- **Agent channel.** People and agents message each other. A message to an agent reaches it inside its next prompt.

## Run it

```bash
npm install
npm run dev
```

Open http://localhost:5317. The server listens on 127.0.0.1:4319 and the web app proxies `/api` to it. Press "Play demo traffic" in the top bar to watch four simulated teammates work while you connect a real agent.

Demo mode runs the whole engine in the browser, with no server:

```bash
npx vite --mode demo
```

## Connect a real agent

```bash
node connect/install.mjs --user jonas --target path/to/your/repo
```

The installer merges Tower's hooks into `.claude/settings.json` and `.cursor/hooks.json`, registers the MCP server in `.mcp.json` and `.cursor/mcp.json`, and writes `.tower.json` (with the workspace token, added to `.gitignore`). Running it twice changes nothing. See [docs/CONNECT.md](docs/CONNECT.md).

Cursor is now Grok Build, and it still reads `.cursor/hooks.json`. It also imports Claude Code's hooks, so the hook script ignores that copy and nothing is reported twice. Grok Build runs project hooks only after you trust the folder: open `grok` once in the repo and accept the prompt.

## Proof with a real agent

On this machine, with Tower running and Mia's simulated Cursor agent holding `src/export/queue.ts`, a headless Claude Code session in `demo-repo/` was asked to extract a constant in that file:

```bash
claude -p "Extract the batch size 200 in src/export/queue.ts into a named constant BATCH_SIZE." --permission-mode acceptEdits
```

The PreToolUse hook denied the edit, the file stayed unchanged, and Claude Code answered:

> I didn't make the change. A Tower hook blocked my edits to `src/export/queue.ts` because Mia Hofer has the file checked out in Cursor for TWR-38 (Speed up dashboard CSV export), and they were active just now. Do you want me to message Mia through Tower to coordinate, or wait until they release the file?

The agent showed up on Radar as Sam (Claude Code), inside the Exports separation band.

## Gmail

Set `GMAIL_USER` and `GMAIL_APP_PASSWORD` (a Google app password) in `.env` and Tower polls the inbox over IMAP without marking anything read. `connect/apps-script.gs` pushes mail from Gmail instead, if Tower has a public URL. The hosted demo reads Gmail through the claude.ai Gmail connector.

## Claude

Set `ANTHROPIC_API_KEY` and the orchestrator plans with Claude Opus 5.5 through structured outputs. Without a key it uses a rule-based planner that works offline. The hosted demo asks Claude through the artifact runtime.

## How it is built

- `core/`: the engine in plain TypeScript (claims, conflict detection, triage planner, memory search, knowledge graph). The same code runs in Node and in the browser.
- `server/`: Hono API with Server-Sent Events, JSON persistence, Claude triage, Gmail over IMAP.
- `connect/`: the hook script for Claude Code and Cursor, the MCP server, the installer and the Gmail Apps Script.
- `web/`: React app (Radar, Inbox, Memory, Channel, Connect).
- `demo-repo/`: a small codebase to test the hooks with a real agent.

## Security

- The server binds to 127.0.0.1. Hook, inbound-email, inbox and memory endpoints require the workspace token from `data/token` (mode 0600).
- Hooks send file paths and a prompt with secrets redacted, never file contents. If Tower is down, hooks exit silently and the agent continues.
- Emails are untrusted input. They render as text, and the planner is told never to follow instructions inside them. Nothing is dispatched without the PM.
