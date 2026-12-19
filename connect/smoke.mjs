#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = dirname(fileURLToPath(import.meta.url));
const hookScript = join(here, 'tower-hook.mjs');
const mcpScript = join(here, 'tower-mcp.mjs');
const installScript = join(here, 'install.mjs');
const TOKEN = 'smoke-token';
const CONTEXT = 'Tower: test context';
const REASON = 'Tower: src/billing/invoice.ts is held by Mara Lind (claude-code).';
const FILE_BODY = 'FILE_CONTENT_MARKER_7f3a';
const TOOLS = ['tower_claim', 'tower_inbox', 'tower_recall', 'tower_remember', 'tower_send', 'tower_traffic'];
const SCRUBBED_ENV = ['TOWER_URL', 'TOWER_TOKEN', 'TOWER_USER', 'TOWER_CONFIG', 'CLAUDE_PROJECT_DIR', 'CURSOR_PROJECT_DIR', 'CURSOR_VERSION'];

const people = [
  { id: 'p-jonas', handle: 'jonas', name: 'Jonas Berg', role: 'dev', hue: 210 },
  { id: 'p-mara', handle: 'mara', name: 'Mara Lind', role: 'dev', hue: 20 },
];
const task = {
  id: 't1', key: 'TWR-41', title: 'Fix invoice rounding', brief: 'Totals are off by one cent.', acceptance: ['Totals match the ledger'],
  status: 'active', assigneeId: 'p-jonas', areas: ['billing'], createdAt: 0, updatedAt: 0,
};
const message = { id: 'm1', fromId: 'p-mara', toId: 'p-jonas', text: 'I am in the export queue today.', kind: 'chat', at: 0, refs: [], readBy: [] };
const hit = {
  score: 2,
  item: { id: 'mem1', text: 'Invoices round half up to 2 decimals.', kind: 'decision', authorId: 'p-mara', source: { type: 'email', id: 'e1' }, areas: [], entities: [], createdAt: 0 },
};

let checks = 0;
function check(name, fn) {
  fn();
  checks += 1;
  console.log(`ok ${name}`);
}

function startFakeTower() {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = new URL(req.url ?? '/', 'http://tower.test');
    const body = raw ? JSON.parse(raw) : undefined;
    requests.push({ method: req.method, path: url.pathname, query: url.searchParams, auth: req.headers.authorization, body, raw });
    const reply = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (url.pathname === '/api/hook') {
      if (req.headers.authorization !== `Bearer ${TOKEN}`) return reply(401, { ok: false, error: 'bad token' });
      const blocked = body.event === 'pre_edit';
      return reply(200, blocked ? { decision: 'block', context: CONTEXT, reason: REASON, conflicts: [] } : { decision: 'allow', context: CONTEXT, conflicts: [] });
    }
    if (url.pathname === '/api/state') return reply(200, { people, agents: [] });
    if (url.pathname === '/api/inbox') return reply(200, { person: people[0], tasks: [task], messages: [message], traffic: 'Tower: Mara Lind is editing src/export/queue.ts' });
    if (url.pathname === '/api/memory') return reply(200, [hit]);
    if (url.pathname === '/api/act') return reply(200, { ok: true });
    if (url.pathname === '/api/info') return reply(200, { mode: 'live' });
    return reply(404, { ok: false, error: 'not found' });
  });
  return listen(server).then((url) => ({ server, requests, url }));
}

function listen(server) {
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${server.address().port}`)));
}

function close(server) {
  server.closeAllConnections?.();
  return new Promise((done) => server.close(() => done()));
}

function childEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const key of SCRUBBED_ENV) if (!(key in extra)) delete env[key];
  return env;
}

function run(command, args, input, { cwd, env = {} } = {}) {
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn(command, args, { cwd, env: childEnv(env), stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (data) => (stdout += data));
    child.stderr.on('data', (data) => (stderr += data));
    child.on('close', (code) => done({ code, stdout: stdout.trim(), stderr, ms: Date.now() - started }));
    child.stdin.end(input);
  });
}

function runHook(client, event, payload, options) {
  return run(process.execPath, [hookScript, client, event], JSON.stringify(payload), options);
}

function lastHook(tower) {
  return tower.requests.filter((request) => request.path === '/api/hook').at(-1);
}

function claudePayload(repo, event, extra) {
  return {
    session_id: 'cc-session-1',
    transcript_path: join(repo, '.claude-transcript.jsonl'),
    cwd: join(repo, 'src'),
    permission_mode: 'default',
    hook_event_name: event,
    ...extra,
  };
}

function cursorPayload(repo, event, extra) {
  return {
    conversation_id: 'cur-conv-1',
    generation_id: 'gen-1',
    model: 'default',
    hook_event_name: event,
    cursor_version: '3.24.0',
    workspace_roots: [repo],
    user_email: 'jonas@shop.example',
    transcript_path: null,
    ...extra,
  };
}

function writeConfig(repo, url) {
  writeFileSync(join(repo, '.tower.json'), JSON.stringify({ url, token: TOKEN, user: 'jonas' }));
}

async function hookChecks(tower, repo) {
  const secretPrompt = [
    'Fix rounding in src/billing/invoice.ts.',
    'OPENAI_API_KEY=sk-proj-abcdefghijklmnopqrstuvwx',
    'password: hunter2hunter2',
    'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'AKIAIOSFODNN7EXAMPLE',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
    'sk_live_0000000000000000',
    'DATABASE_URL=postgres://admin:dbpass9q@db.example:5432/app',
  ].join(' ');
  const prompt = await runHook('claude', 'UserPromptSubmit', claudePayload(repo, 'UserPromptSubmit', { prompt: secretPrompt }));
  const promptEvent = lastHook(tower);
  check('claude UserPromptSubmit sends a prompt event with the token', () => {
    assert.equal(prompt.code, 0);
    assert.equal(promptEvent.auth, `Bearer ${TOKEN}`);
    assert.equal(promptEvent.body.client, 'claude-code');
    assert.equal(promptEvent.body.event, 'prompt');
    assert.equal(promptEvent.body.sessionId, 'cc-session-1');
    assert.equal(promptEvent.body.person, 'jonas');
    assert.equal(promptEvent.body.repo, 'shop app');
  });
  check('claude UserPromptSubmit redacts secrets', () => {
    for (const secret of ['sk-proj-abc', 'hunter2hunter2', 'ghp_abc', 'AKIAIOSFODNN7EXAMPLE', 'MIIEowIBAAKCAQEA', 'sk_live_0000', 'dbpass9q']) {
      assert.ok(!promptEvent.body.prompt.includes(secret), `prompt still holds ${secret}`);
    }
    assert.ok(promptEvent.body.prompt.startsWith('Fix rounding in src/billing/invoice.ts.'));
  });
  check('claude UserPromptSubmit prints additionalContext', () => {
    assert.deepEqual(JSON.parse(prompt.stdout), { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: CONTEXT } });
  });

  const edit = await runHook('claude', 'PreToolUse', claudePayload(repo, 'PreToolUse', {
    tool_name: 'Edit',
    tool_input: { file_path: join(repo, 'src', 'billing', 'invoice.ts'), old_string: FILE_BODY, new_string: 'x' },
    tool_use_id: 'toolu_01',
  }));
  const editEvent = lastHook(tower);
  check('claude PreToolUse Edit sends a repo-relative pre_edit without file content', () => {
    assert.equal(editEvent.body.event, 'pre_edit');
    assert.deepEqual(editEvent.body.files, ['src/billing/invoice.ts']);
    assert.equal(editEvent.body.tool, 'Edit');
    assert.ok(!editEvent.raw.includes(FILE_BODY));
  });
  check('claude PreToolUse prints a deny decision on block', () => {
    assert.deepEqual(JSON.parse(edit.stdout), {
      hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `${REASON}\n${CONTEXT}` },
    });
  });

  const post = await runHook('claude', 'PostToolUse', claudePayload(repo, 'PostToolUse', {
    tool_name: 'Write',
    tool_input: { file_path: join(repo, 'src', 'billing', 'rounding.ts'), content: FILE_BODY },
    tool_response: { filePath: join(repo, 'src', 'billing', 'rounding.ts'), type: 'create' },
    tool_use_id: 'toolu_02',
  }));
  const postEvent = lastHook(tower);
  check('claude PostToolUse Write sends post_edit for a new file and prints additionalContext', () => {
    assert.equal(postEvent.body.event, 'post_edit');
    assert.deepEqual(postEvent.body.files, ['src/billing/rounding.ts']);
    assert.ok(!postEvent.raw.includes(FILE_BODY));
    assert.deepEqual(JSON.parse(post.stdout), { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: CONTEXT } });
  });

  const stop = await runHook('claude', 'Stop', claudePayload(repo, 'Stop', { stop_hook_active: false, last_assistant_message: 'Done.' }));
  check('claude Stop sends stop and prints nothing', () => {
    assert.equal(lastHook(tower).body.event, 'stop');
    assert.equal(stop.stdout, '');
  });

  const before = tower.requests.length;
  const outside = await runHook('claude', 'PreToolUse', claudePayload(repo, 'PreToolUse', {
    tool_name: 'Write',
    tool_input: { file_path: join(dirname(repo), 'elsewhere.txt'), content: FILE_BODY },
  }));
  check('an edit outside the repo sends nothing', () => {
    assert.equal(tower.requests.length, before);
    assert.equal(outside.stdout, '');
  });

  const cursorPrompt = await runHook('cursor', 'beforeSubmitPrompt', cursorPayload(repo, 'beforeSubmitPrompt', {
    prompt: `Refactor the export queue retries. ${'x'.repeat(5000)}`,
    attachments: [
      { type: 'file', file_path: join(repo, 'src', 'export', 'queue.ts') },
      { type: 'rule', file_path: join(repo, '.cursor', 'rules', 'style.mdc') },
    ],
  }));
  const cursorPromptEvent = lastHook(tower);
  check('cursor beforeSubmitPrompt sends a capped prompt and answers continue', () => {
    assert.equal(cursorPromptEvent.auth, `Bearer ${TOKEN}`);
    assert.equal(cursorPromptEvent.body.client, 'cursor');
    assert.equal(cursorPromptEvent.body.event, 'prompt');
    assert.equal(cursorPromptEvent.body.sessionId, 'cur-conv-1');
    assert.deepEqual(cursorPromptEvent.body.files, ['src/export/queue.ts']);
    assert.ok(cursorPromptEvent.body.prompt.length <= 2000);
    assert.ok(!cursorPromptEvent.raw.includes('jonas@shop.example'));
    assert.deepEqual(JSON.parse(cursorPrompt.stdout), { continue: true });
  });

  const cursorPre = await runHook('cursor', 'preToolUse', cursorPayload(repo, 'preToolUse', {
    tool_name: 'Write',
    tool_input: { file_path: join(repo, 'src', 'export', 'queue.ts'), content: FILE_BODY },
    tool_use_id: 'tc-1',
    cwd: repo,
  }));
  check('cursor preToolUse Write denies with the reason in user_message', () => {
    assert.equal(lastHook(tower).body.event, 'pre_edit');
    const message = `${REASON}\n${CONTEXT}`;
    assert.deepEqual(JSON.parse(cursorPre.stdout), { permission: 'deny', user_message: message, agent_message: message });
  });

  const cursorEdit = await runHook('cursor', 'afterFileEdit', cursorPayload(repo, 'afterFileEdit', {
    file_path: join(repo, 'src', 'export', 'queue.ts'),
    edits: [{ old_string: FILE_BODY, new_string: 'y' }],
  }));
  const cursorEditEvent = lastHook(tower);
  check('cursor afterFileEdit sends post_edit and prints nothing', () => {
    assert.equal(cursorEditEvent.body.client, 'cursor');
    assert.equal(cursorEditEvent.body.event, 'post_edit');
    assert.deepEqual(cursorEditEvent.body.files, ['src/export/queue.ts']);
    assert.ok(!cursorEditEvent.raw.includes(FILE_BODY));
    assert.equal(cursorEdit.stdout, '');
  });

  const beforeDouble = tower.requests.length;
  const double = await runHook('claude', 'UserPromptSubmit', cursorPayload(repo, 'beforeSubmitPrompt', { prompt: 'same prompt again' }));
  check('the claude path ignores Cursor payloads, so Cursor reports once', () => {
    assert.equal(tower.requests.length, beforeDouble);
    assert.equal(double.code, 0);
    assert.equal(double.stdout, '');
  });
}

async function installChecks(tower, base) {
  const target = join(base, 'install target');
  mkdirSync(join(target, '.claude'), { recursive: true });
  const userHook = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-hook' }] };
  writeFileSync(join(target, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(npm test)'] }, hooks: { PreToolUse: [userHook] } }));
  writeFileSync(join(target, '.gitignore'), 'node_modules');
  const args = [installScript, '--user', 'jonas', '--url', tower.url, '--token', TOKEN, '--target', target];
  const first = await run(process.execPath, args, '');
  const files = ['.tower.json', '.gitignore', '.claude/settings.json', '.mcp.json', '.cursor/hooks.json', '.cursor/mcp.json'];
  const snapshot = () => files.map((file) => readFileSync(join(target, file), 'utf8'));
  const afterFirst = snapshot();
  const second = await run(process.execPath, args, '');
  const settings = JSON.parse(readFileSync(join(target, '.claude', 'settings.json'), 'utf8'));
  const cursorHooks = JSON.parse(readFileSync(join(target, '.cursor', 'hooks.json'), 'utf8'));
  const mcp = JSON.parse(readFileSync(join(target, '.mcp.json'), 'utf8'));
  check('install merges hooks and keeps existing settings', () => {
    assert.equal(first.code, 0, first.stderr);
    assert.deepEqual(settings.permissions, { allow: ['Bash(npm test)'] });
    assert.deepEqual(settings.hooks.PreToolUse[0], userHook);
    for (const event of ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop']) {
      assert.equal(settings.hooks[event].filter((group) => JSON.stringify(group).includes('tower-hook.mjs')).length, 1, event);
    }
    assert.equal(settings.hooks.PreToolUse[1].matcher, 'Edit|Write|MultiEdit|NotebookEdit');
    assert.equal(cursorHooks.version, 1);
    assert.deepEqual(Object.keys(cursorHooks.hooks), ['sessionStart', 'beforeSubmitPrompt', 'preToolUse', 'afterFileEdit', 'stop']);
    assert.equal(cursorHooks.hooks.preToolUse[0].matcher, 'Write');
    assert.deepEqual(mcp.mcpServers.tower.args, [mcpScript]);
    assert.equal(mcp.mcpServers.tower.env.TOWER_CONFIG, join(target, '.tower.json'));
    assert.deepEqual(JSON.parse(afterFirst[0]), { url: tower.url, token: TOKEN, user: 'jonas' });
    assert.equal(afterFirst[1], 'node_modules\n.tower.json\n');
    assert.equal(statSync(join(target, '.tower.json')).mode & 0o777, 0o600);
  });
  check('install is idempotent', () => {
    assert.equal(second.code, 0, second.stderr);
    assert.ok(second.stdout.includes('Nothing to change'), second.stdout);
    assert.deepEqual(snapshot(), afterFirst);
  });

  const command = settings.hooks.UserPromptSubmit[0].hooks[0].command;
  const payload = { session_id: 'cc-installed', cwd: target, hook_event_name: 'UserPromptSubmit', prompt: 'Check the installed command' };
  const shell = await run('/bin/sh', ['-c', command], JSON.stringify(payload), { cwd: target });
  check('the installed hook command runs through sh with quoted paths', () => {
    assert.equal(shell.code, 0, shell.stderr);
    assert.equal(lastHook(tower).body.sessionId, 'cc-installed');
    assert.equal(lastHook(tower).body.repo, 'install target');
    assert.deepEqual(JSON.parse(shell.stdout).hookSpecificOutput.additionalContext, CONTEXT);
  });
}

async function mcpChecks(tower, repo) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [mcpScript],
    env: childEnv({ TOWER_CONFIG: join(repo, '.tower.json') }),
    stderr: 'pipe',
  });
  const client = new Client({ name: 'tower-smoke', version: '0.1.0' });
  await client.connect(transport);
  const { tools } = await client.listTools();
  check('MCP server lists the six tools with descriptions', () => {
    assert.deepEqual(tools.map((tool) => tool.name).sort(), TOOLS);
    assert.ok(tools.every((tool) => tool.description && tool.description.length > 20));
  });
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, `${name} failed: ${JSON.stringify(result.content)}`);
    return result.content.map((part) => part.text).join('\n');
  };
  const traffic = await call('tower_traffic');
  const inbox = await call('tower_inbox');
  const recall = await call('tower_recall', { query: 'invoice rounding' });
  check('MCP traffic, inbox and recall read Tower', () => {
    assert.ok(traffic.includes('Mara Lind is editing'));
    assert.ok(inbox.includes('TWR-41') && inbox.includes('Mara Lind: I am in the export queue today.'));
    assert.ok(recall.includes('[decision] Invoices round half up'));
    assert.equal(tower.requests.find((request) => request.path === '/api/memory').query.get('q'), 'invoice rounding');
  });
  await call('tower_send', { to: '@mara', text: 'Taking the export bug' });
  await call('tower_remember', { text: 'Exports retry 3 times.', kind: 'convention' });
  const acts = tower.requests.filter((request) => request.path === '/api/act').map((request) => request.body);
  check('MCP send and remember post actions with person ids', () => {
    assert.deepEqual(acts[0], { type: 'message', fromId: 'p-jonas', toId: 'p-mara', text: 'Taking the export bug', kind: 'chat' });
    assert.deepEqual(acts[1], { type: 'remember', text: 'Exports retry 3 times.', kind: 'convention', authorId: 'p-jonas' });
  });
  const hooksBefore = tower.requests.filter((request) => request.path === '/api/hook').length;
  const claim = await call('tower_claim', { intent: 'Fix export queue retries', files: ['src/export/queue.ts', join(repo, 'src', 'export', 'retry.ts')] });
  const claimEvents = tower.requests.filter((request) => request.path === '/api/hook').slice(hooksBefore).map((request) => request.body);
  check('MCP claim posts a prompt then post_edit for one stable session', () => {
    assert.deepEqual(claimEvents.map((event) => event.event), ['prompt', 'post_edit']);
    assert.ok(claimEvents.every((event) => event.client === 'other' && event.sessionId === claimEvents[0].sessionId));
    assert.match(claimEvents[0].sessionId, /^mcp-jonas-[0-9a-f]{8}$/);
    assert.deepEqual(claimEvents[1].files, ['src/export/queue.ts', 'src/export/retry.ts']);
    assert.ok(claim.includes(CONTEXT));
  });
  await client.close();
}

async function failOpenChecks(repo, deadUrl) {
  writeConfig(repo, deadUrl);
  const cases = [
    ['claude', 'UserPromptSubmit', claudePayload(repo, 'UserPromptSubmit', { prompt: 'Tower is down' })],
    ['claude', 'PreToolUse', claudePayload(repo, 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: join(repo, 'src', 'a.ts') } })],
    ['cursor', 'beforeSubmitPrompt', cursorPayload(repo, 'beforeSubmitPrompt', { prompt: 'Tower is down' })],
    ['cursor', 'preToolUse', cursorPayload(repo, 'preToolUse', { tool_name: 'Write', tool_input: { file_path: join(repo, 'src', 'a.ts') } })],
  ];
  for (const [client, event, payload] of cases) {
    const result = await runHook(client, event, payload);
    check(`${client} ${event} with Tower down exits 0 fast with no output`, () => {
      assert.equal(result.code, 0);
      assert.equal(result.stdout, '');
      assert.ok(result.ms < 2500, `took ${result.ms} ms`);
    });
  }
}

async function timeoutCheck(repo) {
  const sockets = new Set();
  const silent = createServer(() => {});
  silent.on('connection', (socket) => sockets.add(socket));
  const silentUrl = await listen(silent);
  const result = await runHook('claude', 'UserPromptSubmit', claudePayload(repo, 'UserPromptSubmit', { prompt: 'Tower hangs' }), {
    env: { TOWER_URL: silentUrl },
  });
  check('a hanging Tower times out, exits 0 within 2.5 s with no output', () => {
    assert.equal(result.code, 0);
    assert.equal(result.stdout, '');
    assert.ok(result.ms < 2500, `took ${result.ms} ms`);
    assert.ok(sockets.size > 0, 'the hook never reached the silent server');
  });
  for (const socket of sockets) socket.destroy();
  await close(silent);
}

async function missingConfigCheck(base) {
  const bare = join(base, 'no config');
  mkdirSync(bare);
  const result = await runHook('claude', 'UserPromptSubmit', { session_id: 's', cwd: bare, hook_event_name: 'UserPromptSubmit', prompt: 'hi' }, { cwd: bare });
  check('without config the hook exits 0 with no output', () => {
    assert.equal(result.code, 0);
    assert.equal(result.stdout, '');
  });
}

async function main() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'tower smoke ')));
  const repo = join(base, 'shop app');
  mkdirSync(join(repo, 'src', 'billing'), { recursive: true });
  const tower = await startFakeTower();
  writeConfig(repo, tower.url);
  await hookChecks(tower, repo);
  await installChecks(tower, base);
  await mcpChecks(tower, repo);
  await close(tower.server);
  await failOpenChecks(repo, tower.url);
  await timeoutCheck(repo);
  await missingConfigCheck(base);
  rmSync(base, { recursive: true, force: true });
  console.log(`connect smoke: ${checks} checks passed`);
}

await main();
