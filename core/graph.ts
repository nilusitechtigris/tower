import type { AgentClient, Graph, GraphEdge, GraphNode, ID, Millis, WorkspaceState } from './types';
import { areaForPath } from './areas';
import { truncate } from './text';

const DAY = 24 * 60 * 60_000;
const MAX_FILES = 40;

const CLIENT_LABEL: Record<AgentClient, string> = {
  'claude-code': 'Claude Code',
  cursor: 'Cursor',
  codex: 'Codex',
  other: 'Agent',
};

export function fileNodeId(path: string): ID {
  return `file:${path}`;
}

export function buildGraph(state: WorkspaceState, now: Millis = Date.now()): Graph {
  const nodes = new Map<ID, GraphNode>();
  const addNode = (id: ID, type: GraphNode['type'], label: string) => nodes.set(id, { id, type, label, weight: 1 });
  const firstName = (personId: ID) => state.people.find(p => p.id === personId)?.name.split(' ')[0] ?? 'Unknown';

  for (const person of state.people) addNode(person.id, 'person', person.name);
  for (const agent of state.agents) {
    if (now - agent.lastSeen <= DAY) addNode(agent.id, 'agent', `${CLIENT_LABEL[agent.client]} (${firstName(agent.personId)})`);
  }
  for (const customer of state.customers) addNode(customer.id, 'customer', customer.name);
  const tasks = state.tasks.filter(task => task.status !== 'done' || now - task.updatedAt <= 7 * DAY);
  for (const task of tasks) addNode(task.id, 'task', `${task.key} ${truncate(task.title, 48)}`);
  for (const area of state.areas) addNode(area.id, 'area', area.label);
  const activeClaims = state.claims.filter(claim => claim.status === 'active');
  const files = [...new Set(activeClaims.flatMap(claim => claim.files))].slice(0, MAX_FILES);
  for (const file of files) addNode(fileNodeId(file), 'file', file);
  for (const email of state.emails) {
    if (email.status === 'triaged' || email.status === 'dispatched') addNode(email.id, 'email', email.subject);
  }
  for (const item of state.memory) addNode(item.id, 'memory', truncate(item.text, 60));

  const edges = new Map<string, GraphEdge>();
  const link = (source: ID | undefined, target: ID | undefined, type: string) => {
    if (!source || !target || source === target) return;
    const key = `${source}|${target}|${type}`;
    const existing = edges.get(key);
    edges.set(key, { source, target, type, weight: (existing?.weight ?? 0) + 1 });
  };

  for (const agent of state.agents) link(agent.id, agent.personId, 'runs');
  for (const task of state.tasks) {
    link(task.id, task.assigneeId, 'owns');
    for (const area of task.areas) link(task.id, area, 'in');
    link(task.id, task.customerId, 'for');
    link(task.emailId, task.id, 'became');
  }
  for (const email of state.emails) link(email.id, email.customerId, 'from');
  for (const claim of activeClaims) {
    for (const file of claim.files) link(claim.agentId, fileNodeId(file), 'editing');
  }
  for (const file of files) link(fileNodeId(file), areaForPath(state.areas, file), 'in');
  for (const item of state.memory) {
    for (const area of item.areas) link(item.id, area, 'about');
    link(item.id, item.authorId, 'by');
    for (const entity of item.entities) link(item.id, entity, 'mentions');
  }

  const kept = [...edges.values()].filter(edge => nodes.has(edge.source) && nodes.has(edge.target));
  for (const edge of kept) {
    nodes.get(edge.source)!.weight += 1;
    nodes.get(edge.target)!.weight += 1;
  }
  return { nodes: [...nodes.values()], edges: kept };
}
