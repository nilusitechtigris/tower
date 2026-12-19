import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { Check, Search, X } from 'lucide-react';
import type { Agent, Graph, GraphNode, ID, MemoryItem, MemoryKind, Person, TaskStatus, WorkspaceState } from '../../../core/types';
import { searchMemory } from '../../../core/memory';
import { buildGraph } from '../../../core/graph';
import { useTower } from '../client/tower';
import { Ago, Avatar, Badge, Empty, Path, Section, actorName, agentById, areaLabel, personById } from '../ui/kit';
import { ForceGraph } from './memory/ForceGraph';
import './Memory.css';

type NodeType = GraphNode['type'];
type Tone = 'critical' | 'warning' | 'clear' | 'info';
type Noun = readonly [string, string];

const NEWEST = 8;
const RESULTS = 20;
const KINDS: MemoryKind[] = ['decision', 'fact', 'convention', 'incident', 'summary'];
const KIND_LABEL: Record<MemoryKind, string> = {
  decision: 'Decision',
  fact: 'Fact',
  convention: 'Convention',
  incident: 'Incident',
  summary: 'Summary',
};
const KIND_TONE: Record<MemoryKind, Tone | undefined> = {
  decision: 'info',
  fact: undefined,
  convention: 'clear',
  incident: 'warning',
  summary: undefined,
};
const TYPE_ORDER: NodeType[] = ['person', 'agent', 'area', 'task', 'customer', 'email', 'file', 'memory'];
const TYPE_LABEL: Record<NodeType, string> = {
  person: 'Person',
  agent: 'Agent',
  area: 'Area',
  task: 'Task',
  customer: 'Customer',
  email: 'Email',
  file: 'File',
  memory: 'Memory',
};
const TYPE_GROUP: Record<NodeType, string> = {
  person: 'People',
  agent: 'Agents',
  area: 'Areas',
  task: 'Tasks',
  customer: 'Customers',
  email: 'Emails',
  file: 'Files',
  memory: 'Memory',
};
const TYPE_NOUN: Record<NodeType, Noun> = {
  person: ['person', 'people'],
  agent: ['agent', 'agents'],
  area: ['area', 'areas'],
  task: ['task', 'tasks'],
  customer: ['customer', 'customers'],
  email: ['email', 'emails'],
  file: ['file', 'files'],
  memory: ['memory', 'memories'],
};
const RELATION: Record<string, Partial<Record<NodeType, string>>> = {
  runs: { person: 'Run by', agent: 'Agents' },
  owns: { person: 'Owner', task: 'Tasks' },
  in: { area: 'Areas', task: 'Tasks', file: 'Files' },
  for: { customer: 'Customer', task: 'Tasks' },
  from: { customer: 'Customer', email: 'Emails' },
  became: { task: 'Became task', email: 'Came from email' },
  editing: { file: 'Editing', agent: 'Edited by' },
  about: { area: 'About' },
  by: { person: 'Written by' },
};

function count(n: number, [one, many]: Noun): string {
  return `${n} ${n === 1 ? one : many}`;
}

function firstName(name: string): string {
  return name.split(/\s+/)[0] ?? name;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return settled;
}

function statusLine(state: WorkspaceState): string {
  const total = state.memory.length;
  if (!total) return 'No memories yet. Add the first one with the form below.';
  const people = new Set<ID>();
  const agents = new Set<ID>();
  for (const item of state.memory) {
    if (item.source.type === 'agent') agents.add(item.source.id);
    else if (agentById(state, item.authorId)) agents.add(item.authorId);
    else if (personById(state, item.authorId)) people.add(item.authorId);
  }
  const from = [people.size ? count(people.size, TYPE_NOUN.person) : '', agents.size ? count(agents.size, TYPE_NOUN.agent) : ''].filter(Boolean);
  const head = count(total, TYPE_NOUN.memory);
  return from.length ? `${head} from ${from.join(' and ')}.` : `${head}.`;
}

function hueMap(people: Person[], agents: Agent[]): Map<ID, number> {
  const hues = new Map<ID, number>(people.map(p => [p.id, p.hue]));
  for (const agent of agents) {
    const hue = hues.get(agent.personId);
    if (hue !== undefined) hues.set(agent.id, hue);
  }
  return hues;
}

function authorPerson(state: WorkspaceState, id: ID): Person | undefined {
  return personById(state, id) ?? personById(state, agentById(state, id)?.personId);
}

function agentName(state: WorkspaceState, id: ID): string {
  const owner = personById(state, agentById(state, id)?.personId);
  return owner ? `${firstName(owner.name)}'s agent` : actorName(state, id);
}

function sourceOf(state: WorkspaceState, item: MemoryItem): { text: string; title?: string } {
  const { type, id } = item.source;
  if (type === 'email') {
    const email = state.emails.find(e => e.id === id);
    return { text: 'from email', title: email ? `${email.fromName}: ${email.subject}` : undefined };
  }
  if (type === 'task') {
    const task = state.tasks.find(t => t.id === id);
    return { text: task ? `from ${task.key}` : 'from a task', title: task?.title };
  }
  if (type === 'agent') return { text: id === item.authorId ? 'through MCP' : `from ${agentName(state, id)}` };
  return { text: id === item.authorId ? 'added by hand' : `from ${actorName(state, id)}` };
}

function mentionsNode(state: WorkspaceState, item: MemoryItem, id: ID): boolean {
  if (item.entities.includes(id) || item.areas.includes(id) || item.authorId === id || item.source.id === id) return true;
  if (agentById(state, item.authorId)?.personId === id) return true;
  return item.source.type === 'agent' && agentById(state, item.source.id)?.personId === id;
}

function stem(term: string): string {
  const cut = term.replace(/(ing|ed|es|s)$/u, '');
  return cut.length >= 3 ? cut : term;
}

function searchTerms(query: string): string[] {
  const words = query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(word => word.length > 1)
    .map(stem);
  return [...new Set(words)].sort((a, b) => b.length - a.length);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function Highlight({ text, terms }: { text: string; terms: string[] }) {
  if (!terms.length) return <>{text}</>;
  const parts = text.split(new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'giu'));
  return <>{parts.map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))}</>;
}

function MemoryRow({ item, terms }: { item: MemoryItem; terms: string[] }) {
  const { state } = useTower();
  const source = sourceOf(state, item);
  return (
    <li className="memory-row">
      <Badge tone={KIND_TONE[item.kind]}>{KIND_LABEL[item.kind]}</Badge>
      <p className="memory-row-text">
        <Highlight text={item.text} terms={terms} />
      </p>
      <div className="memory-row-meta">
        <span className="memory-row-author">
          <Avatar person={authorPerson(state, item.authorId)} size={18} />
          {actorName(state, item.authorId)}
        </span>
        <span className="memory-row-source" title={source.title}>
          {source.text}
        </span>
        {item.areas.length > 0 && (
          <span className="memory-row-areas">
            {item.areas.map(id => (
              <Badge key={id}>{areaLabel(state, id)}</Badge>
            ))}
          </span>
        )}
        <Ago at={item.createdAt} />
      </div>
    </li>
  );
}

function SearchBox({ query, onChange }: { query: string; onChange: (query: string) => void }) {
  return (
    <div className="memory-search" role="search">
      <Search size={16} aria-hidden="true" />
      <input
        type="search"
        value={query}
        autoFocus
        aria-label="Search memory"
        placeholder="Search decisions, facts, conventions and incidents"
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => {
          if (e.key !== 'Escape' || !query) return;
          e.preventDefault();
          onChange('');
        }}
      />
    </div>
  );
}

function Results({ query, onClear }: { query: string; onClear: () => void }) {
  const { state } = useTower();
  const [showAll, setShowAll] = useState(false);
  const total = state.memory.length;
  const newest = useMemo(() => [...state.memory].sort((a, b) => b.createdAt - a.createdAt), [state.memory]);
  const items = useMemo(
    () => (query ? searchMemory(state, query, RESULTS).map(hit => hit.item) : newest.slice(0, showAll ? newest.length : NEWEST)),
    [state, query, newest, showAll],
  );
  const terms = useMemo(() => searchTerms(query), [query]);

  if (!total) {
    return (
      <Section title="Newest">
        <Empty title="No memory yet">
          Add a decision, fact or convention with the form below. Agents add memory through the MCP tool <code>tower_remember</code>.
        </Empty>
      </Section>
    );
  }

  const meta = <span aria-live="polite">{query ? `${items.length} for “${query}”` : `${items.length} of ${total}`}</span>;
  const toggle =
    !query && total > NEWEST ? (
      <button type="button" className="btn btn-quiet btn-sm" onClick={() => setShowAll(v => !v)}>
        {showAll ? `Show newest ${NEWEST}` : `Show all ${total}`}
      </button>
    ) : undefined;

  return (
    <Section title={query ? 'Matches' : 'Newest'} meta={meta} actions={toggle}>
      {items.length ? (
        <ul className="memory-list">
          {items.map(item => (
            <MemoryRow key={item.id} item={item} terms={terms} />
          ))}
        </ul>
      ) : (
        <Empty title={`Nothing matches “${query}”`}>
          <p>{noMatchHint(state)}</p>
          <button type="button" className="btn btn-sm memory-clear" onClick={onClear}>
            Clear search
          </button>
        </Empty>
      )}
    </Section>
  );
}

function noMatchHint(state: WorkspaceState): string {
  const area = state.areas[0];
  const task = state.tasks[state.tasks.length - 1];
  const examples = [area ? `an area name such as ${area.label}` : '', task ? `a task key such as ${task.key}` : ''].filter(Boolean);
  return examples.length ? `Try a single word, ${examples.join(' or ')}.` : 'Try a single word.';
}

function RememberForm() {
  const { state, act, me } = useTower();
  const [text, setText] = useState('');
  const [kind, setKind] = useState<MemoryKind>('fact');
  const [areas, setAreas] = useState<ID[]>([]);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<{ tone: 'ok' | 'error'; text: string }>();

  function toggleArea(id: ID) {
    setAreas(current => (current.includes(id) ? current.filter(a => a !== id) : [...current, id]));
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const clean = text.trim();
    if (!clean || pending) return;
    setPending(true);
    setStatus(undefined);
    const result = await act({ type: 'remember', text: clean, kind, authorId: me, areas }).catch((error: unknown) => ({
      ok: false,
      error: error instanceof Error ? error.message : 'Tower did not answer',
    }));
    setPending(false);
    if (!result.ok) {
      const reason = (result.error ?? 'Tower did not answer').replace(/\.?$/, '.');
      setStatus({ tone: 'error', text: `Could not save this memory. ${reason} Try again.` });
      return;
    }
    setText('');
    setAreas([]);
    setStatus({ tone: 'ok', text: `Added to memory as a ${KIND_LABEL[kind].toLowerCase()}.` });
  }

  return (
    <Section title="Remember something">
      <form className="memory-form" onSubmit={submit}>
        <label className="memory-field">
          <span className="memory-label">What the team should remember</span>
          <textarea
            value={text}
            rows={3}
            required
            placeholder="One decision, fact or convention in a sentence or two"
            onChange={e => {
              setText(e.target.value);
              setStatus(undefined);
            }}
          />
        </label>
        <div className="memory-form-row">
          <label className="memory-field">
            <span className="memory-label">Kind</span>
            <select
              value={kind}
              onChange={e => {
                const next = KINDS.find(k => k === e.target.value);
                if (next) setKind(next);
              }}
            >
              {KINDS.map(k => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="memory-field memory-areas">
            <legend className="memory-label">Areas</legend>
            {state.areas.length ? (
              <div className="memory-chips">
                {state.areas.map(area => {
                  const on = areas.includes(area.id);
                  return (
                    <button key={area.id} type="button" className="memory-chip" aria-pressed={on} onClick={() => toggleArea(area.id)}>
                      {on && <Check size={16} aria-hidden="true" />}
                      {area.label}
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="meta">No areas yet. They appear once agents report files.</p>
            )}
          </fieldset>
        </div>
        <div className="memory-form-foot">
          <p className="meta">
            Agents add memory through the MCP tool <code>tower_remember</code>.
          </p>
          <button type="submit" className="btn btn-primary" disabled={!text.trim() || pending}>
            {pending ? 'Adding to memory' : 'Add to memory'}
          </button>
        </div>
        <p className="memory-form-status" data-tone={status?.tone} role="status">
          {status?.text}
        </p>
      </form>
    </Section>
  );
}

function Swatch({ type }: { type: NodeType }) {
  const shapes: Record<NodeType, ReactNode> = {
    person: <circle cx="8" cy="8" r="6" />,
    agent: <circle cx="8" cy="8" r="4.5" />,
    area: <circle cx="8" cy="8" r="6.5" />,
    task: <rect x="1.5" y="4.5" width="13" height="7" rx="2" />,
    customer: <rect x="3" y="3" width="10" height="10" />,
    email: <rect x="2" y="5" width="12" height="7" />,
    file: <circle cx="8" cy="8" r="2.5" />,
    memory: <path d="M8 3 L13 8 L8 13 L3 8 Z" />,
  };
  return (
    <svg className="memory-swatch" data-type={type} width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      {shapes[type]}
    </svg>
  );
}

function countTypes(graph: Graph): Map<NodeType, number> {
  const counts = new Map<NodeType, number>();
  for (const node of graph.nodes) counts.set(node.type, (counts.get(node.type) ?? 0) + 1);
  return counts;
}

function graphLabel(graph: Graph, counts: Map<NodeType, number>): string {
  const parts = TYPE_ORDER.filter(type => counts.get(type)).map(type => count(counts.get(type) ?? 0, TYPE_NOUN[type]));
  return `Knowledge graph with ${parts.join(', ')}, joined by ${count(graph.edges.length, ['link', 'links'])}. Use the node list above it to explore with a keyboard.`;
}

function relationLabel(edgeType: string, other: NodeType): string {
  const known = RELATION[edgeType]?.[other];
  if (known) return known;
  if (edgeType === 'mentions') return 'Mentions';
  const words = edgeType.replace(/[-_]+/g, ' ');
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

const TASK_STATUS: Record<TaskStatus, string> = { queued: 'Queued', active: 'Active', review: 'In review', done: 'Done' };

function nodeDetail(state: WorkspaceState, node: GraphNode): string | undefined {
  if (node.type === 'task') {
    const task = state.tasks.find(t => t.id === node.id);
    if (!task) return undefined;
    const owner = personById(state, task.assigneeId);
    return owner ? `${TASK_STATUS[task.status]}, ${owner.name}` : `${TASK_STATUS[task.status]}, no owner`;
  }
  if (node.type === 'email') {
    const email = state.emails.find(e => e.id === node.id);
    return email ? `from ${email.fromName}` : undefined;
  }
  return undefined;
}

function NodeName({ node, max }: { node: GraphNode; max: number }) {
  if (node.type === 'file') return <Path path={node.label} />;
  if (node.type !== 'task') return <>{clip(node.label, max)}</>;
  const cut = node.label.indexOf(' ');
  if (cut < 0) return <span className="mono">{node.label}</span>;
  return (
    <>
      <span className="mono">{node.label.slice(0, cut)}</span> {clip(node.label.slice(cut + 1), max)}
    </>
  );
}

function NodePicker({ graph, selectedId, onSelect }: { graph: Graph; selectedId?: ID; onSelect: (id: ID | undefined) => void }) {
  const groups = TYPE_ORDER.map(type => ({
    type,
    nodes: graph.nodes.filter(n => n.type === type).sort((a, b) => a.label.localeCompare(b.label)),
  })).filter(group => group.nodes.length);
  return (
    <select
      className="memory-picker"
      aria-label="Select a node in the graph"
      value={selectedId ?? ''}
      disabled={!graph.nodes.length}
      onChange={e => onSelect(e.target.value || undefined)}
    >
      <option value="">Select a node</option>
      {groups.map(group => (
        <optgroup key={group.type} label={TYPE_GROUP[group.type]}>
          {group.nodes.map(node => (
            <option key={node.id} value={node.id}>
              {clip(node.label, 60)}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

function NodePanel({ node, graph, onSelect }: { node: GraphNode; graph: Graph; onSelect: (id: ID | undefined) => void }) {
  const { state } = useTower();
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const groups = new Map<string, GraphNode[]>();
  for (const edge of graph.edges) {
    const otherId = edge.source === node.id ? edge.target : edge.target === node.id ? edge.source : undefined;
    const other = otherId ? byId.get(otherId) : undefined;
    if (!other || other.type === 'memory') continue;
    const label = relationLabel(edge.type, other.type);
    const list = groups.get(label) ?? [];
    if (!list.some(n => n.id === other.id)) list.push(other);
    groups.set(label, list);
  }
  const own = node.type === 'memory' ? state.memory.find(m => m.id === node.id) : undefined;
  const mentions = state.memory.filter(m => m.id !== node.id && mentionsNode(state, m, node.id)).sort((a, b) => b.createdAt - a.createdAt);
  const name = node.type === 'file' ? node.label.slice(node.label.lastIndexOf('/') + 1) : node.type === 'task' ? (node.label.split(' ')[0] ?? node.label) : clip(node.label, 40);
  const detail = nodeDetail(state, node);

  return (
    <div className="memory-node">
      <div className="memory-node-head">
        <Badge>{TYPE_LABEL[node.type]}</Badge>
        <h3>
          <NodeName node={node} max={80} />
        </h3>
        <button type="button" className="btn btn-quiet btn-sm" aria-label="Clear selection" onClick={() => onSelect(undefined)}>
          <X size={16} aria-hidden="true" />
        </button>
      </div>
      {detail && <p className="dim">{detail}</p>}
      {own && (
        <ul className="memory-list">
          <MemoryRow item={own} terms={[]} />
        </ul>
      )}
      {groups.size > 0 ? (
        <div className="memory-node-groups">
          {[...groups].map(([label, nodes]) => (
            <div key={label} className="memory-node-group">
              <h4>
                {label} <span className="mono">{nodes.length}</span>
              </h4>
              <ul className="memory-node-links">
                {nodes.map(other => (
                  <li key={other.id}>
                    <button type="button" className="memory-node-link" onClick={() => onSelect(other.id)}>
                      <span>
                        <NodeName node={other} max={48} />
                      </span>
                      {nodeDetail(state, other) && <span className="meta">{nodeDetail(state, other)}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <p className="meta">No links to people, agents, areas or tasks yet.</p>
      )}
      {node.type !== 'memory' && (
        <div className="memory-node-memory">
          <h4>
            Memory that mentions {name} <span className="mono">{mentions.length}</span>
          </h4>
          {mentions.length ? (
            <ul className="memory-list">
              {mentions.map(item => (
                <MemoryRow key={item.id} item={item} terms={[]} />
              ))}
            </ul>
          ) : (
            <p className="meta">Nothing in memory mentions {name} yet. Add a memory with its area, or let an agent call tower_remember.</p>
          )}
        </div>
      )}
    </div>
  );
}

function GraphSection({ graph, hues, selected, onSelect }: { graph: Graph; hues: ReadonlyMap<ID, number>; selected?: GraphNode; onSelect: (id: ID | undefined) => void }) {
  const counts = useMemo(() => countTypes(graph), [graph]);
  const meta = `${count(graph.nodes.length, ['node', 'nodes'])}, ${count(graph.edges.length, ['link', 'links'])}`;
  return (
    <Section
      title="Knowledge graph"
      meta={meta}
      actions={<NodePicker graph={graph} selectedId={selected?.id} onSelect={onSelect} />}
      className="memory-graph"
    >
      {graph.nodes.length ? (
        <>
          <ForceGraph graph={graph} hues={hues} selectedId={selected?.id} onSelect={onSelect} label={graphLabel(graph, counts)} />
          <ul className="memory-legend">
            {TYPE_ORDER.filter(type => counts.get(type)).map(type => (
              <li key={type}>
                <Swatch type={type} />
                {TYPE_GROUP[type]}
                <span className="mono">{counts.get(type)}</span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <Empty title="The graph is empty">It fills in as agents connect, customer emails arrive and the team adds memory.</Empty>
      )}
      {selected ? (
        <NodePanel node={selected} graph={graph} onSelect={onSelect} />
      ) : (
        graph.nodes.length > 0 && (
          <p className="meta memory-graph-hint">Click a node or pick one from the list to see its links and the memory that mentions it. Drag nodes to untangle them.</p>
        )
      )}
    </Section>
  );
}

export function Memory() {
  const { state } = useTower();
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<ID>();
  const settled = useDebounced(query.trim(), 150);
  const graph = useMemo(() => buildGraph(state), [state]);
  const hues = useMemo(() => hueMap(state.people, state.agents), [state.people, state.agents]);
  const selected = selectedId ? graph.nodes.find(n => n.id === selectedId) : undefined;

  return (
    <div className="memory">
      <header className="memory-head">
        <h1>Memory</h1>
        <p className="dim">{statusLine(state)}</p>
      </header>
      <div className="memory-layout">
        <div className="memory-column">
          <SearchBox query={query} onChange={setQuery} />
          <Results query={settled} onClear={() => setQuery('')} />
          <RememberForm />
        </div>
        <div className="memory-column">
          <GraphSection graph={graph} hues={hues} selected={selected} onSelect={setSelectedId} />
        </div>
      </div>
    </div>
  );
}
