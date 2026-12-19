import type { Agent, AgentClient, Conflict, HookEventName, HookResponse, ID, InboundEmail, MemoryKind, TowerEngineApi } from './types';

export interface Scenario {
  start(): void;
  stop(): void;
  running(): boolean;
}

interface Actor {
  handle: string;
  client: AgentClient;
  sessionId: string;
}

interface Cast {
  mia: Actor;
  elif: Actor;
  lukas: Actor;
  jonas: Actor;
}

interface Step {
  at: number;
  run: () => void;
}

const REPO = 'ledgerline';

const ALPENROSE_EMAIL: InboundEmail = {
  from: 'clara.moser@alpenrose-hotels.example',
  fromName: 'Clara Moser',
  to: 'sophie.gruber@ledgerline.example',
  subject: 'PDF export times out and VAT is wrong for Austrian guests',
  messageId: '<november-pdf-vat@alpenrose-hotels.example>',
  source: 'demo',
  body: [
    'Dear Sophie,',
    '',
    'Two problems came up while we exported the November invoices for our largest property (640 rooms), and both block our month-end work.',
    '',
    'The PDF export times out. When I export all November invoices as PDF, the export runs for about 30 seconds and then stops with a timeout message. A single week exports fine. November has about 5,000 invoices for this property.',
    '',
    'VAT is wrong for Austrian guests. Since your update last week, invoices for guests with an Austrian address show the wrong VAT: 19% instead of 20%. We have found 212 affected invoices so far.',
    '',
    'Both fixes have to be live before our month-end close on December 31. A list of the affected invoices would also help, so we can issue credit notes where needed.',
    '',
    'I can send example invoice numbers or join a call any day this week.',
    '',
    'Kind regards,',
    'Clara Moser',
    'Head of Finance, Alpenrose Hotels',
  ].join('\n'),
};

export function createScenario(engine: TowerEngineApi, opts: { speed?: number } = {}): Scenario {
  const speed = opts.speed ?? 1;
  let timers: ReturnType<typeof setTimeout>[] = [];
  let active = false;

  function stop(): void {
    for (const timer of timers) clearTimeout(timer);
    timers = [];
    active = false;
  }

  function start(): void {
    if (active) return;
    active = true;
    const steps = storySteps(engine, castFor(engine));
    timers = steps.map((step, index) =>
      setTimeout(() => {
        step.run();
        if (index === steps.length - 1) stop();
      }, (step.at * 1000) / speed),
    );
  }

  return { start, stop, running: () => active };
}

function castFor(engine: TowerEngineApi): Cast {
  return {
    mia: { handle: 'mia', client: 'cursor', sessionId: seededSession(engine, 'mia', 'cursor') ?? 'sim-mia-cursor-1' },
    elif: { handle: 'elif', client: 'cursor', sessionId: seededSession(engine, 'elif', 'cursor') ?? 'sim-elif-cursor-1' },
    lukas: { handle: 'lukas', client: 'claude-code', sessionId: 'sim-lukas-cc-1' },
    jonas: { handle: 'jonas', client: 'claude-code', sessionId: 'sim-jonas-cc-2' },
  };
}

function seededSession(engine: TowerEngineApi, handle: string, client: AgentClient): string | undefined {
  const person = engine.state.people.find(p => p.handle === handle);
  if (!person) return undefined;
  return engine.state.agents.find(a => a.personId === person.id && a.client === client && a.simulated)?.sessionId;
}

function storySteps(engine: TowerEngineApi, { mia, elif, lukas, jonas }: Cast): Step[] {
  return [
    { at: 2, run: () => engine.ingestEmail(ALPENROSE_EMAIL) },
    { at: 6, run: () => hook(engine, lukas, 'session_start') },
    {
      at: 7,
      run: () =>
        hook(engine, lukas, 'prompt', {
          prompt: 'How are VAT rates resolved for Austrian guests? Trace where the guest country comes from and how src/billing/tax-rates.ts picks the rate.',
        }),
    },
    {
      at: 12,
      run: () =>
        hook(engine, mia, 'prompt', {
          prompt: 'Batch the export queue so CSV and PDF exports share one worker. Merge both pools in src/export/queue.ts behind a single runBatch().',
        }),
    },
    { at: 14, run: () => edit(engine, mia, 'src/export/queue.ts') },
    { at: 18, run: () => hook(engine, jonas, 'session_start') },
    {
      at: 18.8,
      run: () =>
        hook(engine, jonas, 'prompt', {
          prompt: 'PDF export times out for large invoice batches, about 5,000 invoices stop after 30 s. Pages should stream to the client as they render instead of buffering the whole file.',
        }),
    },
    { at: 20, run: () => edit(engine, jonas, 'src/export/queue.ts') },
    {
      at: 21.5,
      run: () =>
        say(engine, jonas, mia, 'Tower blocked my edit to src/export/queue.ts because your agent holds it. Are you changing the worker pool? I need runBatch() to stream PDF pages for large batches.'),
    },
    { at: 23, run: () => edit(engine, jonas, 'src/export/pdf-worker.ts') },
    {
      at: 26,
      run: () =>
        say(engine, mia, jonas, 'Yes. I am merging CSV and PDF into one worker in src/export/queue.ts. runBatch() is free in about ten minutes, and I will hand it to you then.'),
    },
    { at: 34, run: () => edit(engine, lukas, 'src/billing/tax-rates.ts') },
    { at: 35.5, run: () => edit(engine, lukas, 'src/billing/tax-rates.test.ts') },
    {
      at: 40,
      run: () =>
        hook(engine, elif, 'prompt', {
          prompt: 'Add idempotency keys to the Stripe webhook handler so a retry of a failed webhook never books the same payment twice. Store each key with the event id.',
        }),
    },
    { at: 42, run: () => edit(engine, elif, 'src/api/webhooks/stripe.ts') },
    {
      at: 48,
      run: () =>
        remember(engine, lukas, 'summary', ['Billing'],
          'VAT for Austrian guests showed 19% because the booking channel sends the guest country as "AUT" (ISO alpha-3) since release 4.12. src/billing/tax-rates.ts is keyed by alpha-2, found no match and fell back to the German 19%. The country code is now normalized to alpha-2 before the lookup, and src/billing/tax-rates.test.ts checks that AT gets 20%.'),
    },
    { at: 49, run: () => hook(engine, lukas, 'stop') },
    {
      at: 55,
      run: () =>
        remember(engine, mia, 'decision', ['Exports'],
          'CSV and PDF exports share one worker pool in src/export/queue.ts through runBatch(). A new export format registers a renderer instead of starting its own worker.'),
    },
    {
      at: 60,
      run: () =>
        handOff(engine, mia, jonas,
          'Merged my change to src/export/queue.ts. CSV and PDF now share one worker, and runBatch() is yours for page streaming.',
          "Mia's merge of the CSV and PDF workers is in. runBatch() goes to Jonas for PDF page streaming."),
    },
    { at: 68, run: () => edit(engine, jonas, 'src/export/queue.ts') },
    {
      at: 70,
      run: () =>
        hook(engine, jonas, 'prompt', {
          prompt: 'Add streaming to runBatch() so PDF batches send each page as soon as it renders. Test it with a 5,000 invoice batch.',
        }),
    },
    {
      at: 80,
      run: () =>
        remember(engine, elif, 'convention', ['API', 'Billing'],
          'Stripe webhook idempotency keys are the Stripe event id, stored for 24 hours in stripe_event_keys. A redelivered event inside that window gets a 200 and is not booked again.'),
    },
    {
      at: 84,
      run: () =>
        sendForReview(engine, elif, 'TWR-40',
          'TWR-40 is ready for review: failed Stripe webhooks retry with exponential backoff, events that fail 6 times land in stripe_dead_letters, and idempotency keys stop double bookings.'),
    },
    { at: 90, run: () => stopSimulatedAgents(engine) },
  ];
}

function hook(engine: TowerEngineApi, actor: Actor, event: HookEventName, detail: { prompt?: string; files?: string[]; tool?: string } = {}): HookResponse {
  return engine.hook({ client: actor.client, event, sessionId: actor.sessionId, person: actor.handle, repo: REPO, simulated: true, ...detail });
}

function edit(engine: TowerEngineApi, actor: Actor, file: string): HookResponse {
  if (actor.client !== 'claude-code') return hook(engine, actor, 'post_edit', { files: [file] });
  const pre = hook(engine, actor, 'pre_edit', { files: [file], tool: 'Edit' });
  if (pre.decision === 'block') return pre;
  return hook(engine, actor, 'post_edit', { files: [file], tool: 'Edit' });
}

function agentOf(engine: TowerEngineApi, actor: Actor): Agent | undefined {
  const person = engine.state.people.find(p => p.handle === actor.handle);
  if (!person) return undefined;
  return engine.state.agents.find(a => a.personId === person.id && a.sessionId === actor.sessionId);
}

function say(engine: TowerEngineApi, from: Actor, to: Actor, text: string): void {
  const sender = agentOf(engine, from);
  const receiver = agentOf(engine, to);
  if (!sender || !receiver) return;
  engine.postMessage({ fromId: sender.id, toId: receiver.id, text, kind: 'chat' });
}

function remember(engine: TowerEngineApi, actor: Actor, kind: MemoryKind, areaLabels: string[], text: string): void {
  const agent = agentOf(engine, actor);
  if (!agent) return;
  const areas = engine.state.areas.filter(area => areaLabels.includes(area.label)).map(area => area.id);
  engine.remember({ text, kind, authorId: agent.personId, source: { type: 'agent', id: agent.id }, areas });
}

function openConflictsBetween(engine: TowerEngineApi, a: ID, b: ID): Conflict[] {
  return engine.state.conflicts.filter(c => c.status === 'open' && c.agentIds.includes(a) && c.agentIds.includes(b));
}

function handOff(engine: TowerEngineApi, holder: Actor, receiver: Actor, text: string, note: string): void {
  const from = agentOf(engine, holder);
  const to = agentOf(engine, receiver);
  if (!from || !to) return;
  const open = openConflictsBetween(engine, from.id, to.id);
  engine.postMessage({ fromId: from.id, toId: to.id, text, kind: 'chat', refs: open.map(c => c.id) });
  for (const conflict of open) engine.resolveConflict(conflict.id, 'handoff', from.id, note);
}

function sendForReview(engine: TowerEngineApi, actor: Actor, taskKey: string, summary: string): void {
  const agent = agentOf(engine, actor);
  const task = engine.state.tasks.find(t => t.key === taskKey);
  const pm = engine.state.people.find(p => p.role === 'pm');
  if (!agent || !task || !pm || task.status !== 'active') return;
  const files = engine.state.claims.find(c => c.agentId === agent.id && c.status === 'active')?.files ?? [];
  const text = files.length ? `${summary} Files: ${files.join(', ')}.` : summary;
  engine.postMessage({ fromId: agent.id, toId: pm.id, text, kind: 'chat', refs: [task.id] });
  engine.updateTask(task.id, { status: 'review' });
}

function stopSimulatedAgents(engine: TowerEngineApi): void {
  const { agents, people } = engine.state;
  for (const agent of agents) {
    if (!agent.simulated || agent.status !== 'working') continue;
    const person = people.find(p => p.id === agent.personId);
    if (!person) continue;
    engine.hook({ client: agent.client, event: 'stop', sessionId: agent.sessionId, person: person.handle, repo: agent.repo, simulated: true });
  }
}
