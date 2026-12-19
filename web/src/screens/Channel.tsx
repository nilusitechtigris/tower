import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowDown, Send } from 'lucide-react';
import type { Agent, ID, Message, Person, WorkspaceState } from '../../../core/types';
import { useTower } from '../client/tower';
import { Ago, Avatar, CLIENT_LABEL, ClientTag, Empty, agentById, personById } from '../ui/kit';
import './Channel.css';

type Filter = 'all' | 'handoff' | 'alert' | 'me';

interface Recipient {
  id: ID;
  label: string;
  hint: string;
}

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'handoff', label: 'Handoffs' },
  { id: 'alert', label: 'Alerts' },
  { id: 'me', label: 'To me' },
];

const EMPTY: Record<Filter, { title: string; body: string }> = {
  all: {
    title: 'No messages yet',
    body: 'Agents write here with the tower_send tool, and Tower posts an alert when two agents collide. Write below to reach a person or an agent.',
  },
  handoff: {
    title: 'No handoffs yet',
    body: 'A handoff appears here when a conflict on Radar is resolved with Hand off.',
  },
  alert: {
    title: 'No alerts',
    body: 'Tower posts an alert here when two agents claim the same file, the same task or similar work in one area.',
  },
  me: {
    title: 'Nothing addressed to you',
    body: 'Messages sent to you or to one of your agents show here.',
  },
};

const EVERYONE_HINT = 'Everyone sees this here. Agents only get messages sent to them or to their person.';

const KIND_LABEL: Partial<Record<Message['kind'], string>> = {
  handoff: 'Handoff',
  alert: 'Alert',
  dispatch: 'Dispatched',
  system: 'System',
};

const PINNED_SLACK_PX = 48;

function firstName(name: string): string {
  return name.split(' ')[0];
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function senderOf(state: WorkspaceState, id: ID): { agent?: Agent; person?: Person; name: string } {
  const agent = agentById(state, id);
  if (agent) {
    const person = personById(state, agent.personId);
    return { agent, person, name: person ? `${firstName(person.name)}'s agent` : 'Unknown agent' };
  }
  const person = personById(state, id);
  return { person, name: person?.name ?? 'Tower' };
}

function recipientLabel(state: WorkspaceState, toId?: ID): string | undefined {
  if (!toId) return undefined;
  const person = personById(state, toId);
  if (person) return `to ${firstName(person.name)}`;
  const owner = personById(state, agentById(state, toId)?.personId);
  return owner ? `to ${firstName(owner.name)}'s agent` : undefined;
}

function isToMe(state: WorkspaceState, message: Message, me: ID): boolean {
  if (message.toId === me) return true;
  return agentById(state, message.toId)?.personId === me;
}

function matches(state: WorkspaceState, message: Message, filter: Filter, me: ID): boolean {
  if (filter === 'all') return true;
  if (filter === 'me') return isToMe(state, message, me);
  return message.kind === filter;
}

function countByFilter(state: WorkspaceState, messages: Message[], me: ID): Record<Filter, number> {
  const count = (filter: Filter) => messages.filter(m => matches(state, m, filter, me)).length;
  return { all: messages.length, handoff: count('handoff'), alert: count('alert'), me: count('me') };
}

function writersToday(state: WorkspaceState): string {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const ids = [...new Set(state.messages.filter(m => m.at >= start.getTime()).map(m => m.fromId))];
  const agents = ids.filter(id => agentById(state, id)).length;
  const people = ids.filter(id => personById(state, id)).length;
  if (agents + people === 0) return 'Nobody wrote today yet.';
  const parts = [agents > 0 ? plural(agents, 'agent', 'agents') : '', people > 0 ? plural(people, 'person', 'people') : ''];
  return `${parts.filter(Boolean).join(' and ')} wrote today.`;
}

function personRecipients(state: WorkspaceState, me: ID): Recipient[] {
  return state.people
    .filter(person => person.id !== me)
    .map(person => {
      const first = firstName(person.name);
      const online = state.agents.some(agent => agent.personId === person.id && agent.status !== 'offline');
      const hint = online
        ? `Reaches ${first}'s agents at their next prompt.`
        : `${first} has no agent connected. The message waits for the next session.`;
      return { id: person.id, label: person.name, hint };
    });
}

function agentRecipients(state: WorkspaceState): Recipient[] {
  const owner = (agent: Agent) => personById(state, agent.personId)?.name ?? 'Unknown';
  const active = state.agents
    .filter(agent => agent.status !== 'offline')
    .sort((a, b) => owner(a).localeCompare(owner(b)) || a.firstSeen - b.firstSeen);
  const seen = new Map<string, number>();
  return active.map(agent => {
    const key = `${agent.personId}:${agent.client}`;
    const nth = (seen.get(key) ?? 0) + 1;
    seen.set(key, nth);
    const first = firstName(owner(agent));
    const client = nth > 1 ? `${CLIENT_LABEL[agent.client]} ${nth}` : CLIENT_LABEL[agent.client];
    return { id: agent.id, label: `${first}'s agent (${client})`, hint: `Reaches ${first}'s agent (${client}) at its next prompt.` };
  });
}

function MessageRow({ message, state }: { message: Message; state: WorkspaceState }) {
  const { agent, person, name } = senderOf(state, message.fromId);
  const recipient = recipientLabel(state, message.toId);
  const kindLabel = KIND_LABEL[message.kind];

  if (kindLabel) {
    return (
      <li className="channel-item channel-event" data-kind={message.kind}>
        <span className="channel-event-kind">{kindLabel}</span>
        <div className="channel-event-body">
          <div className="channel-event-head">
            <span className="channel-event-who">{name}</span>
            {recipient && <span className="channel-event-to">{recipient}</span>}
            <Ago at={message.at} />
          </div>
          <p className="channel-event-text">{message.text}</p>
        </div>
      </li>
    );
  }

  return (
    <li className="channel-item channel-message">
      <Avatar person={person} size={28} />
      <div className="channel-message-body">
        <div className="channel-message-head">
          <span className="channel-message-name">{name}</span>
          {agent && (
            <span className="channel-via">
              via <ClientTag client={agent.client} />
            </span>
          )}
          {recipient && <span className="dim">{recipient}</span>}
          <Ago at={message.at} />
        </div>
        <p className="channel-message-text">{message.text}</p>
      </div>
    </li>
  );
}

export function Channel() {
  const { state, act, me } = useTower();
  const [filter, setFilter] = useState<Filter>('all');
  const [text, setText] = useState('');
  const [toId, setToId] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [behind, setBehind] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  const pinned = useRef(true);

  const ordered = useMemo(() => [...state.messages].sort((a, b) => a.at - b.at), [state.messages]);
  const counts = useMemo(() => countByFilter(state, ordered, me), [ordered, state, me]);
  const messages = useMemo(() => ordered.filter(m => matches(state, m, filter, me)), [ordered, state, filter, me]);
  const people = useMemo(() => personRecipients(state, me), [state, me]);
  const agents = useMemo(() => agentRecipients(state), [state]);
  const target = [...people, ...agents].find(r => r.id === toId);
  const lastId = messages.at(-1)?.id;

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (!pinned.current) {
      setBehind(true);
      return;
    }
    list.scrollTop = list.scrollHeight;
  }, [lastId, filter]);

  function onScroll() {
    const list = listRef.current;
    if (!list) return;
    pinned.current = list.scrollHeight - list.scrollTop - list.clientHeight < PINNED_SLACK_PX;
    if (pinned.current) setBehind(false);
  }

  function jumpToLatest() {
    const list = listRef.current;
    if (!list) return;
    pinned.current = true;
    setBehind(false);
    list.scrollTop = list.scrollHeight;
  }

  function pickFilter(next: Filter) {
    pinned.current = true;
    setBehind(false);
    setFilter(next);
  }

  async function send() {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError('');
    const result = await act({ type: 'message', fromId: me, toId: target?.id, text: body });
    setSending(false);
    if (!result.ok) {
      setError(`The message was not sent. ${result.error ?? 'Tower did not answer.'} Try again.`);
      return;
    }
    pinned.current = true;
    setText('');
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  }

  return (
    <div className="channel">
      <header className="channel-head">
        <h1>Channel</h1>
        <p className="dim">{writersToday(state)}</p>
        <div className="channel-filters" role="group" aria-label="Show messages">
          {FILTERS.map(f => (
            <button key={f.id} type="button" className="channel-chip" aria-pressed={filter === f.id} onClick={() => pickFilter(f.id)}>
              {f.label}
              <span className="channel-chip-count mono">{counts[f.id]}</span>
            </button>
          ))}
        </div>
      </header>

      <div className="channel-body">
        {messages.length === 0 ? (
          <div className="channel-empty">
            <Empty title={EMPTY[filter].title}>{EMPTY[filter].body}</Empty>
          </div>
        ) : (
          <ol className="channel-stream" ref={listRef} onScroll={onScroll} aria-label="Messages, oldest first" aria-live="polite">
            {messages.map(m => (
              <MessageRow key={m.id} message={m} state={state} />
            ))}
          </ol>
        )}
        {behind && messages.length > 0 && (
          <button type="button" className="btn btn-sm channel-jump" onClick={jumpToLatest}>
            <ArrowDown size={16} aria-hidden="true" />
            New messages below
          </button>
        )}
      </div>

      <form
        className="channel-composer"
        onSubmit={event => {
          event.preventDefault();
          void send();
        }}
      >
        <label className="channel-to">
          <span className="meta">To</span>
          <select value={target?.id ?? ''} onChange={event => setToId(event.target.value)}>
            <option value="">Everyone</option>
            {people.length > 0 && (
              <optgroup label="People">
                {people.map(o => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            )}
            {agents.length > 0 && (
              <optgroup label="Agents">
                {agents.map(o => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </label>
        <textarea
          className="channel-text"
          value={text}
          onChange={event => {
            setText(event.target.value);
            setError('');
          }}
          onKeyDown={onKeyDown}
          rows={2}
          placeholder={`Write to ${target?.label ?? 'everyone'}. Enter sends, Shift+Enter adds a line.`}
          aria-label="Message"
          aria-describedby="channel-hint"
        />
        <button type="submit" className="btn btn-primary channel-send" disabled={!text.trim() || sending}>
          <Send size={16} aria-hidden="true" />
          {sending ? 'Sending' : 'Send'}
        </button>
        {error ? (
          <p className="channel-error" id="channel-hint" role="alert">
            {error}
          </p>
        ) : (
          <p className="meta channel-hint" id="channel-hint">
            {target?.hint ?? EVERYONE_HINT}
          </p>
        )}
      </form>
    </div>
  );
}
