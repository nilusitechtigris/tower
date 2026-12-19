import { Component, useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';
import { InboxIcon, MessagesSquare, Pause, Play, Plug, RadarIcon, RotateCcw, Waypoints, type LucideIcon } from 'lucide-react';
import type { Action, ID, WorkspaceState } from '../../core/types';
import { TowerProvider, useTower, type ClientInfo, type TowerClient } from './client/tower';
import type { Connection } from './client/http';
import { Empty } from './ui/kit';
import { Radar } from './screens/Radar';
import { Inbox } from './screens/Inbox';
import { Memory } from './screens/Memory';
import { Channel } from './screens/Channel';
import { Connect } from './screens/Connect';
import './App.css';

type RouteId = 'radar' | 'inbox' | 'memory' | 'channel' | 'connect';

interface Route {
  id: RouteId;
  label: string;
  icon: LucideIcon;
  screen: ComponentType;
}

const ROUTES: Route[] = [
  { id: 'radar', label: 'Radar', icon: RadarIcon, screen: Radar },
  { id: 'inbox', label: 'Inbox', icon: InboxIcon, screen: Inbox },
  { id: 'memory', label: 'Memory', icon: Waypoints, screen: Memory },
  { id: 'channel', label: 'Channel', icon: MessagesSquare, screen: Channel },
  { id: 'connect', label: 'Connect', icon: Plug, screen: Connect },
];

interface Count {
  value: number;
  label: string;
  tone?: 'conflict';
}

type Counts = Partial<Record<RouteId, Count>>;

type ScenarioOp = Extract<Action, { type: 'scenario' }>['op'];

const CONNECTIONS: Connection[] = ['connecting', 'open', 'reconnecting', 'down', 'locked'];

const SKELETON_ROWS = 7;

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function routeFromHash(): RouteId {
  const name = window.location.hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  return ROUTES.find(route => route.id === name)?.id ?? 'radar';
}

function useRoute(): RouteId {
  const [route, setRoute] = useState(routeFromHash);
  useEffect(() => {
    const follow = () => setRoute(routeFromHash());
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);
  return route;
}

function useClientInfo(client: TowerClient): ClientInfo {
  const [info, setInfo] = useState(() => client.info());
  useEffect(() => client.onInfo(setInfo), [client]);
  return info;
}

function pmId(state: WorkspaceState): ID {
  return (state.people.find(person => person.role === 'pm') ?? state.people[0])?.id ?? '';
}

function usePmId(client: TowerClient): ID | undefined {
  const [me, setMe] = useState<ID>();
  useEffect(() => {
    let live = true;
    const pick = (state: WorkspaceState) => {
      if (live) setMe(pmId(state));
    };
    client.start().then(pick);
    const off = client.subscribe(pick);
    return () => {
      live = false;
      off();
    };
  }, [client]);
  return me;
}

function useChannelSeen(route: RouteId, state: WorkspaceState): number {
  const [seen, setSeen] = useState(0);
  const latest = state.messages.at(-1)?.at ?? 0;
  useEffect(() => {
    if (route === 'channel') setSeen(latest);
  }, [route, latest]);
  return seen;
}

function railCounts(state: WorkspaceState, me: ID, seen: number): Counts {
  const conflicts = state.conflicts.filter(conflict => conflict.status === 'open').length;
  const fresh = state.emails.filter(email => email.status === 'new').length;
  const unread = state.messages.filter(message => message.toId === me && message.fromId !== me && message.at > seen && !message.readBy.includes(me)).length;
  return {
    radar: { value: conflicts, label: plural(conflicts, 'open conflict'), tone: 'conflict' },
    inbox: { value: fresh, label: plural(fresh, 'new email') },
    channel: { value: unread, label: plural(unread, 'unread message') },
  };
}

function scenarioRunning(info: ClientInfo): boolean | undefined {
  if (!('scenarioRunning' in info)) return undefined;
  const value = info.scenarioRunning;
  return typeof value === 'boolean' ? value : undefined;
}

function connectionOf(info: ClientInfo): Connection {
  if (!('connection' in info)) return 'open';
  const value = info.connection;
  return CONNECTIONS.find(connection => connection === value) ?? 'open';
}

function serverHost(info: ClientInfo): string {
  if (!info.serverUrl) return window.location.host;
  return info.serverUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '');
}

function aiMode(info: ClientInfo): { label: string; hint: string } {
  if (info.mode === 'demo' && info.ai === 'claude') {
    return { label: 'Claude via artifact', hint: 'Triage asks Claude through the claude.ai artifact runtime. If Claude does not answer, the rule-based planner writes the plan.' };
  }
  if (info.mode === 'demo') {
    return { label: 'Rule-based planner', hint: 'Triage uses the rule-based planner. Open Tower as a claude.ai artifact to triage with Claude.' };
  }
  if (info.ai === 'claude') {
    return { label: 'Claude Opus 5.5', hint: 'Triage runs on Claude Opus 5.5. To use the rule-based planner, remove ANTHROPIC_API_KEY from .env and restart the server.' };
  }
  return { label: 'Rule-based planner', hint: 'Triage uses the rule-based planner. To use Claude Opus 5.5, set ANTHROPIC_API_KEY in .env and restart the server.' };
}

function connectionMode(info: ClientInfo): { label: string; host?: string; tone: 'clear' | 'caution' | 'idle'; hint: string } {
  if (info.mode === 'demo') return { label: 'Demo', tone: 'idle', hint: 'Tower runs in this browser on demo data. Changes stay in this browser.' };
  const host = serverHost(info);
  const connection = connectionOf(info);
  if (connection === 'open') return { label: 'Live', host, tone: 'clear', hint: `Connected to the Tower server at ${host}. Updates stream in as they happen.` };
  if (connection === 'connecting') return { label: 'Connecting', host, tone: 'caution', hint: `Connecting to the Tower server at ${host}.` };
  return { label: 'Reconnecting', host, tone: 'caution', hint: `Lost the connection to the Tower server at ${host}. Retrying every few seconds.` };
}

function loadingText(info: ClientInfo): string {
  if (info.mode === 'demo') return 'Loading the demo workspace';
  const connection = connectionOf(info);
  if (connection === 'locked') return 'This Tower server needs the workspace token. Add ?token= and the token from data/token to the address, then reload.';
  if (connection === 'down') return 'The Tower server is not answering. Start it with npm run dev. Retrying.';
  return 'Connecting to the Tower server';
}

function TowerMark() {
  return (
    <svg className="shell-mark" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 1.5v3" />
      <path d="M4.5 4.5h15L17 10H7z" />
      <path d="M9.5 4.5 10 10v11.5M14.5 4.5 14 10v11.5" />
      <path d="M6 21.5h12" />
    </svg>
  );
}

function Rail({ route, counts }: { route: RouteId; counts?: Counts }) {
  return (
    <nav className="shell-rail" aria-label="Tower">
      <a className="shell-brand" href="#radar">
        <TowerMark />
        <span>Tower</span>
      </a>
      <ul className="shell-nav">
        {ROUTES.map(({ id, label, icon: Icon }) => {
          const count = counts?.[id];
          return (
            <li key={id}>
              <a className="shell-link" href={`#${id}`} aria-current={route === id ? 'page' : undefined}>
                <Icon size={16} aria-hidden="true" />
                <span className="shell-link-label">{label}</span>
                {count && count.value > 0 && (
                  <>
                    <span className="shell-count mono" data-tone={count.tone} aria-hidden="true">
                      {count.value}
                    </span>
                    <span className="visually-hidden">, {count.label}</span>
                  </>
                )}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function LiveStatus({ state }: { state: WorkspaceState }) {
  const online = state.agents.filter(agent => agent.status !== 'offline').length;
  const open = state.conflicts.filter(conflict => conflict.status === 'open').length;
  return (
    <p className="shell-status">
      <span>
        <span className="mono">{online}</span> {online === 1 ? 'agent' : 'agents'} online
      </span>
      <span className="shell-dot" aria-hidden="true">
        ·
      </span>
      <span data-tone={open > 0 ? 'conflict' : undefined}>
        <span className="mono">{open}</span> {open === 1 ? 'conflict' : 'conflicts'} open
      </span>
    </p>
  );
}

function AiMode({ info }: { info: ClientInfo }) {
  const mode = aiMode(info);
  return (
    <span className="shell-meta" title={mode.hint}>
      {mode.label}
    </span>
  );
}

function ConnectionMode({ info }: { info: ClientInfo }) {
  const mode = connectionMode(info);
  return (
    <span className="shell-meta shell-connection" data-tone={mode.tone} title={mode.hint}>
      <span className="shell-light" aria-hidden="true" />
      {mode.label}
      {mode.host && (
        <span className="shell-host">
          <span aria-hidden="true">·</span>
          <span className="mono">{mode.host}</span>
        </span>
      )}
    </span>
  );
}

function TrafficControls() {
  const { info, act } = useTower();
  const [guess, setGuess] = useState<boolean>();
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [error, setError] = useState<string>();
  const running = scenarioRunning(info) ?? guess;

  useEffect(() => {
    if (!confirmReset) return;
    const timer = setTimeout(() => setConfirmReset(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmReset]);

  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(undefined), 8000);
    return () => clearTimeout(timer);
  }, [error]);

  async function run(op: ScenarioOp) {
    setBusy(true);
    setError(undefined);
    const result = await act({ type: 'scenario', op });
    setBusy(false);
    if (!result.ok) {
      setError(result.error ?? 'Demo traffic did not respond. Try again.');
      return;
    }
    setGuess(op === 'start');
  }

  function reset() {
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    setConfirmReset(false);
    run('reset');
  }

  return (
    <div className="shell-traffic" role="group" aria-label="Demo traffic">
      {running !== true && (
        <button type="button" className="btn btn-sm" onClick={() => run('start')} disabled={busy} title="Play demo traffic">
          <Play size={16} aria-hidden="true" />
          <span className="shell-btn-label">Play demo traffic</span>
        </button>
      )}
      {running !== false && (
        <button type="button" className="btn btn-sm" onClick={() => run('stop')} disabled={busy} title="Pause demo traffic">
          <Pause size={16} aria-hidden="true" />
          <span className="shell-btn-label">Pause</span>
        </button>
      )}
      <button
        type="button"
        className={`btn btn-sm ${confirmReset ? 'btn-danger' : 'btn-quiet'}`}
        onClick={reset}
        disabled={busy}
        title={confirmReset ? 'Click again to put the workspace back to the demo seed' : 'Put the workspace back to the demo seed'}
      >
        <RotateCcw size={16} aria-hidden="true" />
        <span className="shell-btn-label">{confirmReset ? 'Confirm reset' : 'Reset'}</span>
      </button>
      {error && (
        <span className="shell-error" role="alert" title={error}>
          {error}
        </span>
      )}
    </div>
  );
}

class ScreenBoundary extends Component<{ label: string; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="shell-crash">
        <Empty title={`${this.props.label} stopped with an error`}>
          <p className="shell-crash-message mono">{error.message}</p>
          <p>If it happens again, reload the page.</p>
          <button type="button" className="btn btn-sm" onClick={() => this.setState({ error: null })}>
            Try again
          </button>
        </Empty>
      </div>
    );
  }
}

function Shell() {
  const { state, info, me } = useTower();
  const route = useRoute();
  const seen = useChannelSeen(route, state);
  const main = useRef<HTMLElement>(null);
  const current = ROUTES.find(entry => entry.id === route) ?? ROUTES[0];
  const Screen = current.screen;

  useEffect(() => {
    main.current?.scrollTo({ top: 0 });
    document.title = `${current.label} · Tower`;
  }, [current]);

  return (
    <div className="shell">
      <button type="button" className="btn btn-sm shell-skip" onClick={() => main.current?.focus()}>
        Skip to main content
      </button>
      <Rail route={route} counts={railCounts(state, me, seen)} />
      <header className="shell-bar">
        <div className="shell-bar-start">
          <span className="shell-workspace">{state.name}</span>
          <LiveStatus state={state} />
        </div>
        <div className="shell-bar-end">
          <AiMode info={info} />
          <ConnectionMode info={info} />
          {info.scenario && <TrafficControls />}
        </div>
      </header>
      <main ref={main} className="shell-main" tabIndex={-1}>
        <ScreenBoundary key={route} label={current.label}>
          <Screen />
        </ScreenBoundary>
      </main>
    </div>
  );
}

function ShellSkeleton({ client }: { client: TowerClient }) {
  const route = useRoute();
  const info = useClientInfo(client);
  return (
    <div className="shell">
      <Rail route={route} />
      <header className="shell-bar">
        <div className="shell-bar-start">
          <span className="shell-skel shell-skel-name" />
          <span className="shell-skel shell-skel-status" />
        </div>
      </header>
      <main className="shell-main" aria-busy="true">
        <div className="shell-skel-page">
          <p className="shell-loading" role="status">
            {loadingText(info)}
          </p>
          <span className="shell-skel shell-skel-title" />
          {Array.from({ length: SKELETON_ROWS }, (_, row) => (
            <span key={row} className="shell-skel shell-skel-row" />
          ))}
        </div>
      </main>
    </div>
  );
}

export function App({ client }: { client: TowerClient }) {
  const me = usePmId(client);
  const skeleton = <ShellSkeleton client={client} />;
  if (me === undefined) return skeleton;
  return (
    <TowerProvider client={client} me={me} fallback={skeleton}>
      <Shell />
    </TowerProvider>
  );
}
