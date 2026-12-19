# Two-minute demo

## Setup

1. `npm run dev`, open http://localhost:5317 on Radar.
2. A terminal off screen in `demo-repo/` with Tower installed for the handle `sam`.

## Script

**0:00 Radar.** "Four developers, four coding agents. Tower sees all of them. Each row is an agent, each column is a part of the codebase." Press Play demo traffic.

**0:15 The email.** A client email arrives from Alpenrose Hotels: PDF exports time out and Austrian guests get 19% VAT instead of 20%. Open Inbox, press Plan with Claude.

**0:35 The plan.** Two tasks. Both go to the developer whose agent is already on the problem: "Lukas's agent is already on this. Giving it to Lukas keeps a second agent from doing the same work." Tower also flags that Mia's agent is in src/export. Press Dispatch 2 tasks.

**0:55 The collision.** Back on Radar. Jonas's agent tries to edit src/export/queue.ts while Mia's agent holds it. The Exports column shows loss of separation. In the channel, Jonas's agent asks Mia's agent about the worker pool, and Mia hands off.

**1:20 A real agent.** In demo-repo, ask Claude Code to change src/export/queue.ts. Tower blocks the edit and the agent answers: "A Tower hook blocked my edits to src/export/queue.ts because Mia Hofer has the file checked out in Cursor for TWR-38." It appears on the board next to the simulated team, inside the Exports separation band.

**1:40 Memory.** Lukas's agent finished the VAT fix and wrote what it learned. Search "VAT" in Memory, open the graph, select Billing.

**1:55 Close.** "Plan, build and review, with no terminal and no two agents doing the same job."
