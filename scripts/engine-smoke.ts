import assert from 'node:assert/strict';
import { TowerEngine } from '../core/engine';
import { buildGraph } from '../core/graph';
import { searchMemory } from '../core/memory';
import { areaForPath, areasForText, normalizePath } from '../core/areas';
import { similarity, tokenize } from '../core/text';
import type { HookEvent, WorkspaceState } from '../core/types';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const start = Date.UTC(2026, 11, 19, 9, 0, 0);
let clock = start;
const advance = (minutes: number) => {
  clock += minutes * MINUTE;
};

function fixture(): WorkspaceState {
  return {
    version: 1,
    name: 'Fixture',
    people: [
      { id: 'p-anna', handle: 'anna', name: 'Anna Weber', role: 'dev', hue: 20 },
      { id: 'p-jonas', handle: 'jonas', name: 'Jonas Brandt', role: 'dev', hue: 200 },
      { id: 'p-mara', handle: 'mara', name: 'Mara Lind', role: 'pm', hue: 300 },
    ],
    agents: [],
    areas: [
      { id: 'billing', label: 'Billing', paths: ['src/billing/'], keywords: ['invoice', 'vat', 'proration', 'credit note'] },
      { id: 'exports', label: 'Exports', paths: ['src/export/'], keywords: ['pdf', 'csv', 'export'] },
      { id: 'auth', label: 'Auth', paths: ['src/auth/'], keywords: ['login', 'sso', 'password'] },
    ],
    customers: [],
    emails: [],
    tasks: [],
    claims: [],
    conflicts: [],
    messages: [],
    memory: [
      {
        id: 'mem-pdf',
        text: 'PDF export renders invoices in batches of 200 to stay under the worker timeout.',
        kind: 'decision',
        authorId: 'p-jonas',
        source: { type: 'person', id: 'p-jonas' },
        areas: ['exports'],
        entities: [],
        createdAt: start - 3 * DAY,
      },
      {
        id: 'mem-vat',
        text: 'VAT on credit notes is rounded per line, never per total.',
        kind: 'convention',
        authorId: 'p-anna',
        source: { type: 'person', id: 'p-anna' },
        areas: ['billing'],
        entities: [],
        createdAt: start - 2 * DAY,
      },
    ],
    triage: [],
    activity: [],
    taskSeq: 43,
  };
}

const anna = (event: HookEvent['event'], extra: Partial<HookEvent> = {}): HookEvent => ({ client: 'claude-code', event, sessionId: 'anna-1', person: 'anna', repo: 'ledger', ...extra });
const jonas = (event: HookEvent['event'], extra: Partial<HookEvent> = {}): HookEvent => ({ client: 'cursor', event, sessionId: 'jonas-1', person: 'jonas', repo: 'ledger', ...extra });

function checkText(): void {
  const areas = fixture().areas;
  assert.equal(areaForPath(areas, './src/billing/credit.ts'), 'billing');
  assert.equal(areaForPath(areas, '/src/export/pdf.ts'), 'exports');
  assert.equal(areaForPath(areas, '/Users/anna/code/ledger/src/auth/login.ts'), 'auth');
  assert.equal(areaForPath(areas, 'README.md'), undefined);
  assert.equal(normalizePath('src\\billing\\.\\credit.ts'), 'src/billing/credit.ts');
  assert.equal(normalizePath('src/billing/../export//pdf.ts'), 'src/export/pdf.ts');
  assert.equal(normalizePath('src/billing/'), 'src/billing/');
  assert.equal(normalizePath('../../etc/passwd'), '');
  assert.equal(normalizePath('src/../../outside.ts'), '');
  assert.deepEqual(areasForText(areas, 'The PDF export of the VAT invoice report, as CSV export'), ['exports', 'billing']);
  assert.deepEqual(tokenize('The exports are failing for the invoices'), ['export', 'fail', 'invoice']);
  assert.equal(similarity('PDF export times out', 'pdf export timed out'), similarity('pdf export time out', 'PDF export timed out'));
  assert.equal(similarity('fix the pdf export', 'fix the pdf export'), 1);
  assert.equal(similarity('pdf export', 'login password'), 0);
}

function checkSameFileFlow(): void {
  clock = start;
  const engine = new TowerEngine(fixture(), () => clock);
  let notified = 0;
  const off = engine.subscribe(() => {
    notified += 1;
  });

  engine.hook(anna('session_start'));
  engine.hook(anna('prompt', { prompt: 'Fix the VAT rounding on credit notes in the billing module' }));
  assert.equal(engine.hook(anna('pre_edit', { files: ['src/billing/credit.ts'] })).decision, 'allow');
  engine.hook(anna('post_edit', { files: ['./src/billing/credit.ts'] }));
  const annaClaim = engine.state.claims.find(c => c.personId === 'p-anna' && c.status === 'active');
  assert.ok(annaClaim, 'Anna has an active claim');
  assert.deepEqual(annaClaim.files, ['src/billing/credit.ts']);
  assert.deepEqual(annaClaim.areas, ['billing']);

  advance(3);
  engine.hook(jonas('session_start'));
  engine.hook(jonas('prompt', { prompt: 'Refactor credit note totals and the VAT summary line' }));
  const blocked = engine.hook(jonas('pre_edit', { files: ['src/billing/credit.ts'] }));
  assert.equal(blocked.decision, 'block');
  assert.match(blocked.reason ?? '', /Anna Weber \(Claude Code\)/);
  assert.match(blocked.reason ?? '', /3m ago/);
  assert.match(blocked.reason ?? '', /tower_send/);
  assert.match(blocked.context, /^Tower: /);
  assert.ok(!engine.state.claims.find(c => c.personId === 'p-jonas')?.files.includes('src/billing/credit.ts'), 'pre_edit does not add files');

  const critical = () => engine.state.conflicts.filter(c => c.status === 'open' && c.kind === 'same-file' && c.severity === 'critical');
  assert.equal(critical().length, 1, 'a block opens one critical conflict');

  engine.hook(jonas('post_edit', { files: ['src/billing/credit.ts'] }));
  assert.equal(critical().length, 1, 'post_edit refreshes instead of duplicating');
  engine.hook(jonas('post_edit', { files: ['src/billing/credit.ts'] }));
  assert.equal(critical().length, 1, 'repeated post_edit does not duplicate');
  assert.equal(engine.state.conflicts.length, 1);

  const annaView = engine.hook(anna('prompt', { prompt: 'continue' }));
  assert.equal(annaView.decision, 'warn');
  assert.match(annaView.context, /Tower: open conflict\. Same file src\/billing\/credit\.ts with Jonas Brandt \(Cursor\)/);

  const conflict = critical()[0];
  const jonasClaimId = engine.state.claims.find(c => c.personId === 'p-jonas' && c.status === 'active')?.id;
  assert.deepEqual(conflict.claimIds, [jonasClaimId, annaClaim.id], 'newcomer first, holder second');
  assert.equal(engine.state.messages.filter(m => m.kind === 'alert').length, 1);

  const before = engine.state;
  engine.resolveConflict(conflict.id, 'handoff', 'p-mara', 'Jonas takes the credit note file');
  const after = engine.state;
  assert.equal(after.conflicts[0].status, 'resolved');
  assert.equal(after.conflicts[0].resolution, 'handoff');
  assert.ok(!after.claims.find(c => c.id === annaClaim.id)?.files.includes('src/billing/credit.ts'), 'handoff removes the file from the yielding claim');
  assert.ok(after.claims.find(c => c.id === jonasClaimId)?.files.includes('src/billing/credit.ts'));
  assert.equal(after.messages.filter(m => m.kind === 'handoff' && m.toId === 'p-jonas').length, 1);
  assert.equal(after.messages.filter(m => m.kind === 'handoff' && m.toId === 'p-anna').length, 1);
  assert.equal(after.version, before.version + 1);
  assert.notEqual(after, before);
  assert.notEqual(after.conflicts, before.conflicts);
  assert.equal(after.areas, before.areas, 'unchanged arrays keep their reference');
  assert.equal(after.people, before.people);

  engine.hook(jonas('post_edit', { files: ['src/billing/credit.ts'] }));
  assert.equal(engine.state.conflicts.filter(c => c.status === 'open').length, 0, 'no new conflict after handoff');

  const email = engine.ingestEmail({
    from: 'Lena Huber <lena@alpenrose-hotels.example>',
    subject: 'PDF export times out',
    body: 'Hi team,\n\nUnfortunately the PDF export times out when we export more than 600 invoices, which blocks our month-end closing. Could you also add a CSV download for the VAT report?\n\nThanks,\nLena',
    messageId: '<m1@alpenrose-hotels.example>',
    source: 'demo',
  });
  const again = engine.ingestEmail({ from: 'lena@alpenrose-hotels.example', subject: 'PDF export times out', body: 'dup', messageId: '<m1@alpenrose-hotels.example>', source: 'demo' });
  assert.equal(again.id, email.id, 'ingest dedupes by messageId');
  assert.equal(engine.state.emails.length, 1);
  const customer = engine.state.customers.find(c => c.id === email.customerId);
  assert.equal(customer?.name, 'Alpenrose Hotels');
  assert.equal(email.status, 'new');

  const context = engine.triageContext(email.id);
  assert.equal(context.people.length, 3);
  assert.ok(context.memory.some(m => m.id === 'mem-pdf'));

  const plan = engine.triageHeuristic(email.id);
  assert.equal(plan.engine, 'heuristic');
  assert.ok(plan.asks.length >= 1);
  const pdfAsk = plan.asks.find(a => a.areas.includes('exports'));
  assert.ok(pdfAsk, 'an Exports ask exists');
  assert.ok(pdfAsk.title.length < 70);
  assert.match(pdfAsk.title, /^Fix: PDF export times out/);
  assert.equal(pdfAsk.suggestedAssigneeId, 'p-jonas');
  assert.match(pdfAsk.why, /Wrote 1 of 1 Exports memory/);
  assert.ok(pdfAsk.acceptance.length >= 2 && pdfAsk.acceptance.length <= 3);
  assert.equal(plan.urgency, 'high');
  assert.equal(plan.intent, 'bug');
  assert.ok(plan.memoryIds.includes('mem-pdf'));
  assert.equal(engine.state.emails[0].status, 'triaged');
  assert.equal(engine.state.emails[0].triageId, plan.id);

  const replan = engine.triageHeuristic(email.id);
  assert.equal(engine.state.triage.filter(p => p.emailId === email.id).length, 1, 'a new plan replaces the old one');
  assert.equal(engine.state.emails[0].triageId, replan.id);

  const tasks = engine.dispatch(replan.id, replan.asks.map((_, askIndex) => ({ askIndex })), 'p-mara');
  assert.equal(tasks.length, replan.asks.length);
  assert.equal(tasks[0].key, 'TWR-44');
  assert.equal(engine.state.taskSeq, 43 + tasks.length);
  assert.equal(engine.state.emails[0].status, 'dispatched');
  const pdfTask = tasks.find(t => t.areas.includes('exports'));
  assert.ok(pdfTask);
  assert.equal(pdfTask.assigneeId, 'p-jonas');
  const dispatchMessage = engine.state.messages.find(m => m.kind === 'dispatch' && m.toId === 'p-jonas');
  assert.ok(dispatchMessage);
  assert.ok(dispatchMessage.text.startsWith(`${pdfTask.key} from Alpenrose Hotels: Fix: PDF export times out`), dispatchMessage.text);

  advance(1);
  const first = engine.hook(jonas('prompt', { prompt: `Work on ${pdfTask.key}, the PDF export timeout for 600 invoices` }));
  assert.ok(first.context.includes(`Tower: message from Mara Lind: ${pdfTask.key} from Alpenrose Hotels`), first.context);
  assert.ok(first.context.includes(`Tower: ${pdfTask.key} is assigned to you`));
  assert.ok(first.context.includes('Acceptance: '));
  const jonasNow = engine.state.claims.find(c => c.personId === 'p-jonas' && c.status === 'active');
  assert.equal(jonasNow?.taskId, pdfTask.id, 'prompt with the key links the claim');
  assert.equal(engine.state.tasks.find(t => t.id === pdfTask.id)?.status, 'active');

  const second = engine.hook(jonas('prompt', { prompt: 'Now batch the PDF rendering in src/export/pdf.ts' }));
  assert.ok(!second.context.includes('Tower: message from Mara Lind'), 'a message is delivered once');
  assert.ok(engine.state.messages.find(m => m.id === dispatchMessage.id)?.readBy.includes('p-jonas'));
  engine.hook(jonas('post_edit', { files: ['src/export/pdf.ts'] }));

  const memory = engine.remember({ text: 'Jonas owns TWR-44 for Alpenrose Hotels, PDF batches stay at 200', kind: 'fact', authorId: 'p-mara' });
  assert.deepEqual(memory.areas, ['exports']);
  assert.ok(memory.entities.includes('p-jonas'));
  assert.ok(memory.entities.includes(pdfTask.id));
  assert.ok(memory.entities.includes(customer.id));

  const hits = searchMemory(engine.state, 'pdf export timeout');
  assert.ok(hits.length > 0);
  assert.equal(hits[0].item.id, 'mem-pdf');
  assert.ok(hits.every(h => h.score > 0));
  assert.deepEqual(searchMemory(engine.state, 'the and of'), []);

  const graph = buildGraph(engine.state, clock);
  assert.ok(graph.nodes.length > 0 && graph.edges.length > 0);
  const types = new Set(graph.edges.map(e => e.type));
  for (const type of ['runs', 'owns', 'in', 'for', 'from', 'became', 'about', 'by', 'mentions', 'editing']) assert.ok(types.has(type), `edge ${type}`);
  const ids = new Set(graph.nodes.map(n => n.id));
  assert.ok(graph.edges.every(e => ids.has(e.source) && ids.has(e.target)), 'no dangling edges');
  assert.ok(graph.nodes.some(n => n.id === 'file:src/export/pdf.ts' && n.type === 'file' && n.weight > 1));

  const inbox = engine.inbox('jonas');
  assert.equal(inbox.person.id, 'p-jonas');
  assert.ok(inbox.tasks.some(t => t.id === pdfTask.id));
  assert.match(inbox.traffic, /active claim/);
  assert.match(engine.traffic(), /Jonas Brandt \(Cursor\)/);

  advance(16);
  engine.tick();
  assert.equal(engine.state.claims.filter(c => c.status === 'active').length, 0, 'tick releases idle claims');
  advance(20);
  engine.tick();
  assert.ok(engine.state.agents.every(a => a.status === 'offline'), 'tick marks quiet agents offline');
  const settled = engine.state.version;
  engine.tick();
  assert.equal(engine.state.version, settled, 'tick without changes does not commit');

  assert.ok(notified > 10);
  off();
  engine.postMessage({ fromId: 'p-mara', text: 'Standup in 5' });
  const n = notified;
  engine.postMessage({ fromId: 'p-mara', text: 'Again' });
  assert.equal(notified, n, 'unsubscribe stops notifications');
}

function checkCursorOnlyFlow(): void {
  clock = start;
  const engine = new TowerEngine(fixture(), () => clock);
  engine.hook({ client: 'cursor', event: 'post_edit', sessionId: 'a', person: 'anna', files: ['src/export/csv.ts'] });
  advance(1);
  engine.hook({ client: 'cursor', event: 'post_edit', sessionId: 'b', person: 'nora', files: ['src/export/csv.ts'] });
  engine.hook({ client: 'cursor', event: 'post_edit', sessionId: 'b', person: 'nora', files: ['src/export/csv.ts'] });
  const open = engine.state.conflicts.filter(c => c.status === 'open');
  assert.equal(open.length, 1, 'post_edit alone creates exactly one conflict');
  assert.equal(open[0].severity, 'critical');
  assert.equal(open[0].areaId, 'exports');
  const nora = engine.state.people.find(p => p.handle === 'nora');
  assert.equal(nora?.role, 'dev');
  assert.equal(nora?.name, 'Nora');
  engine.resolveConflict(open[0].id, 'hold', 'p-mara');
  assert.equal(engine.state.messages.filter(m => m.kind === 'system' && m.toId === nora.id).length, 1);
  const unknown = engine.hook({ client: 'cursor', event: 'post_edit', sessionId: 'b', person: 'nora', files: ['notes/todo.md'] });
  assert.equal(unknown.decision, 'allow');
  assert.ok(engine.state.claims.some(c => c.files.includes('notes/todo.md')), 'unknown files still count');
}

checkText();
checkSameFileFlow();
checkCursorOnlyFlow();
console.log('engine smoke: ok');
