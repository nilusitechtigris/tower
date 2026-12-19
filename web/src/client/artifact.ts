declare global {
  interface Window {
    claude?: { use?: (name: string) => Promise<unknown> };
  }
}

export type ArtifactErrorCode = 'unavailable' | 'not-granted' | 'rate-limited' | 'bad-response' | 'tool-failed';

export class ArtifactError extends Error {
  readonly code: ArtifactErrorCode;

  constructor(code: ArtifactErrorCode, message: string) {
    super(message);
    this.name = 'ArtifactError';
    this.code = code;
  }
}

export interface SampleApi {
  json(input: string): Promise<unknown>;
}

export interface GmailThreadSummary {
  id: string;
  subject: string;
  snippet: string;
  sender: string;
}

export interface GmailMessage {
  id?: string;
  sender: string;
  subject: string;
  plaintextBody: string;
  date: string;
}

export interface GmailApi {
  searchThreads(): Promise<GmailThreadSummary[]>;
  getThread(threadId: string): Promise<GmailMessage[]>;
}

type Method = (...args: unknown[]) => unknown;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasMethod<K extends string>(value: unknown, key: K): value is Record<K, Method> {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return false;
  return typeof Reflect.get(value, key) === 'function';
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (isRecord(error) && typeof error.message === 'string') return error.message;
  return String(error);
}

function toArtifactError(error: unknown, context: string): ArtifactError {
  const code = isRecord(error) ? error.code : undefined;
  if (code === 'not_granted') return new ArtifactError('not-granted', `${context} was not allowed in this view.`);
  if (code === 'rate_limited') return new ArtifactError('rate-limited', `${context} hit a rate limit. Wait a minute, then try again.`);
  return new ArtifactError('tool-failed', `${context} failed: ${messageOf(error)}`);
}

async function capability(name: string): Promise<unknown> {
  const runtime = typeof window === 'undefined' ? undefined : window.claude;
  if (!runtime || typeof runtime.use !== 'function') return null;
  try {
    return await runtime.use(name);
  } catch {
    return null;
  }
}

export async function getSample(): Promise<SampleApi | null> {
  const sample = await capability('sample');
  if (!hasMethod(sample, 'json')) return null;
  return {
    json: input =>
      Promise.resolve(sample.json(input)).catch((error: unknown) => {
        throw toArtifactError(error, 'Asking Claude');
      }),
  };
}

function listIn(payload: unknown, key: string): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) throw new ArtifactError('bad-response', `Gmail answered without a ${key} list.`);
  const list = payload[key];
  return Array.isArray(list) ? list : [];
}

function toThread(value: unknown): GmailThreadSummary | null {
  if (!isRecord(value) || typeof value.id !== 'string') return null;
  return { id: value.id, subject: text(value.subject), snippet: text(value.snippet), sender: text(value.sender) };
}

function toMessage(value: unknown): GmailMessage | null {
  if (!isRecord(value)) return null;
  return {
    id: typeof value.id === 'string' ? value.id : undefined,
    sender: text(value.sender),
    subject: text(value.subject),
    plaintextBody: text(value.plaintextBody),
    date: text(value.date),
  };
}

function present<T>(value: T | null): value is T {
  return value !== null;
}

export async function getGmail(): Promise<GmailApi | null> {
  const mcp = await capability('mcp');
  if (!hasMethod(mcp, 'callTool')) return null;

  const call = async (tool: string, input: Record<string, unknown>): Promise<unknown> => {
    const result = await Promise.resolve(mcp.callTool('Gmail', tool, input)).catch((error: unknown) => {
      throw toArtifactError(error, `Reading Gmail (${tool})`);
    });
    if (!isRecord(result)) throw new ArtifactError('bad-response', `Gmail ${tool} returned no result.`);
    return result.payload;
  };

  return {
    async searchThreads() {
      const payload = await call('search_threads', { query: 'in:inbox newer_than:14d', pageSize: 10, view: 'THREAD_VIEW_MINIMAL' });
      return listIn(payload, 'threads').map(toThread).filter(present);
    },
    async getThread(threadId) {
      const payload = await call('get_thread', { threadId, messageFormat: 'PLAIN_TEXT' });
      return listIn(payload, 'messages').map(toMessage).filter(present);
    },
  };
}
