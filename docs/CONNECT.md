# Connect agents to Tower

Tower learns what each coding agent is doing from a small hook script (the transponder) that runs inside Claude Code and Cursor, and from an MCP server the agent can call. This guide sets both up for one developer in one repo.

## Install

Start Tower first (`npm run dev` in the Tower checkout). On first start it writes the workspace token to `data/token`.

Then run the installer from the repo you work in:

```sh
node /path/to/tower/connect/install.mjs --user jonas
```

| Option | Default | What it sets |
| --- | --- | --- |
| `--user` | required | Your handle in Tower, for example `jonas` |
| `--url` | `http://127.0.0.1:4319` | Where Tower runs |
| `--token` | `TOWER_TOKEN`, else `data/token` of the checkout | Workspace token |
| `--target` | current folder | The repo to connect |
| `--clients` | `claude,cursor` | Which agents to connect |

The installer writes 6 files in the target repo. It merges into existing files and keeps every entry it did not create. Running it again changes nothing.

| File | Contents |
| --- | --- |
| `.tower.json` | `url`, `token`, `user`. Mode 600, added to `.gitignore` |
| `.claude/settings.json` | 5 Claude Code hooks |
| `.mcp.json` | The `tower` MCP server for Claude Code |
| `.cursor/hooks.json` | 5 Cursor hooks |
| `.cursor/mcp.json` | The `tower` MCP server for Cursor |
| `.gitignore` | The line `.tower.json` |

Restart Claude Code or Cursor in the repo afterwards. Claude Code asks once to approve the `tower` MCP server. Commands use absolute paths to this checkout, so run the installer again if you move it.

Each developer runs the installer on their own machine with their own handle. The hook reads `TOWER_URL`, `TOWER_TOKEN` and `TOWER_USER` from the environment first, then the nearest `.tower.json` above the working folder.

## What each hook does

| Moment | Claude Code | Cursor | Tower receives | The agent gets back |
| --- | --- | --- | --- | --- |
| Session starts | `SessionStart` | `sessionStart` | `session_start` | Its tasks, unread messages and traffic as context |
| Prompt sent | `UserPromptSubmit` | `beforeSubmitPrompt` | `prompt` with the redacted prompt | Claude Code: traffic alerts and messages next to the prompt. Cursor: nothing, the prompt always goes through |
| Before an edit | `PreToolUse` on Edit, Write, MultiEdit, NotebookEdit | `preToolUse` on Write | `pre_edit` with the file paths | The edit is blocked with the reason when another agent holds the file. Otherwise Claude Code may get a warning as context |
| After an edit | `PostToolUse` on the same tools | `afterFileEdit` | `post_edit` with the file paths | Claude Code: context. Cursor: nothing |
| Agent stops | `Stop` | `stop` | `stop` | Nothing |

The hook fails open. When Tower is down, slower than 1.5 seconds, or not set up for the repo, the hook exits 0 with no output and the agent carries on as if Tower did not exist.

Cursor notes:

- Cursor also runs the Claude Code hooks in `.claude/settings.json`. The hook ignores those runs, so each Cursor event reaches Tower once, through `.cursor/hooks.json`. Keep `cursor` in `--clients` to connect Cursor.
- Cursor can block an edit but cannot add context to a prompt or after an edit. A Cursor agent hears from Tower at session start, when an edit is blocked, and through the MCP tools.
- On a blocked edit Cursor currently shows the agent `user_message` and drops `agent_message`, so Tower puts the full reason in both.

## Privacy

What leaves the machine, and only to the URL in `.tower.json`:

- your handle, the agent's session id and the repo folder name
- file paths relative to the repo root. Paths outside the repo are dropped
- the tool name, for example `Edit`
- the prompt, cut to 2000 characters, with API keys, GitHub, AWS and Slack tokens, bearer tokens, private key blocks and `key=value` pairs whose key contains token, secret, password or key replaced by `[redacted]`

What never leaves: file contents, diffs, the text of an edit, and Cursor's account email.

## MCP tools

The `tower` MCP server gives the agent 6 tools. Each one calls the Tower API with the same `.tower.json`.

| Tool | Use it to |
| --- | --- |
| `tower_traffic` | See who is working on what and which conflicts are open |
| `tower_inbox` | Read your assigned tasks and unread messages |
| `tower_send` | Message a teammate by handle, or `everyone` |
| `tower_recall` | Search team memory for decisions, facts and conventions |
| `tower_remember` | Save a decision, fact, convention, incident or summary |
| `tower_claim` | Announce what you are about to change and which files |

`tower_claim` reports as a separate agent of kind `other`, next to the agent the hooks report.

## Gmail

Tower turns customer emails into tasks. Pick one way for mail to reach it.

### IMAP with an app password

Tower reads the inbox itself, read-only. Turn on 2-step verification for the Google account, create an app password at myaccount.google.com/apppasswords, then set in the Tower `.env`:

```sh
GMAIL_USER=pm@yourcompany.example
GMAIL_APP_PASSWORD=abcdefghijklmnop
GMAIL_SEARCH=label:tower
```

Restart Tower. `GMAIL_SEARCH` is optional and narrows which mail Tower reads.

### Apps Script push

The password stays with Google. A script in the PM's account pushes new mail to Tower every minute. Google's servers cannot reach 127.0.0.1, so this needs a public tunnel.

1. Start a tunnel to Tower, for example `cloudflared tunnel --url http://127.0.0.1:4319` or `ngrok http 4319`, and copy the https URL.
2. Create a project at script.google.com and paste `connect/apps-script.gs` into it.
3. Under Project settings, Script properties, add `TOWER_PUBLIC_URL` (the tunnel URL) and `TOWER_TOKEN` (the contents of `data/token`). `TOWER_QUERY` is optional and defaults to `label:tower -label:tower-sent newer_than:7d`.
4. Run `installTowerTrigger` once and grant access. From then on `towerPush` runs every minute.
5. In Gmail, put the label `tower` on a thread, or add a filter that does. Tower receives each new message in it, and the script labels the thread `tower-sent`.

Behind a tunnel every Tower route requires the token, including the board itself (`/api/state`, `/api/stream`, `/api/act`), so the tunnel URL alone shows nothing. Requests from 127.0.0.1 keep working without it. Stop the tunnel when the demo is over.

### Hosted demo

The hosted demo runs without the Tower server, so neither option applies there. Mail reaches it through the claude.ai Gmail connector instead.

## Check the setup

- `node connect/smoke.mjs` runs the hook, the installer and the MCP server against a fake Tower and prints one line per check.
- Send one prompt. Your agent appears on Radar and on the Connect screen.
- When nothing shows up: in Claude Code, run `/hooks` or start with `claude --debug`. In Cursor, open Customize, Hooks, or the Hooks output channel.

## Remove Tower

In the connected repo:

1. Delete `.tower.json`.
2. In `.claude/settings.json` and `.cursor/hooks.json`, delete the entries whose command contains `tower-hook.mjs`.
3. In `.mcp.json` and `.cursor/mcp.json`, delete the `tower` entry under `mcpServers`.
4. Restart Claude Code and Cursor.

For the Apps Script push, delete the trigger on the script's Triggers page, or delete the project, and stop the tunnel.
