import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE, type SSEStreamingApi } from 'hono/streaming';
import type { z } from 'zod';
import { TowerEngine } from '../core/engine';
import { searchMemory } from '../core/memory';
import { createScenario } from '../core/scenario';
import { createSeedState } from '../core/seed';
import type { Action, ActionResult, ID, TowerEngineApi, TriagePlan } from '../core/types';
import type { ClientInfo } from '../web/src/client/tower';
import { CLAUDE_MODEL, claudeConfigured, triageWithClaude } from './claude';
import { describeGmailError, gmailConfigured, pollNow, startGmail } from './gmail';
import { ActionSchema, describeIssues, HookEventSchema, InboundEmailSchema } from './schemas';
import { createPersister, dataDir, loadState, loadToken, projectRoot } from './store';

const envFile = join(projectRoot, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const HOST = process.env.TOWER_HOST?.trim() || '127.0.0.1';
const PORT = Number(process.env.TOWER_PORT) || 4319;
const STATE_DEBOUNCE_MS = 120;
const HEARTBEAT_MS = 20_000;
const TICK_MS = 30_000;
const INFO_CHECK_MS = 5_000;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_MEMORY_LIMIT = 20;
const GMAIL_OFF = 'Gmail is not connected. Set GMAIL_USER and GMAIL_APP_PASSWORD in .env and restart.';
const TOKEN_MISSING = 'Missing or wrong workspace token. Send Authorization: Bearer <token> with the token from data/token or TOWER_TOKEN.';
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const FORWARDING_HEADERS = ['x-forwarded-for', 'forwarded', 'x-real-ip'];

type StreamEvent = 'state' | 'info';
type ServerInfo = ClientInfo & { scenarioRunning: boolean };
type ScenarioOp = Extract<Action, { type: 'scenario' }>['op'];
type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

const dir = dataDir();
const persister = createPersister(dir);
const workspaceToken = loadToken(dir);
const tokenDigest = digest(workspaceToken.token);
const engine: TowerEngineApi = new TowerEngine(loadState(dir));
const scenario = createScenario(engine);
const serverUrl = `http://${HOST.includes(':') ? `[${HOST}]` : HOST}:${PORT}`;
const distDir = join(projectRoot, 'dist');
const listeners = new Set<(event: StreamEvent, data: string) => void>();
const triaging = new Map<ID, Promise<TriagePlan>>();

let stateTimer: NodeJS.Timeout | undefined;
let lastInfo = JSON.stringify(clientInfo());

engine.subscribe(state => {
  persister.save(state);
  stateTimer ??= setTimeout(broadcastState, STATE_DEBOUNCE_MS);
});

function clientInfo(): ServerInfo {
  return {
    mode: 'live',
    ai: claudeConfigured() ? 'claude' : 'heuristic',
    gmail: gmailMode(),
    scenario: true,
    scenarioRunning: scenario.running(),
    serverUrl,
  };
}

function gmailMode(): ClientInfo['gmail'] {
  if (gmailConfigured()) return 'imap';
  return engine.state.emails.some(email => email.source === 'webhook') ? 'webhook' : 'off';
}

function broadcast(event: StreamEvent, data: string): void {
  for (const listener of listeners) listener(event, data);
}

function broadcastState(): void {
  stateTimer = undefined;
  if (listeners.size > 0) broadcast('state', JSON.stringify(engine.state));
  refreshInfo();
}

function refreshInfo(): void {
  const next = JSON.stringify(clientInfo());
  if (next === lastInfo) return;
  lastInfo = next;
  broadcast('info', next);
}

async function streamTo(stream: SSEStreamingApi): Promise<void> {
  const send = (event: StreamEvent, data: string) => void stream.writeSSE({ event, data });
  listeners.add(send);
  const heartbeat = setInterval(() => void stream.write(': ping\n\n'), HEARTBEAT_MS);
  await stream.writeSSE({ event: 'info', data: JSON.stringify(clientInfo()) });
  await stream.writeSSE({ event: 'state', data: JSON.stringify(engine.state) });
  if (!stream.aborted) await new Promise<void>(resolve => stream.onAbort(resolve));
  clearInterval(heartbeat);
  listeners.delete(send);
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

function tokenMatches(candidate: string | undefined): boolean {
  if (!candidate) return false;
  return timingSafeEqual(digest(candidate), tokenDigest);
}

function bearerToken(c: Context): string | undefined {
  return /^Bearer\s+(\S+)\s*$/i.exec(c.req.header('authorization') ?? '')?.[1];
}

function streamToken(c: Context): string | undefined {
  return c.req.path === '/api/stream' ? c.req.query('token') : undefined;
}

function hostnameOf(host: string): string {
  return URL.parse(`http://${host}`)?.hostname ?? '';
}

function originAllowed(origin: string, host: string): boolean {
  const url = URL.parse(origin);
  return url !== null && (url.host === host || LOOPBACK.has(url.hostname));
}

function arrivedLocally(c: Context): boolean {
  if (FORWARDING_HEADERS.some(name => c.req.header(name))) return false;
  return LOOPBACK.has(hostnameOf(c.req.header('host') ?? ''));
}

const guardRemote: MiddlewareHandler = async (c, next) => {
  const origin = c.req.header('origin');
  if (c.req.method !== 'GET' && origin && !originAllowed(origin, c.req.header('host') ?? '')) {
    return c.json({ ok: false, error: 'Tower blocks cross-site requests. Call it from the Tower app or a local script.' }, 403);
  }
  if (!arrivedLocally(c) && !tokenMatches(bearerToken(c)) && !tokenMatches(streamToken(c))) {
    return c.json({ ok: false, error: `This request did not come from localhost, so every route needs the token. ${TOKEN_MISSING}` }, 401);
  }
  await next();
};

const requireToken: MiddlewareHandler = async (c, next) => {
  if (!tokenMatches(bearerToken(c))) return c.json({ ok: false, error: TOKEN_MISSING }, 401);
  await next();
};

const INVALID_JSON = Symbol('invalid-json');

async function parseBody<T>(c: Context, schema: z.ZodType<T>): Promise<Parsed<T>> {
  const body: unknown = await c.req.json().catch((error: unknown) => {
    if (error instanceof SyntaxError) return INVALID_JSON;
    throw error;
  });
  if (body === INVALID_JSON) return { ok: false, error: 'Request body is not valid JSON.' };
  const result = schema.safeParse(body);
  return result.success ? { ok: true, value: result.data } : { ok: false, error: describeIssues(result.error) };
}

function logFailure(context: string, error: unknown): void {
  const kind = error instanceof Error ? error.constructor.name : typeof error;
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[tower] ${context}: ${kind}: ${message}`);
}

function failureOf(error: unknown): ActionResult {
  return { ok: false, error: error instanceof Error ? error.message : String(error) };
}

function triage(emailId: ID): Promise<TriagePlan> {
  const running = triaging.get(emailId);
  if (running) return running;
  const job = runTriage(emailId).finally(() => triaging.delete(emailId));
  triaging.set(emailId, job);
  return job;
}

async function runTriage(emailId: ID): Promise<TriagePlan> {
  if (!claudeConfigured()) return engine.triageHeuristic(emailId);
  const context = engine.triageContext(emailId);
  try {
    return engine.applyTriage(emailId, await triageWithClaude(context));
  } catch (error) {
    logFailure('Claude triage failed, using the heuristic', error);
    return engine.triageHeuristic(emailId);
  }
}

async function importFromGmail(): Promise<ActionResult> {
  if (!gmailConfigured()) return { ok: false, error: GMAIL_OFF };
  return pollNow().then(
    (imported): ActionResult => ({ ok: true, imported }),
    (error: unknown): ActionResult => ({ ok: false, error: describeGmailError(error) }),
  );
}

function runScenario(op: ScenarioOp): ActionResult {
  if (op === 'start') scenario.start();
  if (op === 'stop') scenario.stop();
  if (op === 'reset') {
    scenario.stop();
    engine.replace(createSeedState());
  }
  refreshInfo();
  return { ok: true };
}

async function perform(action: Action): Promise<ActionResult> {
  switch (action.type) {
    case 'triage':
      return { ok: true, plan: await triage(action.emailId) };
    case 'apply-triage':
      return { ok: true, plan: engine.applyTriage(action.emailId, action.draft) };
    case 'dispatch':
      return { ok: true, tasks: engine.dispatch(action.triageId, action.picks, action.byId) };
    case 'message':
      engine.postMessage({ fromId: action.fromId, toId: action.toId, text: action.text, kind: action.kind });
      return { ok: true };
    case 'remember':
      engine.remember({ text: action.text, kind: action.kind, authorId: action.authorId, areas: action.areas });
      return { ok: true };
    case 'resolve':
      engine.resolveConflict(action.conflictId, action.resolution, action.byId, action.note);
      return { ok: true };
    case 'task':
      return { ok: true, tasks: [engine.updateTask(action.taskId, { status: action.status, assigneeId: action.assigneeId })] };
    case 'email':
      engine.ingestEmail(action.email);
      return { ok: true };
    case 'gmail-import':
      return importFromGmail();
    case 'scenario':
      return runScenario(action.op);
  }
}

function memoryLimit(value: string | undefined): number | undefined {
  const limit = Number(value);
  return Number.isInteger(limit) && limit > 0 ? Math.min(limit, MAX_MEMORY_LIMIT) : undefined;
}

const app = new Hono();

app.use(
  '/api/*',
  guardRemote,
  bodyLimit({
    maxSize: MAX_BODY_BYTES,
    onError: c => c.json({ ok: false, error: 'Request body is larger than 256 KB.' }, 413),
  }),
);

app.get('/api/state', c => c.json(engine.state));

app.get('/api/info', c => c.json(clientInfo()));

app.get('/api/stream', c => streamSSE(c, streamTo));

app.post('/api/act', async c => {
  const body = await parseBody(c, ActionSchema);
  if (!body.ok) return c.json(body, 400);
  const result = await perform(body.value).catch(failureOf);
  return c.json(result, result.ok ? 200 : 400);
});

app.post('/api/hook', requireToken, async c => {
  const body = await parseBody(c, HookEventSchema);
  if (!body.ok) return c.json(body, 400);
  return c.json(engine.hook(body.value));
});

app.post('/api/inbound/email', requireToken, async c => {
  const body = await parseBody(c, InboundEmailSchema);
  if (!body.ok) return c.json(body, 400);
  return c.json({ ok: true, emailId: engine.ingestEmail(body.value).id });
});

app.get('/api/inbox', requireToken, c => {
  const person = c.req.query('person')?.trim();
  if (!person) return c.json({ ok: false, error: 'Add ?person=<handle> to the request.' }, 400);
  try {
    return c.json(engine.inbox(person));
  } catch (error) {
    return c.json(failureOf(error), 404);
  }
});

app.get('/api/memory', requireToken, c =>
  c.json(searchMemory(engine.state, c.req.query('q') ?? '', memoryLimit(c.req.query('limit')))),
);

const serveDist = existsSync(distDir);
if (serveDist) app.use('/*', serveStatic({ root: distDir }));

app.notFound(c => {
  if (c.req.path.startsWith('/api/')) return c.json({ ok: false, error: `No route for ${c.req.method} ${c.req.path}.` }, 404);
  return c.text('Tower API is running. For the app, run npm run dev and open http://localhost:5317, or run npm run build and restart.', 404);
});

app.onError((error, c) => {
  logFailure(`${c.req.method} ${c.req.path}`, error);
  return c.json({ ok: false, error: error.message }, 500);
});

const gmailOn = startGmail(engine);
setInterval(() => engine.tick(), TICK_MS);
setInterval(refreshInfo, INFO_CHECK_MS);

const server = serve({ fetch: app.fetch, hostname: HOST, port: PORT }, () => {
  console.log(`Tower listening on ${serverUrl}`);
  console.log(`Workspace token: ${workspaceToken.origin}`);
  console.log(`State file: ${join(dir, 'tower.json')}`);
  console.log(`Triage: ${claudeConfigured() ? `Claude (${CLAUDE_MODEL})` : 'heuristic. Set ANTHROPIC_API_KEY in .env to triage with Claude.'}`);
  console.log(`Gmail: ${gmailOn ? 'polling INBOX every 30 s' : 'off. Set GMAIL_USER and GMAIL_APP_PASSWORD in .env to poll Gmail.'}`);
  if (serveDist) console.log(`Serving the built app from ${distDir}`);
});

server.on('error', error => {
  logFailure(`Tower could not listen on ${serverUrl}. Stop the other process or set TOWER_PORT`, error);
  process.exit(1);
});

function shutdown(): void {
  scenario.stop();
  persister.flush();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
