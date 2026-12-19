import { useEffect, useState } from 'react';
import {
  Bookmark,
  CircleCheck,
  CircleStop,
  FilePen,
  Flag,
  ListChecks,
  ListTodo,
  LogIn,
  Mail,
  MessageCircle,
  MessageSquareText,
  Send,
  TriangleAlert,
  type LucideIcon,
} from 'lucide-react';
import type {
  Action,
  ActionResult,
  Activity,
  ActivityType,
  Agent,
  Area,
  Claim,
  Conflict,
  ID,
  Person,
  Resolution,
  Severity,
  Task,
  TaskStatus,
  WorkspaceState,
} from '../../../core/types';
import { areaForPath } from '../../../core/areas';
import { useTower } from '../client/tower';
import { Ago, Avatar, Badge, CLIENT_LABEL, ClientTag, Empty, Path, Section, SeverityBadge, actorName, agentById, areaLabel, personById } from '../ui/kit';
import './Radar.css';

const FEED_SIZE = 40;
const NO_ANSWER = 'Tower did not answer. Check that the server is running, then try again.';
const FAILED = 'That did not go through. Try again.';

const QUIET_TYPES = new Set<ActivityType>(['session', 'prompt', 'edit', 'stop']);

const FEED_ICON: Record<ActivityType, LucideIcon> = {
  session: LogIn,
  prompt: MessageSquareText,
  edit: FilePen,
  stop: CircleStop,
  claim: Flag,
  conflict: TriangleAlert,
  resolve: CircleCheck,
  email: Mail,
  triage: ListChecks,
  dispatch: Send,
  message: MessageCircle,
  memory: Bookmark,
  task: ListTodo,
};

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, warning: 1, advisory: 2 };
const STATUS_RANK: Record<TaskStatus, number> = { active: 0, queued: 1, review: 2, done: 3 };
const STATUSES: TaskStatus[] = ['queued', 'active', 'review', 'done'];
const IN_FLIGHT: TaskStatus[] = ['active', 'queued', 'review'];
const STATUS_LABEL: Record<TaskStatus, string> = { queued: 'Queued', active: 'Active', review: 'Review', done: 'Done' };
const PENDING_LABEL: Record<Resolution, string> = { handoff: 'Handing off', merge: 'Merging', hold: 'Holding', dismiss: 'Dismissing' };
const ORDINAL_SUFFIX: Record<number, string> = { 1: 'st', 2: 'nd', 3: 'rd' };

interface BoardRow {
  agent: Agent;
  person?: Person;
  claim: Claim;
  session: number;
  taskKey?: string;
  files: Map<ID, string[]>;
  areas: Set<ID>;
}

interface BoardColumn {
  area: Area;
  agents: number;
  tasks: number;
  conflict: boolean;
}

interface Board {
  rows: BoardRow[];
  columns: BoardColumn[];
  quiet: Area[];
  hot: Set<string>;
  working: number;
  workingAreas: number;
}

export function Radar() {
  const { state } = useTower();
  const conflicts = openConflicts(state);
  const board = buildBoard(state, conflicts);
  return (
    <div className="radar">
      <header className="radar-head">
        <h1>Radar</h1>
        <StatusLine working={board.working} areas={board.workingAreas} conflicts={conflicts.length} />
      </header>
      <div className="radar-body">
        <div className="radar-main">
          <SectorBoard board={board} />
          <TasksInFlight />
        </div>
        <div className="radar-side">
          <Conflicts conflicts={conflicts} />
          <LiveFeed />
        </div>
      </div>
    </div>
  );
}

function StatusLine({ working, areas, conflicts }: { working: number; areas: number; conflicts: number }) {
  const traffic = working === 0 ? 'No agents working.' : `${count(working, 'agent')} working${areas > 0 ? ` in ${count(areas, 'area')}` : ''}.`;
  return (
    <p className="radar-status">
      {traffic} {conflicts === 0 ? 'No conflicts open.' : <span className="radar-status-alert">{count(conflicts, 'conflict')} open.</span>}
    </p>
  );
}

function SectorBoard({ board }: { board: Board }) {
  const { state } = useTower();
  const fresh = useArrivals(board.columns.filter(column => column.conflict).map(column => column.area.id));
  if (board.rows.length === 0) {
    return (
      <Section title="Sector board" className="radar-sectors">
        <BoardEmpty hasAgents={state.agents.length > 0} />
      </Section>
    );
  }
  const span = `1 / span ${board.rows.length + 1}`;
  return (
    <Section title="Sector board" meta="Claims expire after 15 minutes without activity." className="radar-sectors">
      <div className="radar-board-scroll" role="region" aria-label="Sector board" tabIndex={0}>
        <div className="radar-board" role="table" aria-label="Agents by area" style={{ gridTemplateColumns: boardTemplate(board) }}>
          {board.columns.map((column, index) =>
            column.conflict ? (
              <div
                key={column.area.id}
                className="radar-band"
                data-fresh={fresh.has(column.area.id) || undefined}
                style={{ gridColumn: index + 2, gridRow: span }}
                aria-hidden="true"
              />
            ) : null,
          )}
          <div className="radar-row radar-row-head" role="row" style={{ gridRow: 1 }}>
            <div className="radar-corner" role="columnheader">
              <span className="radar-colhead-label">Agent</span>
              <span className="radar-colhead-meta">Current claim</span>
            </div>
            {board.columns.map(column => (
              <ColumnHead key={column.area.id} column={column} />
            ))}
            {board.quiet.length > 0 && <QuietHead areas={board.quiet} />}
          </div>
          {board.rows.map((row, index) => (
            <div key={row.agent.id} className="radar-row" role="row" style={{ gridRow: index + 2 }}>
              <AgentCell row={row} />
              {board.columns.map(column => (
                <BoardCell key={column.area.id} row={row} area={column.area} hot={board.hot.has(cellKey(row.agent.id, column.area.id))} />
              ))}
              {board.quiet.length > 0 && <div className="radar-cell-quiet" role="cell" />}
            </div>
          ))}
        </div>
      </div>
    </Section>
  );
}

function ColumnHead({ column }: { column: BoardColumn }) {
  const { area, agents, tasks, conflict } = column;
  const where = area.paths.length > 0 ? ` (${area.paths.join(', ')})` : '';
  return (
    <div
      className="radar-colhead"
      role="columnheader"
      data-conflict={conflict || undefined}
      title={`${area.label}${where}: ${count(agents, 'agent')}, ${count(tasks, 'open task')}`}
    >
      <span className="radar-colhead-label">{area.label}</span>
      <span className="radar-colhead-meta">
        {conflict ? (
          'Loss of separation'
        ) : (
          <>
            <span className="mono">{agents}</span> {agents === 1 ? 'agent' : 'agents'}
          </>
        )}
      </span>
    </div>
  );
}

function QuietHead({ areas }: { areas: Area[] }) {
  const labels = areas.map(area => area.label).join(', ');
  return (
    <div className="radar-colhead radar-colhead-quiet" role="columnheader" title={`No claims or open tasks in ${labels}`}>
      <span className="radar-colhead-label">{labels}</span>
      <span className="radar-colhead-meta">No claims or tasks</span>
    </div>
  );
}

function AgentCell({ row }: { row: BoardRow }) {
  const { agent, person, claim, session, taskKey } = row;
  return (
    <div className="radar-agent" role="rowheader">
      <Avatar person={person} />
      <div className="radar-agent-text">
        <div className="radar-agent-line radar-agent-who">
          <span className="radar-agent-id">
            <span className="radar-agent-name">{person?.name ?? 'Unknown person'}</span>
            <ClientTag client={agent.client} />
          </span>
          {session > 1 && <span className="radar-agent-session">{ordinal(session)} session</span>}
        </div>
        <div className="radar-agent-line radar-agent-intent" title={taskKey ? `${taskKey} ${claim.intent}` : claim.intent}>
          {taskKey && <span className="radar-agent-key mono">{taskKey}</span>}
          <span className="radar-agent-intent-text">{claim.intent || 'No intent reported yet'}</span>
        </div>
      </div>
    </div>
  );
}

function BoardCell({ row, area, hot }: { row: BoardRow; area: Area; hot: boolean }) {
  if (!hot && !row.areas.has(area.id)) return <div className="radar-cell" role="cell" />;
  const files = row.files.get(area.id) ?? [];
  const latest = files.at(-1);
  return (
    <div
      className="radar-cell"
      role="cell"
      data-state={hot ? 'conflict' : 'active'}
      data-planned={!latest || undefined}
      title={latest ? files.join('\n') : `Planned. No edits in ${area.label} yet.`}
    >
      {latest ? (
        <>
          <span>
            <span className="mono">{files.length}</span> {files.length === 1 ? 'file' : 'files'}
          </span>
          <Path path={latest} />
        </>
      ) : (
        <span>Planned</span>
      )}
      {hot && <span className="visually-hidden">Loss of separation</span>}
    </div>
  );
}

function BoardEmpty({ hasAgents }: { hasAgents: boolean }) {
  const { info } = useTower();
  const { sent, error, run } = useAction<'start'>();
  const playing = 'scenarioRunning' in info && info.scenarioRunning === true;
  return (
    <Empty title={hasAgents ? 'No active claims.' : 'No agents connected yet.'}>
      <p>
        {hasAgents
          ? 'A row appears here as soon as an agent sends a prompt or edits a file. Claims expire after 15 minutes without activity.'
          : 'Run the installer from Connect in a repo, and every Claude Code or Cursor session shows up here as a row with its files per area.'}
        {info.scenario && ' To see the board at work first, play demo traffic.'}
      </p>
      <div className="radar-empty-actions">
        <a className="btn btn-sm" href="#connect">
          Open Connect
        </a>
        {info.scenario && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={sent !== null || playing}
            aria-busy={(sent !== null && !playing) || undefined}
            onClick={() => run('start', { type: 'scenario', op: 'start' })}
          >
            {playing ? 'Demo traffic is playing' : sent ? 'Starting demo traffic' : 'Play demo traffic'}
          </button>
        )}
      </div>
      {(playing || sent) && <p className="meta">Agents show up here within a few seconds.</p>}
      {error && (
        <p className="radar-error" role="alert">
          Could not start demo traffic. {error}
        </p>
      )}
    </Empty>
  );
}

function Conflicts({ conflicts }: { conflicts: Conflict[] }) {
  return (
    <Section title="Conflicts" meta={conflicts.length > 0 ? <><span className="mono">{conflicts.length}</span> open</> : undefined} className="radar-conflicts">
      {conflicts.length === 0 ? (
        <Empty title="No conflicts. Agents are keeping separation.">
          Conflicts appear here when two agents edit the same file or work on the same task. Each one comes with actions to hand off, merge or hold.
        </Empty>
      ) : (
        <ul className="radar-conflict-list">
          {conflicts.map(conflict => (
            <ConflictRow key={conflict.id} conflict={conflict} />
          ))}
        </ul>
      )}
    </Section>
  );
}

function ConflictRow({ conflict }: { conflict: Conflict }) {
  const { state, me } = useTower();
  const { sent, error, run } = useAction<Resolution>();
  const first = personById(state, agentById(state, conflict.agentIds[0])?.personId);
  const name = first ? firstName(first) : undefined;
  const areas = areasOfConflict(state, conflict);
  const extra = conflict.files.slice(3);
  function action(resolution: Resolution, label: string, quiet = false) {
    return (
      <button
        type="button"
        className={quiet ? 'btn btn-quiet btn-sm' : 'btn btn-sm'}
        disabled={sent !== null}
        aria-busy={sent === resolution || undefined}
        onClick={() => run(resolution, { type: 'resolve', conflictId: conflict.id, resolution, byId: me })}
      >
        {sent === resolution ? PENDING_LABEL[resolution] : label}
      </button>
    );
  }
  return (
    <li className="radar-conflict">
      <div className="radar-conflict-head">
        <SeverityBadge severity={conflict.severity} />
        {areas.length > 0 && <span className="radar-conflict-area">{areas.map(id => areaLabel(state, id)).join(', ')}</span>}
        <Ago at={conflict.detectedAt} />
      </div>
      <div className="radar-conflict-pair">
        <AgentWho agentId={conflict.agentIds[0]} />
        <AgentWho agentId={conflict.agentIds[1]} />
      </div>
      {conflict.files.length > 0 && (
        <div className="radar-conflict-files">
          {conflict.files.slice(0, 3).map(file => (
            <Path key={file} path={file} />
          ))}
          {extra.length > 0 && (
            <span className="meta" title={extra.join('\n')}>
              and {extra.length} more
            </span>
          )}
        </div>
      )}
      <p className="radar-conflict-reason">{conflict.reason}</p>
      <div className="radar-conflict-actions">
        {action('handoff', name ? `Hand off to ${name}` : 'Hand off')}
        {action('merge', 'Merge into one task')}
        {action('hold', name ? `Hold ${name}` : 'Hold')}
        {action('dismiss', 'Dismiss', true)}
      </div>
      {error && (
        <p className="radar-error" role="alert">
          Could not resolve this conflict. {error}
        </p>
      )}
    </li>
  );
}

function AgentWho({ agentId }: { agentId: ID }) {
  const { state } = useTower();
  const agent = agentById(state, agentId);
  const person = personById(state, agent?.personId);
  return (
    <span className="radar-who">
      <Avatar person={person} size={20} />
      <span className="radar-who-name">{person?.name ?? 'Unknown agent'}</span>
      {agent && <ClientTag client={agent.client} />}
    </span>
  );
}

function LiveFeed() {
  const { state } = useTower();
  const entries = [...state.activity].sort((a, b) => b.at - a.at).slice(0, FEED_SIZE);
  return (
    <Section title="Live feed" meta="Newest first" className="radar-feed">
      {entries.length === 0 ? (
        <Empty title="No events yet.">Prompts, edits, conflicts and dispatches appear here the moment they happen.</Empty>
      ) : (
        <ol className="radar-feed-list">
          {entries.map(entry => (
            <FeedRow key={entry.id} entry={entry} />
          ))}
        </ol>
      )}
    </Section>
  );
}

function FeedRow({ entry }: { entry: Activity }) {
  const { state } = useTower();
  const Icon = FEED_ICON[entry.type];
  const line = feedLine(entry.text, actorLabels(state, entry.actorId));
  return (
    <li
      className="radar-feed-row"
      data-type={entry.type}
      data-quiet={QUIET_TYPES.has(entry.type) || undefined}
      title={`${line.before}${line.actor}${line.after}`}
    >
      <Icon size={16} className="radar-feed-icon" aria-hidden="true" />
      <Ago at={entry.at} />
      <span className="radar-feed-text">
        {line.before}
        <span className="radar-feed-actor">{line.actor}</span>
        {line.after}
      </span>
    </li>
  );
}

function feedLine(text: string, labels: string[]): { before: string; actor: string; after: string } {
  const mention = firstMention(text, labels);
  if (!mention) return { before: '', actor: labels[0], after: ` ${text}` };
  return { before: text.slice(0, mention.at), actor: mention.label, after: text.slice(mention.at + mention.label.length) };
}

function actorLabels(state: WorkspaceState, actorId: ID): string[] {
  const agent = agentById(state, actorId);
  const person = personById(state, agent ? agent.personId : actorId);
  const labels = [actorName(state, actorId)];
  if (agent && person) labels.push(`${firstName(person)}'s ${CLIENT_LABEL[agent.client]}`);
  return labels;
}

function firstMention(text: string, labels: string[]): { at: number; label: string } | undefined {
  return labels
    .map(label => ({ at: text.indexOf(label), label }))
    .filter(mention => mention.at >= 0)
    .sort((a, b) => a.at - b.at || b.label.length - a.label.length)[0];
}

function TasksInFlight() {
  const { state } = useTower();
  const tasks = state.tasks
    .filter(task => task.status !== 'done')
    .sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || b.updatedAt - a.updatedAt);
  return (
    <Section title="Tasks in flight" meta={taskSummary(tasks)} className="radar-tasks">
      {tasks.length === 0 ? (
        <Empty title="No tasks in flight.">
          Dispatch a triage plan from the <a href="#inbox">Inbox</a> and its tasks show up here with their owners. Agents pick them up at their next prompt.
        </Empty>
      ) : (
        <ul className="radar-task-list">
          {tasks.map(task => (
            <TaskRow key={task.id} task={task} />
          ))}
        </ul>
      )}
    </Section>
  );
}

function TaskRow({ task }: { task: Task }) {
  const { state, act } = useTower();
  const [want, setWant] = useState<TaskStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const assignee = personById(state, task.assigneeId);
  const customer = state.customers.find(c => c.id === task.customerId);
  const shown = want ?? task.status;

  useEffect(() => setWant(null), [task.status]);

  async function change(value: string) {
    const status = STATUSES.find(s => s === value);
    if (!status) return;
    setWant(status);
    setError(null);
    const result = await send(act, { type: 'task', taskId: task.id, status });
    if (result.ok) return;
    setWant(null);
    setError(result.error ?? FAILED);
  }

  return (
    <li className="radar-task">
      <span className="radar-task-key mono">{task.key}</span>
      <div className="radar-task-main">
        <span className="radar-task-title" title={task.title}>
          {task.title}
        </span>
        <div className="radar-task-meta">
          {assignee ? (
            <span className="radar-task-person">
              <Avatar person={assignee} size={18} />
              {assignee.name}
            </span>
          ) : (
            <span className="radar-task-person dim">Unassigned</span>
          )}
          {task.areas.map(id => (
            <Badge key={id}>{areaLabel(state, id)}</Badge>
          ))}
          {customer && <span className="radar-customer">{customer.name}</span>}
        </div>
        {error && (
          <p className="radar-error" role="alert">
            Could not change the status of {task.key}. {error}
          </p>
        )}
      </div>
      <select className="radar-task-status" aria-label={`Status of ${task.key}`} value={shown} data-status={shown} onChange={event => change(event.target.value)}>
        {STATUSES.map(status => (
          <option key={status} value={status}>
            {STATUS_LABEL[status]}
          </option>
        ))}
      </select>
      <Ago at={task.updatedAt} />
    </li>
  );
}

function useAction<K extends string>() {
  const { act } = useTower();
  const [sent, setSent] = useState<K | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run(key: K, action: Action) {
    setSent(key);
    setError(null);
    const result = await send(act, action);
    if (result.ok) return;
    setSent(null);
    setError(result.error ?? FAILED);
  }
  return { sent, error, run };
}

function send(act: (action: Action) => Promise<ActionResult>, action: Action): Promise<ActionResult> {
  return act(action).catch((): ActionResult => ({ ok: false, error: NO_ANSWER }));
}

function useArrivals(keys: string[]): Set<string> {
  const signature = keys.join('|');
  const [seen, setSeen] = useState(() => ({ signature, keys: new Set(keys), fresh: new Set<string>() }));
  if (seen.signature === signature) return seen.fresh;
  const fresh = new Set(keys.filter(key => !seen.keys.has(key)));
  setSeen({ signature, keys: new Set(keys), fresh });
  return fresh;
}

function buildBoard(state: WorkspaceState, conflicts: Conflict[]): Board {
  const active = state.claims.filter(claim => claim.status === 'active');
  const rows = numberSessions(
    state.agents.flatMap(agent => buildRow(state, agent, active.filter(claim => claim.agentId === agent.id)) ?? []).sort(compareRows),
  );
  const hot = new Set<string>();
  const conflictAreas = new Set<ID>();
  for (const conflict of conflicts) {
    for (const areaId of areasOfConflict(state, conflict)) {
      conflictAreas.add(areaId);
      for (const agentId of conflict.agentIds) hot.add(cellKey(agentId, areaId));
    }
  }
  const openTasks = state.tasks.filter(task => task.status !== 'done');
  const columns: BoardColumn[] = [];
  const quiet: Area[] = [];
  for (const area of state.areas) {
    const column = {
      area,
      agents: rows.filter(row => row.areas.has(area.id)).length,
      tasks: openTasks.filter(task => task.areas.includes(area.id)).length,
      conflict: conflictAreas.has(area.id),
    };
    if (column.agents > 0 || column.tasks > 0 || column.conflict) columns.push(column);
    else quiet.push(area);
  }
  return {
    rows,
    columns,
    quiet,
    hot,
    working: rows.length,
    workingAreas: columns.filter(column => column.agents > 0).length,
  };
}

function buildRow(state: WorkspaceState, agent: Agent, claims: Claim[]): BoardRow | undefined {
  const ordered = [...claims].sort((a, b) => a.lastActivity - b.lastActivity);
  const claim = ordered.at(-1);
  if (!claim) return undefined;
  const files = filesByArea(state.areas, ordered);
  const taskId = ordered.findLast(c => c.taskId)?.taskId;
  return {
    agent,
    person: personById(state, agent.personId),
    claim,
    session: 1,
    taskKey: taskId ? state.tasks.find(task => task.id === taskId)?.key : undefined,
    files,
    areas: new Set([...ordered.flatMap(c => c.areas), ...files.keys()]),
  };
}

function numberSessions(rows: BoardRow[]): BoardRow[] {
  const seen = new Map<ID, number>();
  return rows.map(row => {
    const session = (seen.get(row.agent.personId) ?? 0) + 1;
    seen.set(row.agent.personId, session);
    return { ...row, session };
  });
}

function filesByArea(areas: Area[], claims: Claim[]): Map<ID, string[]> {
  const byArea = new Map<ID, string[]>();
  for (const file of claims.flatMap(claim => claim.files)) {
    const areaId = areaForPath(areas, file);
    if (!areaId) continue;
    const others = (byArea.get(areaId) ?? []).filter(f => f !== file);
    byArea.set(areaId, [...others, file]);
  }
  return byArea;
}

function compareRows(a: BoardRow, b: BoardRow): number {
  return a.agent.firstSeen - b.agent.firstSeen || a.agent.id.localeCompare(b.agent.id);
}

function openConflicts(state: WorkspaceState): Conflict[] {
  return state.conflicts
    .filter(conflict => conflict.status === 'open')
    .sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.detectedAt - a.detectedAt);
}

function areasOfConflict(state: WorkspaceState, conflict: Conflict): ID[] {
  if (conflict.areaId) return [conflict.areaId];
  const fromFiles = [...new Set(conflict.files.map(file => areaForPath(state.areas, file)).filter((id): id is ID => id !== undefined))];
  if (fromFiles.length > 0) return fromFiles;
  const [a, b] = conflict.claimIds.map(id => state.claims.find(claim => claim.id === id));
  if (!a || !b) return [];
  return a.areas.filter(id => b.areas.includes(id));
}

function boardTemplate(board: Board): string {
  const tracks = ['minmax(196px, 236px)'];
  if (board.columns.length > 0) tracks.push(`repeat(${board.columns.length}, minmax(136px, 1fr))`);
  if (board.quiet.length > 0) tracks.push('minmax(120px, 172px)');
  return tracks.join(' ');
}

function taskSummary(tasks: Task[]): string {
  return IN_FLIGHT.map(status => ({ status, n: tasks.filter(task => task.status === status).length }))
    .filter(entry => entry.n > 0)
    .map(({ status, n }) => (status === 'review' ? `${n} in review` : `${n} ${status}`))
    .join(', ');
}

function cellKey(agentId: ID, areaId: ID): string {
  return `${agentId}:${areaId}`;
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function ordinal(n: number): string {
  const teen = Math.floor(n / 10) % 10 === 1;
  return `${n}${teen ? 'th' : (ORDINAL_SUFFIX[n % 10] ?? 'th')}`;
}

function firstName(person: Person): string {
  return person.name.split(' ')[0] || person.name;
}
