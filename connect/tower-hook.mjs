#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUEST_TIMEOUT_MS = 1500;
const GUARD_MS = 2200;
const PROMPT_LIMIT = 2000;
const CONFIG_FILE = '.tower.json';

const EVENTS = {
  claude: new Map([
    ['SessionStart', 'session_start'],
    ['UserPromptSubmit', 'prompt'],
    ['PreToolUse', 'pre_edit'],
    ['PostToolUse', 'post_edit'],
    ['Stop', 'stop'],
  ]),
  cursor: new Map([
    ['sessionStart', 'session_start'],
    ['beforeSubmitPrompt', 'prompt'],
    ['preToolUse', 'pre_edit'],
    ['afterFileEdit', 'post_edit'],
    ['stop', 'stop'],
  ]),
};

const CLAUDE_EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const CURSOR_EDIT_TOOLS = new Set(['Write']);

const SECRET_PATTERNS = [
  [/-----BEGIN [A-Z0-9 ]*KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*KEY(?: BLOCK)?-----|$)/g, '[redacted key]'],
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]+@/gi, '$1[redacted]@'],
  [/\bsk-[A-Za-z0-9_-]{12,}/g, '[redacted]'],
  [/\b(?:[rs]k_(?:live|test)|whsec|npm)_[A-Za-z0-9]{10,}/g, '[redacted]'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g, '[redacted]'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[redacted]'],
  [/\bAIza[0-9A-Za-z_-]{35}/g, '[redacted]'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, '[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[redacted]'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/g, 'Bearer [redacted]'],
  [/([A-Za-z0-9_.-]{0,40}(?:token|secret|password|passwd|key)[A-Za-z0-9_.-]{0,40}["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s"',;&]+)/gi, '$1[redacted]'],
];

export function redactSecrets(text) {
  return SECRET_PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text);
}

export function cleanPrompt(text) {
  return redactSecrets(text.trim().slice(0, PROMPT_LIMIT * 2)).slice(0, PROMPT_LIMIT);
}

export function findUp(start, name) {
  let dir = resolve(start);
  for (;;) {
    if (existsSync(join(dir, name))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function loadConfig(file) {
  const saved = file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const url = process.env.TOWER_URL || saved.url;
  const token = process.env.TOWER_TOKEN || saved.token;
  const user = process.env.TOWER_USER || saved.user;
  if (!url || !token || !user) return undefined;
  return { url: String(url).replace(/\/+$/, ''), token: String(token), user: String(user) };
}

function realPath(path) {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(realPath(parent), basename(path));
}

export function repoPath(root, file) {
  const rel = relative(realPath(root), realPath(resolve(root, file)));
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return undefined;
  return rel.split(sep).join('/');
}

export async function postHook(config, event) {
  const res = await fetch(`${config.url}/api/hook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.token}` },
    body: JSON.stringify(event),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Tower answered ${res.status}`);
  return res.json();
}

function strings(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item.length > 0) : [];
}

function toolInput(payload) {
  const input = payload.tool_input;
  if (typeof input === 'string' && input.startsWith('{')) return JSON.parse(input);
  return input && typeof input === 'object' ? input : {};
}

function inputPath(input) {
  return strings([input.file_path, input.notebook_path, input.path, input.target_file, input.filePath]).slice(0, 1);
}

function touchedFiles(client, hookName, payload) {
  if (client === 'cursor' && hookName === 'afterFileEdit') return strings([payload.file_path]);
  if (client === 'cursor' && hookName === 'beforeSubmitPrompt') {
    return strings((payload.attachments ?? []).filter((a) => a && a.type === 'file').map((a) => a.file_path));
  }
  const tools = client === 'claude' ? CLAUDE_EDIT_TOOLS : CURSOR_EDIT_TOOLS;
  if (!tools.has(payload.tool_name)) return [];
  return inputPath(toolInput(payload));
}

function locate(payload, files) {
  const roots = strings(payload.workspace_roots);
  const env = [process.env.CLAUDE_PROJECT_DIR, process.env.CURSOR_PROJECT_DIR];
  const starts = strings([...files.filter(isAbsolute).map(dirname), payload.cwd, ...roots, ...env, process.cwd()]);
  for (const start of starts) {
    const dir = findUp(start, CONFIG_FILE);
    if (dir) return { root: dir, configFile: join(dir, CONFIG_FILE) };
  }
  const base = strings([...roots, ...env, payload.cwd, process.cwd()])[0];
  return { root: findUp(base, '.git') ?? resolve(base) };
}

function isCursorPayload(payload) {
  return 'cursor_version' in payload || 'conversation_id' in payload;
}

function joinUnique(...parts) {
  return [...new Set(parts.map((part) => (part ?? '').trim()).filter(Boolean))].join('\n');
}

function claudeAnswer(hookName, response) {
  const context = (response.context ?? '').trim();
  if (hookName === 'PreToolUse' && response.decision === 'block') {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: joinUnique(response.reason, context) || 'Tower blocked this edit.',
      },
    };
  }
  if (hookName === 'Stop' || !context) return undefined;
  return { hookSpecificOutput: { hookEventName: hookName, additionalContext: context } };
}

function cursorAnswer(hookName, response) {
  const context = (response.context ?? '').trim();
  if (hookName === 'sessionStart') return context ? { additional_context: context } : undefined;
  if (hookName === 'beforeSubmitPrompt') return { continue: true };
  if (hookName !== 'preToolUse') return undefined;
  if (response.decision !== 'block') return { permission: 'allow' };
  const message = joinUnique(response.reason, context) || 'Tower blocked this edit.';
  return { permission: 'deny', user_message: message, agent_message: message };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function run(client, hookName) {
  const event = EVENTS[client]?.get(hookName);
  if (!event) return undefined;
  const payload = JSON.parse(await readStdin());
  if (client === 'claude' && isCursorPayload(payload)) return undefined;
  const sessionId = payload.session_id ?? payload.conversation_id;
  if (typeof sessionId !== 'string' || !sessionId) return undefined;
  const absolute = touchedFiles(client, hookName, payload);
  const isEdit = event === 'pre_edit' || event === 'post_edit';
  if (isEdit && absolute.length === 0) return undefined;
  const place = locate(payload, absolute);
  const config = loadConfig(place.configFile);
  if (!config) return undefined;
  const files = strings(absolute.map((file) => repoPath(place.root, file)));
  if (isEdit && files.length === 0) return undefined;
  const prompt = typeof payload.prompt === 'string' ? cleanPrompt(payload.prompt) : '';
  const tool = typeof payload.tool_name === 'string' ? payload.tool_name : 'Write';
  const response = await postHook(config, {
    client: client === 'claude' ? 'claude-code' : 'cursor',
    event,
    sessionId,
    person: config.user,
    repo: basename(place.root),
    ...(prompt ? { prompt } : {}),
    ...(files.length ? { files } : {}),
    ...(isEdit ? { tool } : {}),
    at: Date.now(),
  });
  return client === 'claude' ? claudeAnswer(hookName, response) : cursorAnswer(hookName, response);
}

function answer(output) {
  if (!output) return process.exit(0);
  process.stdout.write(`${JSON.stringify(output)}\n`, () => process.exit(0));
}

function isEntryPoint() {
  return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
}

if (isEntryPoint()) {
  const [client, hookName] = process.argv.slice(2);
  setTimeout(() => process.exit(0), GUARD_MS).unref();
  run(client, hookName).then(answer, () => process.exit(0));
}
