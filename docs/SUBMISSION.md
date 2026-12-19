# Submission answers

Challenge: Imploa, Beyond the Terminal.

## Project name

Tower

## One-line pitch (140 characters max)

Tower is air traffic control for AI coding agents. Client emails become planned tasks, and hooks stop two agents building the same thing.

## What it does and how (1000 characters max)

A team where every developer runs Claude Code or Cursor has a new problem: the agents are blind to each other. Tower is the shared workspace that sees all of them. A hook in each agent reports its intent and files on every prompt and edit. Before an edit lands, Tower checks it against every other agent and blocks a collision with the reason and who to talk to. A client email in the PM's Gmail becomes a plan: Claude reads it against team memory and live traffic, splits it into tasks, suggests owners with evidence and flags overlap with work in flight. When a teammate's agent is already on the problem, Tower gives the task to that teammate instead of starting a duplicate. The PM dispatches with one click and the brief reaches the assignee's agent at its next prompt. Agents read and write a shared memory and knowledge graph through Tower's MCP server, and message each other in one channel. The PM plans, the agents build, and the team reviews, all without a terminal.

## Notes for judges

- Start with "Play demo traffic" on Radar: four simulated teammates work, two of them collide in Exports, and the sector board shows the loss of separation.
- Inbox: plan the Alpenrose Hotels email, then dispatch. Watch the tasks appear on Radar and the dispatch message reach the agents.
- The hooks are real. `node connect/install.mjs --user <you> --target <repo>` connects Claude Code and Cursor; `demo-repo/` is a small codebase to try it on.
