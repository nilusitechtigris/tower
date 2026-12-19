#!/usr/bin/env node
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const checkout = dirname(here);
const hookScript = join(here, 'tower-hook.mjs');
const mcpScript = join(here, 'tower-mcp.mjs');
const HOOK_MARK = 'tower-hook.mjs';
const HOOK_TIMEOUT_S = 5;
const EDIT_MATCHER = 'Edit|Write|MultiEdit|NotebookEdit';
const CLIENTS = ['claude', 'cursor'];

const CLAUDE_HOOKS = [
  { event: 'SessionStart' },
  { event: 'UserPromptSubmit' },
  { event: 'PreToolUse', matcher: EDIT_MATCHER },
  { event: 'PostToolUse', matcher: EDIT_MATCHER },
  { event: 'Stop' },
];

const CURSOR_HOOKS = [
  { event: 'sessionStart' },
  { event: 'beforeSubmitPrompt' },
  { event: 'preToolUse', matcher: 'Write' },
  { event: 'afterFileEdit' },
  { event: 'stop' },
];

function fail(message) {
  console.error(`tower install: ${message}`);
  process.exit(1);
}

function options() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      user: { type: 'string' },
      url: { type: 'string', default: `http://127.0.0.1:${setting('TOWER_PORT') || 4319}` },
      token: { type: 'string' },
      target: { type: 'string', default: process.cwd() },
      clients: { type: 'string', default: CLIENTS.join(',') },
    },
  });
  if (!values.user || !/^[a-z0-9][a-z0-9._-]{0,31}$/i.test(values.user)) {
    fail('Pass your handle with --user, for example --user jonas (letters, digits, dot, dash, underscore).');
  }
  const clients = values.clients.split(',').map((client) => client.trim()).filter(Boolean);
  const unknown = clients.filter((client) => !CLIENTS.includes(client));
  if (unknown.length || !clients.length) fail(`--clients takes claude, cursor or both. Got: ${values.clients}`);
  const target = resolve(values.target);
  if (!existsSync(target) || !statSync(target).isDirectory()) fail(`${target} is not a folder.`);
  const token = values.token || serverToken();
  if (!token) fail('No workspace token. Start Tower once with npm run dev so it writes data/token, or pass --token.');
  return { user: values.user, url: values.url.replace(/\/+$/, ''), token: token.trim(), target, clients };
}

function dotenv() {
  const file = join(checkout, '.env');
  if (!existsSync(file)) return {};
  const pairs = readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line))
    .filter(Boolean)
    .map(([, key, value]) => [key, value.replace(/^(['"])(.*)\1$/, '$2')]);
  return Object.fromEntries(pairs);
}

const fromDotenv = dotenv();

function setting(name) {
  return (process.env[name] || fromDotenv[name] || '').trim();
}

function serverToken() {
  if (setting('TOWER_TOKEN')) return setting('TOWER_TOKEN');
  const file = join(resolve(checkout, setting('TOWER_DATA_DIR') || 'data'), 'token');
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
}

function quote(value) {
  return `"${value.replace(/(["\\$`])/g, '\\$1')}"`;
}

function nodeCommand() {
  if (process.platform === 'win32') return 'node';
  const onPath = (process.env.PATH ?? '').split(':').filter(Boolean).map((dir) => join(dir, 'node'));
  return onPath.find((file) => existsSync(file)) ?? process.execPath;
}

function hookCommand(client, event) {
  const node = process.platform === 'win32' ? 'node' : quote(nodeCommand());
  return `${node} ${quote(hookScript)} ${client} ${event}`;
}

function readJson(file) {
  if (!existsSync(file)) return {};
  const raw = readFileSync(file, 'utf8');
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`${file} is not valid JSON (${error.message}). Fix or move it, then run the installer again.`);
  }
}

function writeJson(file, next, mode) {
  const existed = existsSync(file);
  if (existed && JSON.stringify(readJson(file)) === JSON.stringify(next)) return 'unchanged';
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode });
  return existed ? 'updated' : 'created';
}

function isOtherTowerHook(command, ours) {
  return typeof command === 'string' && command.includes(HOOK_MARK) && command !== ours;
}

function mergeClaudeHooks(settings) {
  const hooks = { ...(settings.hooks ?? {}) };
  for (const { event, matcher } of CLAUDE_HOOKS) {
    const command = hookCommand('claude', event);
    const groups = (hooks[event] ?? [])
      .map((group) => {
        const kept = (group.hooks ?? []).filter((hook) => !isOtherTowerHook(hook.command, command));
        return { group: { ...group, hooks: kept }, emptied: kept.length === 0 && (group.hooks ?? []).length > 0 };
      })
      .filter(({ emptied }) => !emptied)
      .map(({ group }) => group);
    const present = groups.some(
      (group) => (group.matcher ?? '') === (matcher ?? '') && group.hooks.some((hook) => hook.command === command),
    );
    const ours = { ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command, timeout: HOOK_TIMEOUT_S }] };
    hooks[event] = present ? groups : [...groups, ours];
  }
  return { ...settings, hooks };
}

function mergeCursorHooks(config) {
  const hooks = { ...(config.hooks ?? {}) };
  for (const { event, matcher } of CURSOR_HOOKS) {
    const command = hookCommand('cursor', event);
    const entries = (hooks[event] ?? []).filter((entry) => !isOtherTowerHook(entry.command, command));
    const present = entries.some((entry) => entry.command === command);
    const ours = { command, ...(matcher ? { matcher } : {}), timeout: HOOK_TIMEOUT_S };
    hooks[event] = present ? entries : [...entries, ours];
  }
  return { version: 1, ...config, hooks };
}

function mergeMcp(config, towerFile) {
  const tower = { type: 'stdio', command: nodeCommand(), args: [mcpScript], env: { TOWER_CONFIG: towerFile } };
  return { ...config, mcpServers: { ...(config.mcpServers ?? {}), tower } };
}

function ensureIgnored(file, entry) {
  const raw = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const lines = raw.split(/\r?\n/).map((line) => line.trim());
  if (lines.includes(entry) || lines.includes(`/${entry}`)) return 'unchanged';
  writeFileSync(file, `${raw}${raw && !raw.endsWith('\n') ? '\n' : ''}${entry}\n`);
  return raw ? 'updated' : 'created';
}

function writeTowerFile(file, config) {
  if (existsSync(file)) chmodSync(file, 0o600);
  const status = writeJson(file, config, 0o600);
  chmodSync(file, 0o600);
  return status;
}

async function towerAnswers(url) {
  const res = await fetch(`${url}/api/info`, { signal: AbortSignal.timeout(1500) }).catch(() => undefined);
  return Boolean(res?.ok);
}

async function main() {
  const { user, url, token, target, clients } = options();
  const at = (...parts) => join(target, ...parts);
  const towerFile = at('.tower.json');
  const changes = [
    ['.tower.json', writeTowerFile(towerFile, { url, token, user })],
    ['.gitignore', ensureIgnored(at('.gitignore'), '.tower.json')],
  ];
  if (clients.includes('claude')) {
    changes.push(['.claude/settings.json', writeJson(at('.claude', 'settings.json'), mergeClaudeHooks(readJson(at('.claude', 'settings.json'))))]);
    changes.push(['.mcp.json', writeJson(at('.mcp.json'), mergeMcp(readJson(at('.mcp.json')), towerFile))]);
  }
  if (clients.includes('cursor')) {
    changes.push(['.cursor/hooks.json', writeJson(at('.cursor', 'hooks.json'), mergeCursorHooks(readJson(at('.cursor', 'hooks.json'))))]);
    changes.push(['.cursor/mcp.json', writeJson(at('.cursor', 'mcp.json'), mergeMcp(readJson(at('.cursor', 'mcp.json')), towerFile))]);
  }
  const width = Math.max(...changes.map(([, status]) => status.length));
  console.log(`Tower for ${user} in ${target}`);
  for (const [name, status] of changes) console.log(`  ${status.padEnd(width)}  ${name}`);
  const changed = changes.filter(([, status]) => status !== 'unchanged').length;
  console.log(changed ? `${changed} of ${changes.length} files changed.` : 'Nothing to change. Tower was already set up here.');
  console.log(
    (await towerAnswers(url))
      ? `Tower answers at ${url}.`
      : `Tower does not answer at ${url} yet. The hooks stay silent until it runs (npm run dev in ${checkout}).`,
  );
  if (changed) console.log('Restart Claude Code or Cursor in this folder to load the hooks. Claude Code asks once to approve the tower MCP server.');
}

await main().catch((error) => fail(error.message));
