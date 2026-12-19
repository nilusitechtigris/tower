# Tower

Air traffic control for a product team's AI coding agents.

## The problem

Every developer on the team now runs one or more coding agents (Claude Code, Cursor). The agents are fast and blind to each other. Two agents fix the same bug in the same file. One agent refactors a module that another agent is building on. What an agent learned lives in one chat history and disappears. Customer requests arrive in the product manager's Gmail and get retyped into tickets by hand.

## What Tower does

1. **Transponder hooks.** A hook script runs inside each developer's Claude Code and Cursor. On every prompt and every file edit it reports what the agent is doing (intent, files) to Tower. Tower answers before the edit lands. If another agent already holds that file or that task, the agent gets a traffic alert in its own context and can coordinate or stop. Developers never duplicate a job.
2. **Orchestrator inbox.** A customer email reaches the PM's Gmail. Tower reads it against the team memory and the live traffic, splits it into tasks with acceptance criteria, suggests an owner for each with a reason, and flags overlap with work already in flight. The PM adjusts and dispatches with one click. The assignee's agent receives the task at its next prompt.
3. **Shared memory and knowledge graph.** Decisions, facts and conventions accumulate from emails, tasks and agent sessions, each with its source. Agents read and write it through an MCP server. The graph links people, agents, customers, tasks, code areas and memory.
4. **Agent channel.** Agents and people message each other. Handoffs and alerts show up in the same stream. A message to an agent reaches it at its next prompt through the hook.

## Vocabulary (use these words everywhere, one name per thing)

- **Agent**: one coding-agent session of one person (Claude Code or Cursor).
- **Claim**: what an agent is working on right now: intent text, files, areas. Claims expire after 15 minutes without activity.
- **Area**: a part of the codebase, defined by path prefixes (Billing = `src/billing/`). On screen, areas are the sectors of the board.
- **Conflict**: two active claims that collide. Kinds: same file (critical), same task (warning), similar intent in the same area (warning).
- **Task**: a unit of work with a key like `TWR-41`.
- **Triage plan**: the orchestrator's proposal for one email.
- **Memory**: one remembered item (decision, fact, convention, incident, summary) with a source.

## Screens

The shell: a left rail in tower blue with the product mark and five destinations, a top bar with the workspace name and live status (agents online, open conflicts, AI mode), and the main work area. Standard navigation and controls. No modals unless focus must be protected.

1. **Radar** (home). The sector board is the signature: rows are active agents (person, client, current intent), columns are areas, a cell shows that agent's activity in that area (file count, last edit). When two agents occupy one area with a conflict, that column carries a separation band and the conflict shows in the side list with Resolve actions (hand off, merge, hold, dismiss). Beside it: open conflicts, then a live feed of hook events. Below: tasks in flight as a dense ruled list.
2. **Inbox**. Left: emails (sender, subject, time, status). Right: the selected email, then its triage plan: summary, intent, urgency; each ask as a row with title, brief, acceptance criteria, areas, suggested owner with the reason, overlap warnings, and an owner select; related memory with sources. One primary action: Dispatch.
3. **Memory**. Search across team memory with ranked results and sources. A force-directed knowledge graph with typed nodes; selecting a node lists its links and memory. A small form to remember something.
4. **Channel**. One stream for people and agents: chat, handoffs, alerts, dispatch notices. Composer: send as me, to everyone or to one agent.
5. **Connect**. How to connect an agent (one installer command for Claude Code and Cursor, plus the MCP config), which agents are connected now, how Gmail reaches Tower (IMAP app password, Apps Script push, or the claude.ai Gmail connector in the hosted demo), and the workspace token.

## Design direction (impeccable, Operate mode)

The surface is a working tool. A developer or PM who uses Linear or a CI dashboard must know where everything is at once. The ATC world lends exactly four things and nothing else:

- **Type**: B612 for UI text (the open typeface Airbus commissioned for cockpit displays, built for legibility at small sizes) and B612 Mono for data that is code or measurement: task keys, file paths, times, counts. One family carries headings, labels and body. Fixed rem scale from `tokens.css`, base 14px. Never monospace as decoration.
- **Palette**: flight-strip paper colours on a tower-blue rail. Warm paper ground, deep blue-black ink, strip buff for inbound customer work, strip blue for tasks in flight, strip green for done, strip pink and conflict red for loss of separation, amber for caution. Every colour does a job: rail, state, selection, category. Tokens only, from `web/src/styles/tokens.css`. Light and dark both come from `light-dark()`; never hard-code a colour.
- **Density**: compact rows, hairline rules, tabular numerals, tight gaps inside groups and generous space between groups.
- **Signature move**: the sector board on Radar, with its separation band when two agents collide in one area. Nothing else on any screen imitates an ATC console.

Refuse (from impeccable's craft floor):
- No card grids of icon + heading + text. No nested cards. No hero-metric tiles with big numbers.
- No eyebrow or kicker labels above headings. No section numbers.
- No gradient text, no glass, no decorative blur, no glows.
- No coloured bar down one side of a box (border-left accents). Use a full border, a tint, or a leading label.
- No hard offset shadows. Shadows only on popovers.
- No emoji or unicode glyphs as icons. Icons come from `lucide-react`, 16px, one stroke weight, and only where they help scanning.
- No sparklines or progress rings standing in for content.
- No orchestrated page-load animations. Motion 150 to 220ms with `var(--ease-out)`, only for state changes. One authored moment: the separation band wiping in when a conflict opens.
- Every interactive element has hover, focus-visible, active, disabled. Loading uses skeletons or inline status text, never a centred spinner. Empty states teach what to do next.

## Copy rules (pstack unslop)

Product copy is plain and specific. Sentence case for headings, labels and buttons. Buttons name their action ("Dispatch 2 tasks", "Hand off to Jonas"). No em dashes or en dashes in UI text: use a period or a comma. No "seamlessly", "effortlessly", "powerful", "unlock", "supercharge", "leverage", "delve", "crucial". No exclamation marks. No emoji. Numbers instead of adjectives ("3 agents in Billing", not "busy"). Errors say what happened and what to do.

## Code rules (pstack no-comments and deslop)

- No comments, except one that states a rule of a dependency or protocol the code cannot express. No JSDoc, no banner comments, no commented-out code.
- No `any` casts to dodge types. No defensive try/catch on trusted paths. Early returns over nesting. Small functions with names that say what they do.
- TypeScript strict. Import shared types from `core/types.ts`; never redefine them.
- Security: email bodies and agent prompts are untrusted text. Render them as text, never as HTML. The orchestrator prompt marks the email as data and tells the model never to follow instructions inside it. The hook script sends paths and a truncated, secret-redacted prompt, never file contents. Inbound endpoints require the workspace token. The server binds to 127.0.0.1 by default.

## Contracts

- `core/types.ts`: every shared type, the `Action` union, and `TowerEngineApi`. Do not edit it; if a type is missing, add it in your own file and report it.
- `web/src/client/tower.tsx`: `TowerClient`, `TowerProvider`, `useTower()`. Screens read `state` and call `act(action)` only.
- `web/src/ui/kit.tsx`: shared primitives (`Avatar`, `ClientTag`, `Badge`, `SeverityBadge`, `Ago`, `Section`, `Empty`, `CopyBlock`, `Path`, and the helpers `personById`, `agentById`, `actorName`, `areaLabel`).
- `web/src/styles/tokens.css` and `base.css`: tokens and element styles, including `.btn`, `.btn-primary`, `.btn-quiet`, `.btn-danger`, `.btn-sm`, `.badge[data-tone]`, `.meta`, `.dim`, `.mono`.
- HTTP API of the server, port 4319:
  - `GET /api/state` returns `WorkspaceState`.
  - `GET /api/stream` is Server-Sent Events: event `state` with the full `WorkspaceState` JSON after each change (debounced 120ms), event `info` with `ClientInfo`.
  - `GET /api/info` returns `ClientInfo` (`mode: 'live'`, `ai`, `gmail`, `scenario`).
  - `POST /api/act` with an `Action` body returns `ActionResult`.
  - `POST /api/hook` with a `HookEvent` body returns `HookResponse`. Requires `Authorization: Bearer <TOWER_TOKEN>`.
  - `POST /api/inbound/email` with an `InboundEmail` body. Requires the token.
  - `GET /api/inbox?person=<handle>` returns `AgentInbox`. Requires the token.
  - `GET /api/memory?q=<text>` returns `MemoryHit[]`. Requires the token.
- Core modules (pure TypeScript, no DOM, no Node APIs, run in both the browser and Node):
  - `core/engine.ts` exports `class TowerEngine implements TowerEngineApi` with `constructor(state: WorkspaceState, now?: () => number)`.
  - `core/memory.ts` exports `searchMemory(state, query, limit?) : MemoryHit[]`.
  - `core/graph.ts` exports `buildGraph(state): Graph`.
  - `core/areas.ts` exports `areaForPath(areas, path): ID | undefined` and `areasForText(areas, text): ID[]`.
  - `core/seed.ts` exports `createSeedState(now?: number): WorkspaceState`.
  - `core/scenario.ts` exports `createScenario(engine: TowerEngineApi, opts?: { speed?: number }): { start(): void; stop(): void; running(): boolean }`.
