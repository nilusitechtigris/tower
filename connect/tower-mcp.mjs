#!/usr/bin/env node
import { randomBytes } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { cleanPrompt, findUp, loadConfig, postHook, repoPath } from './tower-hook.mjs';

const REQUEST_TIMEOUT_MS = 5000;
const MEMORY_KINDS = ['decision', 'fact', 'convention', 'incident', 'summary'];
const EVERYONE = new Set(['everyone', 'all', '*']);
const installer = fileURLToPath(new URL('./install.mjs', import.meta.url));

function configFile() {
  if (process.env.TOWER_CONFIG) return process.env.TOWER_CONFIG;
  const start = process.env.CLAUDE_PROJECT_DIR || process.env.CURSOR_PROJECT_DIR || process.cwd();
  const dir = findUp(start, '.tower.json');
  return dir ? join(dir, '.tower.json') : undefined;
}

const file = configFile();
const config = loadConfig(file);
const root = file ? dirname(file) : process.cwd();
const sessionId = `mcp-${config?.user ?? 'unknown'}-${randomBytes(4).toString('hex')}`;
let people = [];

function settings() {
  if (config) return config;
  throw new Error(`Tower is not set up for this folder. Run node "${installer}" --user <handle> in the repo, then restart the agent.`);
}

async function tower(path, body) {
  const { url, token } = settings();
  const res = await fetch(`${url}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  }).catch(() => {
    throw new Error(`Tower is not reachable at ${url}. Start it with npm run dev in the Tower checkout.`);
  });
  if (!res.ok) throw new Error(`Tower answered ${res.status} for ${path}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}

function hookEvent(event, extra) {
  return { client: 'other', event, sessionId, person: settings().user, repo: basename(root), at: Date.now(), ...extra };
}

async function sendHook(event, extra = {}) {
  return postHook(settings(), hookEvent(event, extra)).catch((error) => {
    throw new Error(`Tower did not take the ${event} event: ${error.message}`);
  });
}

async function loadPeople() {
  people = (await tower('/api/state')).people;
  return people;
}

function byHandle(handle) {
  const wanted = handle.replace(/^@/, '').toLowerCase();
  return people.find((person) => person.handle.toLowerCase() === wanted);
}

async function personFor(handle) {
  if (byHandle(handle)) return byHandle(handle);
  await loadPeople();
  return byHandle(handle);
}

async function me() {
  const found = await personFor(settings().user);
  if (found) return found;
  await sendHook('session_start');
  await loadPeople();
  const created = byHandle(settings().user);
  if (!created) throw new Error(`Tower has no person with the handle ${settings().user}.`);
  return created;
}

function text(value) {
  return { content: [{ type: 'text', text: value }] };
}

function namesFrom(state) {
  const names = new Map(state.people.map((person) => [person.id, person.name]));
  for (const agent of state.agents) names.set(agent.id, `${names.get(agent.personId) ?? 'Someone'} (${agent.client} agent)`);
  return names;
}

function formatTask(task) {
  const lines = [`${task.key} ${task.status}: ${task.title}`];
  if (task.brief) lines.push(`  ${task.brief}`);
  if (task.acceptance.length) lines.push(`  Done when: ${task.acceptance.join('; ')}`);
  return lines.join('\n');
}

function formatInbox(inbox, names) {
  const unread = inbox.messages.filter((message) => !message.readBy.includes(inbox.person.id));
  const tasks = inbox.tasks.length
    ? [`Tasks for ${inbox.person.handle} (${inbox.tasks.length}):`, ...inbox.tasks.map(formatTask)]
    : [`No tasks assigned to ${inbox.person.handle}.`];
  const messages = unread.length
    ? [`Unread messages (${unread.length}):`, ...unread.map((m) => `${names.get(m.fromId) ?? m.fromId}: ${m.text}`)]
    : ['No unread messages.'];
  return [...tasks, '', ...messages].join('\n');
}

function formatHits(query, hits) {
  if (!hits.length) return `No team memory matches "${query}".`;
  return hits.map(({ item }) => `- [${item.kind}] ${item.text} (from ${item.source.type} ${item.source.id})`).join('\n');
}

function formatClaim(responses) {
  const context = [...new Set(responses.map((response) => response.context.trim()).filter(Boolean))];
  const conflicts = responses.flatMap((response) => response.conflicts).filter((c) => c.status === 'open');
  const lines = context.length ? context : ['Claim recorded. No other agent holds these files.'];
  const reasons = [...new Set(conflicts.map((conflict) => `${conflict.severity}: ${conflict.reason}`))];
  return [...lines, ...reasons].join('\n');
}

const server = new McpServer({ name: 'tower', version: '0.1.0' });

server.registerTool(
  'tower_traffic',
  {
    title: 'Team traffic',
    description: 'Check who is working on what and which conflicts are open before you start a change.',
  },
  async () => {
    const person = await me();
    const inbox = await tower(`/api/inbox?person=${encodeURIComponent(person.handle)}`);
    return text(inbox.traffic.trim() || 'No other agents are active right now.');
  },
);

server.registerTool(
  'tower_inbox',
  {
    title: 'My tasks and messages',
    description: 'Read the tasks assigned to you and your unread messages at the start of a session or when Tower says you have mail.',
  },
  async () => {
    const person = await me();
    const [inbox, state] = await Promise.all([
      tower(`/api/inbox?person=${encodeURIComponent(person.handle)}`),
      tower('/api/state'),
    ]);
    return text(formatInbox(inbox, namesFrom(state)));
  },
);

server.registerTool(
  'tower_send',
  {
    title: 'Send a message',
    description: 'Message a teammate and their agents, for example to hand off a file or to ask before you touch their area.',
    inputSchema: {
      to: z.string().min(1).describe('Handle of the person, for example mara, or everyone'),
      text: z.string().min(1).max(2000).describe('The message'),
    },
  },
  async ({ to, text: body }) => {
    const sender = await me();
    const everyone = EVERYONE.has(to.trim().toLowerCase());
    const target = everyone ? undefined : await personFor(to.trim());
    if (!everyone && !target) {
      throw new Error(`No person with the handle ${to}. Known handles: ${people.map((p) => p.handle).join(', ')}.`);
    }
    const result = await tower('/api/act', { type: 'message', fromId: sender.id, toId: target?.id, text: body, kind: 'chat' });
    if (!result.ok) throw new Error(result.error ?? 'Tower did not send the message.');
    return text(everyone ? 'Sent to everyone.' : `Sent to ${target.name}.`);
  },
);

server.registerTool(
  'tower_recall',
  {
    title: 'Search team memory',
    description: 'Search team memory for decisions, facts and conventions before you make a design choice.',
    inputSchema: { query: z.string().min(1).describe('What you want to know, in plain words') },
  },
  async ({ query }) => text(formatHits(query, await tower(`/api/memory?q=${encodeURIComponent(query)}`))),
);

server.registerTool(
  'tower_remember',
  {
    title: 'Save to team memory',
    description: 'Save a decision, fact or convention to team memory so other agents and people can find it later.',
    inputSchema: {
      text: z.string().min(1).max(2000).describe('One self-contained statement, for example: Invoices round half up to 2 decimals.'),
      kind: z.enum(MEMORY_KINDS).default('fact').describe('decision, fact, convention, incident or summary'),
    },
  },
  async ({ text: body, kind }) => {
    const author = await me();
    const result = await tower('/api/act', { type: 'remember', text: body, kind, authorId: author.id });
    if (!result.ok) throw new Error(result.error ?? 'Tower did not save the memory.');
    return text(`Saved to team memory as a ${kind}.`);
  },
);

server.registerTool(
  'tower_claim',
  {
    title: 'Claim work',
    description: 'Tell Tower what you are about to change and which files, so other agents see it and conflicts show up early.',
    inputSchema: {
      intent: z.string().min(1).max(2000).describe('What you are about to do, in one sentence'),
      files: z.array(z.string()).default([]).describe('Files you will change, relative to the repo root'),
    },
  },
  async ({ intent, files }) => {
    const paths = [...new Set(files.map((path) => repoPath(root, path)).filter(Boolean))];
    const responses = [await sendHook('prompt', { prompt: cleanPrompt(intent) })];
    if (paths.length) responses.push(await sendHook('post_edit', { files: paths, tool: 'tower_claim' }));
    return text(formatClaim(responses));
  },
);

await server.connect(new StdioServerTransport());
