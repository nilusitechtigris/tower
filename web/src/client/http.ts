import type { Action, ActionResult, WorkspaceState } from '../../../core/types';
import type { ClientInfo, TowerClient } from './tower';
import { isRecord } from './artifact';

export type Connection = 'connecting' | 'open' | 'reconnecting' | 'down' | 'locked';

export type ShellInfo = ClientInfo & { connection?: Connection; scenarioRunning?: boolean };

const RETRY_MS = [500, 1000, 2000, 4000, 8000];

const TOKEN_KEY = 'tower-token';

const STATE_LISTS = ['people', 'agents', 'areas', 'customers', 'emails', 'tasks', 'claims', 'conflicts', 'messages', 'memory', 'triage', 'activity'];

const AI_MODES: unknown[] = ['claude', 'heuristic'];

const GMAIL_MODES: unknown[] = ['imap', 'connector', 'webhook', 'off'];

function isEntityList(value: unknown): boolean {
  return Array.isArray(value) && value.every(entry => isRecord(entry) && typeof entry.id === 'string');
}

export function isWorkspaceState(value: unknown): value is WorkspaceState {
  if (!isRecord(value)) return false;
  if (typeof value.version !== 'number' || typeof value.name !== 'string' || typeof value.taskSeq !== 'number') return false;
  return STATE_LISTS.every(key => isEntityList(value[key]));
}

function isClientInfo(value: unknown): value is ClientInfo {
  if (!isRecord(value)) return false;
  if (value.mode !== 'live' && value.mode !== 'demo') return false;
  if (!AI_MODES.includes(value.ai) || !GMAIL_MODES.includes(value.gmail)) return false;
  return typeof value.scenario === 'boolean' && (value.serverUrl === undefined || typeof value.serverUrl === 'string');
}

function isActionResult(value: unknown): value is ActionResult {
  return isRecord(value) && typeof value.ok === 'boolean' && (value.error === undefined || typeof value.error === 'string');
}

function parse(data: unknown): unknown {
  if (typeof data !== 'string') return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

function wait(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function retryDelay(attempt: number): number {
  return RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)];
}

function sessionToken(write?: string): string | null {
  try {
    if (write) window.sessionStorage.setItem(TOKEN_KEY, write);
    return window.sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return write ?? null;
  }
}

function takeToken(): string | null {
  const url = new URL(window.location.href);
  const fromUrl = url.searchParams.get('token');
  if (!fromUrl) return sessionToken();
  url.searchParams.delete('token');
  window.history.replaceState(window.history.state, '', url);
  return sessionToken(fromUrl);
}

export class HttpClient implements TowerClient {
  private readonly base: string;
  private readonly token = takeToken();
  private current: ShellInfo = { mode: 'live', ai: 'heuristic', gmail: 'off', scenario: false, connection: 'connecting' };
  private state: WorkspaceState | null = null;
  private booting: Promise<WorkspaceState> | null = null;
  private streamAttempt = 0;
  private readonly stateListeners = new Set<(state: WorkspaceState) => void>();
  private readonly infoListeners = new Set<(info: ClientInfo) => void>();

  constructor(base = '') {
    this.base = base;
  }

  info(): ClientInfo {
    return this.current;
  }

  async start(): Promise<WorkspaceState> {
    this.booting ??= this.boot();
    const booted = await this.booting;
    return this.state ?? booted;
  }

  subscribe(fn: (state: WorkspaceState) => void): () => void {
    this.stateListeners.add(fn);
    return () => {
      this.stateListeners.delete(fn);
    };
  }

  onInfo(fn: (info: ClientInfo) => void): () => void {
    this.infoListeners.add(fn);
    return () => {
      this.infoListeners.delete(fn);
    };
  }

  async act(action: Action): Promise<ActionResult> {
    const res = await fetch(`${this.base}/api/act`, {
      method: 'POST',
      headers: this.headers({ 'content-type': 'application/json' }),
      body: JSON.stringify(action),
    }).catch(() => null);
    if (!res) return { ok: false, error: 'The Tower server did not answer. Check that it is running, then try again.' };
    if (res.status === 401) return { ok: false, error: 'The Tower server needs the workspace token. Reload Tower with ?token= and the token from data/token in the address.' };
    const body: unknown = await res.json().catch(() => null);
    if (isActionResult(body)) return body;
    return { ok: false, error: `The Tower server answered with status ${res.status}. Check the server log, then try again.` };
  }

  private async boot(): Promise<WorkspaceState> {
    for (let attempt = 0; ; attempt += 1) {
      const state = await this.load();
      if (state) {
        this.openStream();
        return state;
      }
      await wait(retryDelay(attempt));
    }
  }

  private async load(): Promise<WorkspaceState | null> {
    const [state, info] = await Promise.all([this.getJson('/api/state'), this.getJson('/api/info')]);
    if (state.status === 401) this.setConnection('locked');
    if (!isWorkspaceState(state.body)) {
      if (state.status !== 401) this.setConnection('down');
      return null;
    }
    if (isClientInfo(info.body)) this.receiveInfo(info.body);
    this.receiveState(state.body);
    return state.body;
  }

  private headers(extra: Record<string, string>): Record<string, string> {
    return this.token ? { ...extra, authorization: `Bearer ${this.token}` } : extra;
  }

  private async getJson(path: string): Promise<{ status: number; body: unknown }> {
    const res = await fetch(`${this.base}${path}`, { headers: this.headers({ accept: 'application/json' }) }).catch(() => null);
    if (!res?.ok) return { status: res?.status ?? 0, body: null };
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  private streamUrl(): string {
    const query = this.token ? `?token=${encodeURIComponent(this.token)}` : '';
    return `${this.base}/api/stream${query}`;
  }

  private openStream(): void {
    const stream = new EventSource(this.streamUrl());
    stream.addEventListener('open', () => {
      this.streamAttempt = 0;
      this.setConnection('open');
    });
    stream.addEventListener('state', event => {
      const state = parse(event.data);
      if (isWorkspaceState(state)) this.receiveState(state);
    });
    stream.addEventListener('info', event => {
      const info = parse(event.data);
      if (isClientInfo(info)) this.receiveInfo(info);
    });
    stream.addEventListener('error', () => {
      this.setConnection('reconnecting');
      if (stream.readyState !== EventSource.CLOSED) return;
      setTimeout(() => this.openStream(), retryDelay(this.streamAttempt));
      this.streamAttempt += 1;
    });
  }

  private receiveState(state: WorkspaceState): void {
    this.state = state;
    for (const fn of this.stateListeners) fn(state);
  }

  private receiveInfo(info: ClientInfo): void {
    this.current = { ...info, connection: this.current.connection };
    this.emitInfo();
  }

  private setConnection(connection: Connection): void {
    if (connection === this.current.connection) return;
    this.current = { ...this.current, connection };
    this.emitInfo();
  }

  private emitInfo(): void {
    for (const fn of this.infoListeners) fn(this.current);
  }
}
