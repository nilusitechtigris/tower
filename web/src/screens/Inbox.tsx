import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type RefObject } from 'react';
import { Import, Plus } from 'lucide-react';
import type {
  Action,
  ActionResult,
  DispatchPick,
  Email,
  ID,
  MemoryItem,
  MemorySource,
  Overlap,
  Task,
  TaskStatus,
  TriageAsk,
  TriagePlan,
  WorkspaceState,
} from '../../../core/types';
import { useTower, type ClientInfo } from '../client/tower';
import { Ago, Avatar, Badge, Empty, Section, SeverityBadge, actorName, areaLabel, personById } from '../ui/kit';
import './Inbox.css';

type Act = (action: Action) => Promise<ActionResult>;
type Tone = 'info' | 'clear' | 'warning' | undefined;
type RowStatus = 'new' | 'planning' | 'planned' | 'dispatched';

interface AskPick {
  assigneeId: ID;
  skip: boolean;
  merge: boolean;
}

interface DispatchOutcome {
  tasks: Task[];
  mergedIds: ID[];
}

interface Sender {
  from: string;
  fromName?: string;
}

const ROW_STATUS: Record<RowStatus, { label: string; tone: Tone }> = {
  new: { label: 'New', tone: 'info' },
  planning: { label: 'Planning', tone: undefined },
  planned: { label: 'Planned', tone: undefined },
  dispatched: { label: 'Dispatched', tone: 'clear' },
};

const TASK_STATUS: Record<TaskStatus, { label: string; tone: Tone }> = {
  queued: { label: 'Queued', tone: undefined },
  active: { label: 'Active', tone: 'info' },
  review: { label: 'In review', tone: 'warning' },
  done: { label: 'Done', tone: 'clear' },
};

const INTENT_LABEL: Record<TriagePlan['intent'], string> = {
  bug: 'Bug',
  feature: 'Feature request',
  question: 'Question',
  billing: 'Billing',
  other: 'Other',
};

const URGENCY_LABEL: Record<TriagePlan['urgency'], string> = {
  low: 'Low urgency',
  normal: 'Normal urgency',
  high: 'High urgency',
};

const MEMORY_KIND_LABEL: Record<MemoryItem['kind'], string> = {
  decision: 'Decision',
  fact: 'Fact',
  convention: 'Convention',
  incident: 'Incident',
  summary: 'Summary',
};

const GREETING = /^(hi|hello|hey|dear|hallo|moin|good (morning|afternoon|evening))\b.{0,40}$/i;

export function Inbox() {
  const { state, info, act } = useTower();
  const emails = useMemo(() => [...state.emails].sort((a, b) => b.receivedAt - a.receivedAt), [state.emails]);
  const [selectedId, setSelectedId] = useState<ID>();
  const [adding, setAdding] = useState(false);
  const [planning, setPlanning] = useState<ID[]>([]);
  const [planErrors, setPlanErrors] = useState<Record<ID, string>>({});
  const [freshPlans, setFreshPlans] = useState<Record<ID, TriagePlan>>({});
  const [awaiting, setAwaiting] = useState<{ from: string; subject: string }>();
  const addButton = useRef<HTMLButtonElement>(null);
  const wasAdding = useRef(false);

  const selected = emails.find(email => email.id === selectedId) ?? emails[0];

  useEffect(() => {
    if (!awaiting) return;
    const match = emails.find(email => sameAddress(email.from, awaiting.from) && email.subject.trim() === awaiting.subject);
    if (!match) return;
    setSelectedId(match.id);
    setAwaiting(undefined);
  }, [emails, awaiting]);

  useEffect(() => {
    if (wasAdding.current && !adding) addButton.current?.focus();
    wasAdding.current = adding;
  }, [adding]);

  async function plan(emailId: ID) {
    setPlanning(ids => [...ids, emailId]);
    setPlanErrors(errors => omit(errors, emailId));
    const result = await attempt(act, { type: 'triage', emailId });
    setPlanning(ids => ids.filter(id => id !== emailId));
    const returned = result.plan;
    if (returned) setFreshPlans(plans => ({ ...plans, [emailId]: returned }));
    if (!result.ok) setPlanErrors(errors => ({ ...errors, [emailId]: result.error ?? 'The planner gave no answer.' }));
  }

  function added(sender: Sender, subject: string) {
    setAdding(false);
    setAwaiting({ from: sender.from, subject });
  }

  return (
    <div className="inbox">
      <InboxHeader emails={emails} adding={adding} addButton={addButton} onToggleAdd={() => setAdding(open => !open)} />
      {adding && <AddEmailForm onAdded={added} onCancel={() => setAdding(false)} />}
      {emails.length === 0 && !adding && <EmptyInbox gmail={info.gmail} addButton={addButton} onAdd={() => setAdding(true)} />}
      {selected && (
        <div className="inbox-panes">
          <EmailList emails={emails} selectedId={selected.id} planning={planning} onSelect={setSelectedId} />
          <EmailDetail
            key={selected.id}
            email={selected}
            plan={planFor(selected, state.triage, freshPlans[selected.id])}
            busy={planning.includes(selected.id) || selected.status === 'triaging'}
            error={planErrors[selected.id]}
            onPlan={() => plan(selected.id)}
          />
        </div>
      )}
    </div>
  );
}

function InboxHeader({ emails, adding, addButton, onToggleAdd }: { emails: Email[]; adding: boolean; addButton: RefObject<HTMLButtonElement | null>; onToggleAdd: () => void }) {
  const { state, info, act } = useTower();
  const [importing, setImporting] = useState(false);
  const [note, setNote] = useState<{ text: string; failed: boolean }>();
  const newCount = emails.filter(email => email.status === 'new').length;

  async function importGmail() {
    setImporting(true);
    setNote(undefined);
    const result = await attempt(act, { type: 'gmail-import' });
    setImporting(false);
    if (!result.ok) {
      setNote({ text: result.error ?? 'Gmail import failed. Check the Gmail setup on Connect.', failed: true });
      return;
    }
    const count = result.imported ?? 0;
    setNote({ text: count === 0 ? 'No new emails in Gmail.' : `Imported ${plural(count, 'email')}.`, failed: false });
  }

  return (
    <header className="inbox-head">
      <div className="inbox-title">
        <h1>Inbox</h1>
        <p className="inbox-status">
          {newCount === 0 ? 'No new emails.' : `${plural(newCount, 'new email')}.`} {plannerLine(info.ai, state.triage)}
        </p>
      </div>
      <div className="inbox-actions">
        {note && (
          <p className={note.failed ? 'inbox-error' : 'inbox-note'} role={note.failed ? 'alert' : 'status'}>
            {note.text}
          </p>
        )}
        {info.gmail !== 'off' && (
          <button type="button" className="btn" onClick={importGmail} disabled={importing}>
            <Import size={16} aria-hidden="true" />
            {importing ? 'Importing' : 'Import from Gmail'}
          </button>
        )}
        {emails.length > 0 && (
          <button ref={addButton} type="button" className="btn" aria-expanded={adding} aria-controls="inbox-add" onClick={onToggleAdd}>
            <Plus size={16} aria-hidden="true" />
            Add email
          </button>
        )}
      </div>
    </header>
  );
}

function AddEmailForm({ onAdded, onCancel }: { onAdded: (sender: Sender, subject: string) => void; onCancel: () => void }) {
  const { act } = useTower();
  const [sender, setSender] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = parseSender(sender);
    if (!parsed) {
      setError('Enter the sender as ana@customer.example or as Ana Ruiz <ana@customer.example>.');
      return;
    }
    setBusy(true);
    setError(undefined);
    const result = await attempt(act, { type: 'email', email: { ...parsed, subject: subject.trim(), body: body.trim(), source: 'manual' } });
    setBusy(false);
    if (!result.ok) {
      setError(result.error ?? 'Tower did not store the email. Try again.');
      return;
    }
    onAdded(parsed, subject.trim());
  }

  function closeOnEscape(event: KeyboardEvent<HTMLFormElement>) {
    if (event.key === 'Escape') onCancel();
  }

  return (
    <form id="inbox-add" className="inbox-add" aria-label="Add email" onSubmit={submit} onKeyDown={closeOnEscape}>
      <div className="inbox-add-row">
        <label className="inbox-field">
          <span>From</span>
          <input value={sender} onChange={event => setSender(event.target.value)} placeholder="Ana Ruiz <ana@customer.example>" autoComplete="off" autoFocus required />
        </label>
        <label className="inbox-field">
          <span>Subject</span>
          <input value={subject} onChange={event => setSubject(event.target.value)} autoComplete="off" required />
        </label>
      </div>
      <label className="inbox-field">
        <span>Body</span>
        <textarea value={body} onChange={event => setBody(event.target.value)} rows={6} required />
      </label>
      <div className="inbox-add-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Adding' : 'Add email'}
        </button>
        <button type="button" className="btn btn-quiet" onClick={onCancel}>
          Cancel
        </button>
        {error && (
          <p className="inbox-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </form>
  );
}

function EmptyInbox({ gmail, addButton, onAdd }: { gmail: ClientInfo['gmail']; addButton: RefObject<HTMLButtonElement | null>; onAdd: () => void }) {
  return (
    <div className="inbox-empty">
      <Empty title="No customer emails yet">
        <p>
          Customer emails arrive here from the team's Gmail.{' '}
          {gmail === 'off' ? (
            <>
              Connect Gmail on <a href="#connect">Connect</a>, or add an email by hand to plan it now.
            </>
          ) : (
            <>
              Use Import from Gmail to check for new mail, or add an email by hand. Gmail settings are on <a href="#connect">Connect</a>.
            </>
          )}
        </p>
        <button ref={addButton} type="button" className="btn btn-primary inbox-empty-add" onClick={onAdd}>
          <Plus size={16} aria-hidden="true" />
          Add email
        </button>
      </Empty>
    </div>
  );
}

function EmailList({ emails, selectedId, planning, onSelect }: { emails: Email[]; selectedId: ID; planning: ID[]; onSelect: (id: ID) => void }) {
  const { state } = useTower();
  const list = useRef<HTMLUListElement>(null);

  function move(event: KeyboardEvent<HTMLUListElement>) {
    const next = nextIndex(event.key, emails.findIndex(email => email.id === selectedId), emails.length);
    if (next === undefined) return;
    event.preventDefault();
    const target = emails[next];
    onSelect(target.id);
    list.current?.querySelector<HTMLElement>(`[data-email="${CSS.escape(target.id)}"]`)?.focus();
  }

  return (
    <ul ref={list} className="inbox-list" role="listbox" aria-label="Customer emails, newest first" onKeyDown={move}>
      {emails.map(email => {
        const isSelected = email.id === selectedId;
        const status = ROW_STATUS[rowStatus(email, planning.includes(email.id))];
        const customer = state.customers.find(c => c.id === email.customerId);
        return (
          <li
            key={email.id}
            data-email={email.id}
            className="inbox-row"
            role="option"
            aria-selected={isSelected}
            tabIndex={isSelected ? 0 : -1}
            onClick={() => onSelect(email.id)}
          >
            <span className="inbox-row-line">
              <span className="inbox-row-from">{email.fromName || email.from}</span>
              <Ago at={email.receivedAt} />
            </span>
            <span className="inbox-row-subject">{email.subject}</span>
            <span className="inbox-row-snippet">{snippet(email.body)}</span>
            <span className="inbox-row-line">
              <Badge tone={status.tone}>{status.label}</Badge>
              {customer && <span className="inbox-row-customer">{customer.name}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function EmailDetail({ email, plan, busy, error, onPlan }: { email: Email; plan?: TriagePlan; busy: boolean; error?: string; onPlan: () => void }) {
  const { state } = useTower();
  const customer = state.customers.find(c => c.id === email.customerId);
  const showName = email.fromName && email.fromName !== email.from;
  return (
    <article className="inbox-detail" aria-labelledby="inbox-subject">
      <header className="inbox-mail-head">
        <h2 id="inbox-subject">{email.subject}</h2>
        <dl className="inbox-mail-meta">
          <div>
            <dt>From</dt>
            <dd>
              {showName && <span className="inbox-mail-name">{email.fromName}</span>}
              <span className="mono dim">{email.from}</span>
            </dd>
          </div>
          {customer && (
            <div>
              <dt>Customer</dt>
              <dd>{customer.name}</dd>
            </div>
          )}
          <div>
            <dt>Received</dt>
            <dd>
              <time className="mono" dateTime={new Date(email.receivedAt).toISOString()}>
                {formatReceived(email.receivedAt)}
              </time>
            </dd>
          </div>
        </dl>
      </header>
      <div className="inbox-mail-body">{email.body}</div>
      <PlanArea email={email} plan={plan} busy={busy} error={error} onPlan={onPlan} />
    </article>
  );
}

function PlanArea({ email, plan, busy, error, onPlan }: { email: Email; plan?: TriagePlan; busy: boolean; error?: string; onPlan: () => void }) {
  if (busy) return <PlanSkeleton />;
  if (!plan) return <PlanStart error={error} onPlan={onPlan} />;
  return <PlanView key={plan.id} email={email} plan={plan} error={error} onPlanAgain={onPlan} />;
}

function PlanStart({ error, onPlan }: { error?: string; onPlan: () => void }) {
  const { info } = useTower();
  const claude = info.ai === 'claude';
  return (
    <Section title="Triage plan" meta="Not planned yet" className="inbox-plan">
      <p className="inbox-plan-lead">
        {claude ? 'Claude reads' : 'The rule-based planner reads'} this email against team memory and live traffic, splits it into tasks with acceptance criteria and suggests an owner for each.
      </p>
      <div>
        <button type="button" className="btn btn-primary" onClick={onPlan}>
          {claude ? 'Plan with Claude' : 'Plan tasks'}
        </button>
      </div>
      {error && (
        <p className="inbox-error" role="alert">
          Could not plan this email. {error}
        </p>
      )}
    </Section>
  );
}

function PlanSkeleton() {
  return (
    <Section title="Triage plan" className="inbox-plan">
      <p className="inbox-plan-wait" role="status">
        Reading the email against team memory and live traffic
      </p>
      <div className="inbox-skel-group" aria-hidden="true">
        <span className="inbox-skel" data-w="long" />
        <span className="inbox-skel" data-w="mid" />
      </div>
      {[0, 1].map(i => (
        <div key={i} className="inbox-ask inbox-ask-skel" aria-hidden="true">
          <span className="inbox-skel" data-w="title" />
          <span className="inbox-skel" data-w="long" />
          <span className="inbox-skel" data-w="mid" />
          <span className="inbox-skel" data-w="short" />
        </div>
      ))}
    </Section>
  );
}

function PlanView({ email, plan, error, onPlanAgain }: { email: Email; plan: TriagePlan; error?: string; onPlanAgain: () => void }) {
  const { state, act, me } = useTower();
  const [picks, setPicks] = useState<AskPick[]>(() => plan.asks.map(ask => initialPick(ask, state.tasks)));
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<DispatchOutcome>();
  const [dispatchError, setDispatchError] = useState<string>();
  const dispatched = email.status === 'dispatched' || outcome !== undefined;
  const count = picks.filter(pick => !pick.skip).length;
  const memory = plan.memoryIds.flatMap(id => state.memory.filter(item => item.id === id));

  function update(index: number, patch: Partial<AskPick>) {
    setPicks(current => current.map((pick, i) => (i === index ? { ...pick, ...patch } : pick)));
  }

  async function dispatch() {
    setSending(true);
    setDispatchError(undefined);
    const outgoing = toDispatchPicks(plan, picks);
    const result = await attempt(act, { type: 'dispatch', triageId: plan.id, picks: outgoing, byId: me });
    setSending(false);
    if (!result.ok) {
      setDispatchError(result.error ?? 'Dispatch failed. Try again.');
      return;
    }
    setOutcome({ tasks: result.tasks ?? [], mergedIds: outgoing.flatMap(pick => (pick.mergeIntoTaskId ? [pick.mergeIntoTaskId] : [])) });
  }

  return (
    <Section
      title="Triage plan"
      className="inbox-plan"
      meta={
        <>
          <span>Planned by {plannerName(plan)}</span>
          <Ago at={plan.createdAt} />
        </>
      }
      actions={
        !dispatched && (
          <button type="button" className="btn btn-quiet btn-sm" onClick={onPlanAgain} disabled={sending}>
            Plan again
          </button>
        )
      }
    >
      {error && (
        <p className="inbox-error" role="alert">
          Could not plan again. {error}
        </p>
      )}
      <div className="inbox-plan-intro">
        <p className="inbox-plan-summary">{plan.summary}</p>
        <div className="inbox-tags">
          <Badge>{INTENT_LABEL[plan.intent]}</Badge>
          <Badge tone={plan.urgency === 'high' ? 'warning' : undefined}>{URGENCY_LABEL[plan.urgency]}</Badge>
        </div>
      </div>
      {plan.asks.length === 0 ? (
        <p className="dim">The planner found no work to hand out in this email.</p>
      ) : (
        <ol className="inbox-asks" aria-label={plural(plan.asks.length, 'ask')}>
          {plan.asks.map((ask, index) => (
            <AskStrip key={index} index={index} ask={ask} pick={picks[index]} readOnly={dispatched} disabled={sending} onChange={patch => update(index, patch)} />
          ))}
        </ol>
      )}
      {memory.length > 0 && <RelatedMemory items={memory} />}
      {dispatched ? (
        <DispatchedTasks email={email} outcome={outcome} />
      ) : (
        plan.asks.length > 0 && (
          <footer className="inbox-dispatch">
            <button type="button" className="btn btn-primary" onClick={dispatch} disabled={count === 0 || sending}>
              {sending ? 'Dispatching' : `Dispatch ${plural(count, 'task')}`}
            </button>
            {count === 0 && <span className="meta">Every ask is skipped. Clear a Skip box to dispatch.</span>}
            {dispatchError && (
              <p className="inbox-error" role="alert">
                {dispatchError}
              </p>
            )}
          </footer>
        )
      )}
    </Section>
  );
}

function AskStrip({ index, ask, pick, readOnly, disabled, onChange }: { index: number; ask: TriageAsk; pick: AskPick; readOnly: boolean; disabled: boolean; onChange: (patch: Partial<AskPick>) => void }) {
  const { state } = useTower();
  const suggested = personById(state, ask.suggestedAssigneeId);
  const mergeTask = state.tasks.find(task => task.id === ask.mergeIntoTaskId);
  const merging = pick.merge && mergeTask !== undefined;
  const owners = state.people.filter(person => person.role === 'dev' || person.id === ask.suggestedAssigneeId || person.id === mergeTask?.assigneeId);
  const allowNoOwner = !ask.suggestedAssigneeId || merging;
  const titleId = `inbox-ask-${index}`;

  return (
    <li className="inbox-ask" data-skipped={pick.skip || undefined} aria-labelledby={titleId}>
      <div className="inbox-ask-main">
        <h3 id={titleId}>{ask.title}</h3>
        <p className="inbox-ask-brief">{ask.brief}</p>
        {ask.acceptance.length > 0 && (
          <ul className="inbox-criteria" aria-label="Acceptance criteria">
            {ask.acceptance.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        )}
        {ask.areas.length > 0 && (
          <div className="inbox-ask-areas">
            {ask.areas.map(id => (
              <Badge key={id}>{areaLabel(state, id)}</Badge>
            ))}
          </div>
        )}
        {ask.overlaps.length > 0 && (
          <ul className="inbox-overlaps" aria-label="Overlap with work in flight">
            {ask.overlaps.map(overlap => (
              <OverlapRow key={`${overlap.kind}-${overlap.id}`} overlap={overlap} />
            ))}
          </ul>
        )}
        {mergeTask && !readOnly && (
          <label className="inbox-check inbox-merge">
            <input type="checkbox" checked={pick.merge} disabled={disabled || pick.skip} onChange={event => onChange({ merge: event.target.checked })} />
            <span>
              Merge into <span className="mono">{mergeTask.key}</span> {mergeTask.title}
            </span>
          </label>
        )}
      </div>
      <div className="inbox-ask-side">
        <div className="inbox-suggest">
          <span className="meta">Suggested owner</span>
          {suggested ? (
            <span className="inbox-suggest-who">
              <span className="inbox-person">
                <Avatar person={suggested} size={20} />
                {suggested.name}
              </span>
              {isAlreadyOnIt(ask) && <Badge tone="clear">Already on it</Badge>}
            </span>
          ) : (
            <span className="inbox-why">No suggestion</span>
          )}
          {ask.why && <p className="inbox-why">{ask.why}</p>}
        </div>
        {!readOnly && (
          <>
            <label className="inbox-field">
              <span>Owner</span>
              <select
                value={merging ? (mergeTask.assigneeId ?? '') : pick.assigneeId}
                disabled={disabled || pick.skip || merging}
                onChange={event => onChange({ assigneeId: event.target.value })}
              >
                {allowNoOwner && <option value="">No owner</option>}
                {owners.map(person => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="inbox-check">
              <input type="checkbox" checked={pick.skip} disabled={disabled} onChange={event => onChange({ skip: event.target.checked })} />
              Skip
            </label>
          </>
        )}
      </div>
    </li>
  );
}

function OverlapRow({ overlap }: { overlap: Overlap }) {
  const { state } = useTower();
  const person = personById(state, overlap.personId);
  const task = overlap.kind === 'task' ? state.tasks.find(t => t.id === overlap.id) : undefined;
  return (
    <li className="inbox-overlap" data-severity={overlap.severity}>
      <SeverityBadge severity={overlap.severity} />
      {person && (
        <span className="inbox-person">
          <Avatar person={person} size={20} />
          {person.name}
        </span>
      )}
      {task && !overlap.reason.includes(task.key) && <span className="mono">{task.key}</span>}
      <span className="inbox-overlap-reason">{overlap.reason}</span>
    </li>
  );
}

function RelatedMemory({ items }: { items: MemoryItem[] }) {
  const { state } = useTower();
  return (
    <section className="inbox-memory" aria-labelledby="inbox-memory-title">
      <h3 id="inbox-memory-title">Related memory</h3>
      <ul>
        {items.map(item => (
          <li key={item.id} className="inbox-memory-item">
            <Badge>{MEMORY_KIND_LABEL[item.kind]}</Badge>
            <div className="inbox-memory-text">
              <p>{item.text}</p>
              <p className="meta">
                {actorName(state, item.authorId)}, {sourceText(state, item.source)}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function DispatchedTasks({ email, outcome }: { email: Email; outcome?: DispatchOutcome }) {
  const { state } = useTower();
  const tasks = liveTasks(state, email.id, outcome);
  return (
    <section className="inbox-dispatched" aria-labelledby="inbox-dispatched-title">
      {outcome && (
        <p className="inbox-dispatch-note" role="status">
          {dispatchSentence(state, outcome)}
        </p>
      )}
      <h3 id="inbox-dispatched-title">Dispatched tasks</h3>
      {tasks.length === 0 ? (
        <p className="dim">
          No tasks link to this email. Merged asks stay on the task they joined. <a href="#radar">Radar</a> lists every task in flight.
        </p>
      ) : (
        <ul className="inbox-tasks">
          {tasks.map(task => {
            const owner = personById(state, task.assigneeId);
            const status = TASK_STATUS[task.status];
            return (
              <li key={task.id} className="inbox-task" data-status={task.status}>
                <span className="mono inbox-task-key">{task.key}</span>
                <span className="inbox-task-title">{task.title}</span>
                {owner ? (
                  <span className="inbox-person">
                    <Avatar person={owner} size={20} />
                    {owner.name}
                  </span>
                ) : (
                  <span className="dim">No owner</span>
                )}
                <Badge tone={status.tone}>{status.label}</Badge>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function attempt(act: Act, action: Action): Promise<ActionResult> {
  return act(action).catch((error: unknown) => ({
    ok: false,
    error: `${error instanceof Error ? error.message : 'No answer'}. Check that the Tower server is running.`,
  }));
}

function rowStatus(email: Email, planning: boolean): RowStatus {
  if (planning || email.status === 'triaging') return 'planning';
  if (email.status === 'dispatched') return 'dispatched';
  if (email.status === 'triaged') return 'planned';
  return 'new';
}

function nextIndex(key: string, index: number, length: number): number | undefined {
  if (key === 'ArrowDown') return Math.min(length - 1, index + 1);
  if (key === 'ArrowUp') return Math.max(0, index - 1);
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  return undefined;
}

function planFor(email: Email, plans: TriagePlan[], fresh?: TriagePlan): TriagePlan | undefined {
  const own = plans.filter(plan => plan.emailId === email.id);
  return newest(fresh ? [...own, fresh] : own);
}

function newest<T extends { createdAt: number }>(items: T[]): T | undefined {
  return items.reduce<T | undefined>((best, item) => (!best || item.createdAt > best.createdAt ? item : best), undefined);
}

function isAlreadyOnIt(ask: TriageAsk): boolean {
  return ask.why.includes('already on this');
}

function initialPick(ask: TriageAsk, tasks: Task[]): AskPick {
  return {
    assigneeId: ask.suggestedAssigneeId ?? '',
    skip: false,
    merge: tasks.some(task => task.id === ask.mergeIntoTaskId),
  };
}

function toDispatchPicks(plan: TriagePlan, picks: AskPick[]): DispatchPick[] {
  return plan.asks.map((ask, askIndex) => {
    const pick = picks[askIndex];
    if (pick.skip) return { askIndex, skip: true };
    if (pick.merge && ask.mergeIntoTaskId) return { askIndex, mergeIntoTaskId: ask.mergeIntoTaskId };
    return { askIndex, assigneeId: pick.assigneeId || undefined };
  });
}

function liveTasks(state: WorkspaceState, emailId: ID, outcome?: DispatchOutcome): Task[] {
  const byId = new Map(state.tasks.filter(task => task.emailId === emailId).map(task => [task.id, task]));
  for (const task of outcome?.tasks ?? []) byId.set(task.id, state.tasks.find(current => current.id === task.id) ?? task);
  return [...byId.values()].sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
}

function dispatchSentence(state: WorkspaceState, outcome: DispatchOutcome): string {
  const merged = outcome.tasks.filter(task => outcome.mergedIds.includes(task.id));
  const created = outcome.tasks.filter(task => !outcome.mergedIds.includes(task.id));
  const ownerIds = unique(outcome.tasks.flatMap(task => (task.assigneeId ? [task.assigneeId] : [])));
  const sentences = [
    created.length > 0 ? `Dispatched ${joinList(created.map(task => assignment(state, task)))}.` : '',
    merged.length > 0 ? `Merged ${plural(outcome.mergedIds.length, 'ask')} into ${joinList(unique(merged.map(task => task.key)))}.` : '',
    agentLine(state, ownerIds),
  ].filter(Boolean);
  return sentences.length > 0 ? sentences.join(' ') : 'Dispatched.';
}

function assignment(state: WorkspaceState, task: Task): string {
  const owner = personById(state, task.assigneeId);
  return owner ? `${task.key} to ${firstName(owner.name)}` : `${task.key} without an owner`;
}

function agentLine(state: WorkspaceState, ownerIds: ID[]): string {
  if (ownerIds.length === 0) return '';
  if (ownerIds.length > 1) return 'Their agents get the brief at their next prompt.';
  const owner = personById(state, ownerIds[0]);
  return owner ? `${firstName(owner.name)}'s agent gets the brief at its next prompt.` : '';
}

function sourceText(state: WorkspaceState, source: MemorySource): string {
  if (source.type === 'email') {
    const email = state.emails.find(e => e.id === source.id);
    return email ? `from the email “${email.subject}”` : 'from an email';
  }
  if (source.type === 'task') {
    const task = state.tasks.find(t => t.id === source.id);
    return task ? `from ${task.key} ${task.title}` : 'from a task';
  }
  if (source.type === 'agent') return 'from a coding session';
  return 'added by hand';
}

function plannerName(plan: TriagePlan): string {
  return plan.engine === 'claude' ? modelName(plan.model) : 'the rule-based planner';
}

function plannerLine(ai: ClientInfo['ai'], plans: TriagePlan[]): string {
  if (ai === 'heuristic') return 'Rule-based planner.';
  return `Planner: ${modelName(newest(plans.filter(plan => plan.engine === 'claude'))?.model)}.`;
}

function modelName(model?: string): string {
  const match = model ? /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-|$)/.exec(model) : null;
  if (!match) return model ?? 'Claude';
  const [, family, major, minor] = match;
  return `Claude ${family.charAt(0).toUpperCase()}${family.slice(1)} ${minor ? `${major}.${minor}` : major}`;
}

function snippet(body: string): string {
  const lines = body
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  if (lines.length > 1 && GREETING.test(lines[0])) return lines[1];
  return lines[0] ?? '';
}

function parseSender(raw: string): Sender | undefined {
  const named = /^\s*"?([^"<]*?)"?\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(raw);
  if (named) return { from: named[2], fromName: named[1] || undefined };
  const bare = raw.trim();
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(bare) ? { from: bare } : undefined;
}

function formatReceived(at: number): string {
  return new Date(at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function sameAddress(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function firstName(name: string): string {
  return name.split(' ')[0];
}

function plural(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

function joinList(items: string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

function omit<T>(record: Record<ID, T>, key: ID): Record<ID, T> {
  return Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
}
