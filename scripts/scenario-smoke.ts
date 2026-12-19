import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { createScenario } from '../core/scenario';
import { createSeedState } from '../core/seed';
import type { Activity, ID, TowerEngineApi, WorkspaceState } from '../core/types';

type EngineModule = { TowerEngine: new (state: WorkspaceState, now?: () => number) => TowerEngineApi };

const SPEED = 40;
const DEADLINE_MS = 15_000;

const engineUrl = new URL('../core/engine.ts', import.meta.url);
if (!existsSync(engineUrl)) {
  console.log('core/engine.ts does not exist yet. Nothing to run.');
  process.exit(0);
}

const { TowerEngine }: EngineModule = await import(engineUrl.href);
const seed = createSeedState();
const engine = new TowerEngine(seed);
const scenario = createScenario(engine, { speed: SPEED });

const seenOpenCritical = new Set<ID>();
engine.subscribe(state => {
  for (const conflict of state.conflicts) {
    if (conflict.severity === 'critical' && conflict.status === 'open') seenOpenCritical.add(conflict.id);
  }
});

const startedAt = Date.now();
scenario.start();
while (scenario.running()) {
  if (Date.now() - startedAt > DEADLINE_MS) {
    scenario.stop();
    console.error(`Scenario still running after ${DEADLINE_MS} ms at speed ${SPEED}.`);
    process.exit(1);
  }
  await sleep(25);
}

const state = engine.state;
const seedMemoryIds = new Set(seed.memory.map(item => item.id));
const lukas = state.people.find(p => p.handle === 'lukas');
const mia = state.people.find(p => p.handle === 'mia');
const agentOf = (personId: ID | undefined, sessionId: string) => state.agents.find(a => a.personId === personId && a.sessionId === sessionId);
const miaAgent = state.agents.find(a => a.personId === mia?.id && a.client === 'cursor');
const jonasSecond = state.agents.find(a => a.sessionId === 'sim-jonas-cc-2');
const pair = (ids: [ID, ID], a?: ID, b?: ID) => a !== undefined && b !== undefined && ids.includes(a) && ids.includes(b);

const required: [string, boolean][] = [
  ['Alpenrose email exists', state.emails.some(e => e.from === 'clara.moser@alpenrose-hotels.example' && e.customerId === 'cust-alpenrose')],
  ['a critical conflict was opened and later resolved', state.conflicts.some(c => seenOpenCritical.has(c.id) && c.status === 'resolved')],
  ['at least two new memory items', state.memory.filter(item => !seedMemoryIds.has(item.id)).length >= 2],
  ['Lukas has an agent', state.agents.some(a => a.personId === lukas?.id)],
];

const advisory: [string, boolean][] = [
  ['Mia and Jonas conflict resolved as handoff', state.conflicts.some(c => pair(c.agentIds, miaAgent?.id, jonasSecond?.id) && c.resolution === 'handoff')],
  ['no open conflict left between Mia and Jonas', !state.conflicts.some(c => pair(c.agentIds, miaAgent?.id, jonasSecond?.id) && c.status === 'open')],
  ["Jonas's second agent holds src/export/queue.ts", state.claims.some(c => c.agentId === jonasSecond?.id && c.files.includes('src/export/queue.ts'))],
  ['no conflict involving Lukas', !state.conflicts.some(c => c.agentIds.includes(agentOf(lukas?.id, 'sim-lukas-cc-1')?.id ?? ''))],
  ['no simulated agent still working', !state.agents.some(a => a.simulated && a.status === 'working')],
  ['TWR-40 moved to review', state.tasks.some(t => t.key === 'TWR-40' && t.status === 'review')],
];

const line = (entry: Activity) => `${new Date(entry.at).toISOString().slice(11, 23)}  ${entry.type.padEnd(8)} ${entry.text}`;

console.log(`Last 20 activity lines (of ${state.activity.length}):`);
for (const entry of state.activity.slice(-20)) console.log(`  ${line(entry)}`);
console.log('');
console.log(`Conflicts: ${state.conflicts.map(c => `${c.kind}/${c.severity}/${c.status}${c.resolution ? `/${c.resolution}` : ''}`).join(', ') || 'none'}`);
console.log(`New memory: ${state.memory.filter(item => !seedMemoryIds.has(item.id)).length}, messages: ${state.messages.length}, agents: ${state.agents.length}`);
console.log('');
for (const [label, ok] of required) console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
for (const [label, ok] of advisory) console.log(`${ok ? 'ok  ' : 'WARN'}  ${label}`);

const failed = required.filter(([, ok]) => !ok).length;
console.log(failed === 0 ? '\nscenario smoke passed' : `\nscenario smoke failed: ${failed} of ${required.length} checks`);
process.exit(failed === 0 ? 0 : 1);
