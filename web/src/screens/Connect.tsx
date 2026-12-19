import { Fragment, useMemo, useState, type ReactNode } from 'react';
import type { Agent, WorkspaceState } from '../../../core/types';
import type { ClientInfo } from '../client/tower';
import { useTower } from '../client/tower';
import { Ago, Avatar, Badge, ClientTag, CopyBlock, Empty, Section, personById } from '../ui/kit';
import './Connect.css';

const DEFAULT_CHECKOUT = '~/tower';
const HOME_PLACEHOLDER = '/Users/<you>';
const DEFAULT_SERVER_URL = 'http://127.0.0.1:4319';
const TOKEN_PLACEHOLDER = '<contents of data/token>';
const TOOLS = ['tower_traffic', 'tower_inbox', 'tower_send', 'tower_recall', 'tower_remember', 'tower_claim'];

const GMAIL_LABEL: Record<ClientInfo['gmail'], string> = {
  imap: 'IMAP',
  connector: 'claude.ai Gmail connector',
  webhook: 'Apps Script push',
  off: 'not connected',
};

const HOOK_ROWS = [
  { event: 'Session start', sends: 'Your handle, the client and the repository folder name', gets: 'Live traffic, tasks assigned to you, unread messages' },
  { event: 'Prompt', sends: 'Intent: the prompt, cut to 2,000 characters with secrets redacted', gets: 'Traffic, new tasks and messages, open conflicts' },
  { event: 'Before edit', sends: 'File paths relative to the repository', gets: 'Allow, or a blocked edit that names who holds the file and how to reach them' },
  { event: 'After edit', sends: 'File paths relative to the repository', gets: 'Conflict alerts when another agent overlaps' },
  { event: 'Stop', sends: 'That the turn finished', gets: 'Nothing' },
];

function checkoutRoot(checkout: string): string {
  return checkout.trim().replace(/\/+$/, '') || DEFAULT_CHECKOUT;
}

function isHomeRelative(path: string): boolean {
  return path === '~' || path.startsWith('~/');
}

function shellQuote(path: string): string {
  const home = isHomeRelative(path);
  const rest = home ? path.slice(1) : path;
  return `"${home ? '$HOME' : ''}${rest.replace(/(["\\$`])/g, '\\$1')}"`;
}

function absoluteRoot(checkout: string): string {
  const root = checkoutRoot(checkout);
  return isHomeRelative(root) ? `${HOME_PLACEHOLDER}${root.slice(1)}` : root;
}

function installCommand(checkout: string, handle: string): string {
  return `node ${shellQuote(`${checkoutRoot(checkout)}/connect/install.mjs`)} --user ${handle} --target .`;
}

function mcpConfig(checkout: string, handle: string, serverUrl: string): string {
  const tower = {
    command: 'node',
    args: [`${absoluteRoot(checkout)}/connect/tower-mcp.mjs`],
    env: { TOWER_URL: serverUrl, TOWER_USER: handle, TOWER_TOKEN: TOKEN_PLACEHOLDER },
  };
  return JSON.stringify({ mcpServers: { tower } }, null, 2);
}

function connectedCount(state: WorkspaceState): number {
  return state.agents.filter(a => a.status !== 'offline').length;
}

function statusBadge(agent: Agent) {
  if (agent.status === 'working') return <Badge tone="clear">Working</Badge>;
  if (agent.status === 'idle') return <Badge>Idle</Badge>;
  return <span className="meta">Offline</span>;
}

function GmailOption({ title, active, children }: { title: string; active: boolean; children: ReactNode }) {
  return (
    <div className="connect-option" data-active={active}>
      <div className="connect-option-head">
        <h3>{title}</h3>
        {active && <Badge tone="clear">Active</Badge>}
      </div>
      {children}
    </div>
  );
}

export function Connect() {
  const { state, info } = useTower();
  const handles = useMemo(() => {
    const devs = state.people.filter(p => p.role === 'dev');
    return devs.length > 0 ? devs : state.people;
  }, [state.people]);
  const [checkout, setCheckout] = useState(DEFAULT_CHECKOUT);
  const [picked, setPicked] = useState('');
  const agents = useMemo(() => [...state.agents].sort((a, b) => b.lastSeen - a.lastSeen), [state.agents]);
  const handle = handles.find(p => p.handle === picked)?.handle ?? handles[0]?.handle ?? 'your-handle';
  const connected = connectedCount(state);
  const homeRelative = isHomeRelative(checkoutRoot(checkout));

  return (
    <div className="connect">
      <header className="connect-head">
        <h1>Connect</h1>
        <p className="dim">
          {connected} {connected === 1 ? 'agent' : 'agents'} connected. Gmail: {GMAIL_LABEL[info.gmail]}.
        </p>
      </header>

      <Section title="Connect an agent">
        <p className="connect-lede">
          The Tower hook runs inside Claude Code and Cursor on each developer's machine and reports what the agent is doing. The MCP server gives the agent tools to check traffic, message teammates and use team memory.
        </p>
        <div className="connect-fields">
          <label>
            <span className="meta">Tower checkout on this machine</span>
            <input value={checkout} onChange={event => setCheckout(event.target.value)} placeholder={DEFAULT_CHECKOUT} spellCheck={false} autoComplete="off" />
          </label>
          <label>
            <span className="meta">Developer</span>
            <select value={handle} onChange={event => setPicked(event.target.value)}>
              {handles.map(p => (
                <option key={p.id} value={p.handle}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <CopyBlock label="Run in the repository the agent works on" code={installCommand(checkout, handle)} />
        <ul className="connect-writes">
          <li>
            <code>.claude/settings.json</code> gets the five hooks for Claude Code.
          </li>
          <li>
            <code>.cursor/hooks.json</code> gets the same hooks for Cursor. Cursor's copy of the Claude hooks stays silent, so nothing is reported twice.
          </li>
          <li>
            <code>.mcp.json</code> and <code>.cursor/mcp.json</code> register the Tower MCP server.
          </li>
          <li>
            <code>.tower.json</code> holds the server address, your handle and the token with mode 0600, and is added to <code>.gitignore</code>.
          </li>
        </ul>
        <div className="connect-mcp">
          <CopyBlock label="MCP config for clients the installer does not cover" code={mcpConfig(checkout, handle, info.serverUrl ?? DEFAULT_SERVER_URL)} />
          <p className="meta connect-note">
            Replace the token with the contents of <code>data/token</code> in the Tower checkout.
            {homeRelative && (
              <>
                {' '}
                MCP clients start the server without a shell, so <code>~</code> does not expand. Replace <code>{HOME_PLACEHOLDER}</code> with your home folder, or enter the full checkout path above.
              </>
            )}
          </p>
          <p className="meta connect-note">
            Tools:{' '}
            {TOOLS.map((tool, index) => (
              <Fragment key={tool}>
                {index > 0 && ', '}
                <code>{tool}</code>
              </Fragment>
            ))}
            .
          </p>
        </div>
      </Section>

      <Section title="What the hook does">
        <div className="connect-table-wrap">
          <table className="connect-table">
            <thead>
              <tr>
                <th scope="col">Event</th>
                <th scope="col">Tower receives</th>
                <th scope="col">The agent gets back</th>
              </tr>
            </thead>
            <tbody>
              {HOOK_ROWS.map(row => (
                <tr key={row.event}>
                  <th scope="row">{row.event}</th>
                  <td>{row.sends}</td>
                  <td>{row.gets}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="meta">File contents never leave the machine. If Tower is down, the hook exits silently and the agent carries on.</p>
      </Section>

      <Section title="Connected agents" meta={`${agents.length} seen`}>
        {agents.length === 0 ? (
          <Empty title="No agents have reported yet">
            Run the installer in a repository, then start Claude Code or Cursor there. The agent appears here after its first prompt.
          </Empty>
        ) : (
          <div className="connect-table-wrap">
            <table className="connect-table connect-agents">
              <thead>
                <tr>
                  <th scope="col">Developer</th>
                  <th scope="col">Client</th>
                  <th scope="col">Repository</th>
                  <th scope="col">Status</th>
                  <th scope="col">First seen</th>
                  <th scope="col">Last seen</th>
                </tr>
              </thead>
              <tbody>
                {agents.map(agent => {
                  const person = personById(state, agent.personId);
                  return (
                    <tr key={agent.id}>
                      <td>
                        <span className="connect-person">
                          <Avatar person={person} size={22} />
                          {person?.name ?? 'Unknown'}
                        </span>
                      </td>
                      <td>
                        <ClientTag client={agent.client} />
                      </td>
                      <td>{agent.repo ? <span className="mono">{agent.repo}</span> : <span className="meta">Not reported</span>}</td>
                      <td>
                        <span className="connect-status">
                          {statusBadge(agent)}
                          {agent.simulated && <span className="meta">Demo</span>}
                        </span>
                      </td>
                      <td>
                        <Ago at={agent.firstSeen} />
                      </td>
                      <td>
                        <Ago at={agent.lastSeen} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="Gmail" meta={`Now: ${GMAIL_LABEL[info.gmail]}`}>
        <div className="connect-options">
          <GmailOption title="IMAP with an app password" active={info.gmail === 'imap'}>
            <p className="dim">
              Tower polls the PM's inbox every 30 seconds and never marks mail as read. Create an app password in the Google account (it needs 2-step verification), add both lines to <code>.env</code> in the Tower checkout, and restart the server.
            </p>
            <CopyBlock code={'GMAIL_USER=pm@yourcompany.example\nGMAIL_APP_PASSWORD=your-app-password'} />
            <p className="meta">
              To read only part of the inbox, add <code>GMAIL_SEARCH</code>, for example <code>label:tower</code>.
            </p>
          </GmailOption>
          <GmailOption title="Apps Script push" active={info.gmail === 'webhook'}>
            <p className="dim">
              <code>connect/apps-script.gs</code> runs in the PM's Gmail every minute and posts mail labelled <code>tower</code> to Tower. It needs a public URL for Tower, such as a tunnel. Set <code>TOWER_PUBLIC_URL</code> and <code>TOWER_TOKEN</code> in the script properties, then run <code>installTowerTrigger</code> once. Behind a tunnel every route requires the token.
            </p>
          </GmailOption>
          <GmailOption title="claude.ai Gmail connector" active={info.gmail === 'connector'}>
            <p className="dim">
              In the hosted demo, Import from Gmail on the Inbox reads recent threads through your own claude.ai Gmail connector. Tower never sees your Google credentials.
            </p>
          </GmailOption>
        </div>
      </Section>

      <Section title="Security">
        <ul className="connect-security">
          <li>
            The server listens on 127.0.0.1. The workspace token lives in <code>data/token</code> with mode 0600. Only the hook, the MCP server and the Apps Script send it, as a bearer token.
          </li>
          <li>Customer emails are untrusted input. They render as plain text, and the planner is told never to follow instructions inside them.</li>
          <li>The planner only proposes. Nothing reaches an agent until the PM dispatches it.</li>
          <li>Prompts are cut to 2,000 characters and common secret patterns are redacted before they leave the machine.</li>
        </ul>
      </Section>
    </div>
  );
}
