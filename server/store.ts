import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSeedState } from '../core/seed';
import type { WorkspaceState } from '../core/types';

const PERSIST_DELAY_MS = 300;

export const projectRoot = fileURLToPath(new URL('..', import.meta.url));

export function dataDir(): string {
  const configured = process.env.TOWER_DATA_DIR?.trim();
  return configured ? resolve(configured) : join(projectRoot, 'data');
}

export function loadState(dir: string): WorkspaceState {
  const file = join(dir, 'tower.json');
  if (!existsSync(file)) return createSeedState();
  return JSON.parse(readFileSync(file, 'utf8'));
}

export interface Persister {
  save(state: WorkspaceState): void;
  flush(): void;
}

export function createPersister(dir: string): Persister {
  const file = join(dir, 'tower.json');
  const temp = `${file}.${process.pid}.tmp`;
  let pending: WorkspaceState | undefined;
  let timer: NodeJS.Timeout | undefined;

  function flush(): void {
    clearTimeout(timer);
    timer = undefined;
    if (!pending) return;
    mkdirSync(dir, { recursive: true });
    writeFileSync(temp, JSON.stringify(pending), { mode: 0o600 });
    renameSync(temp, file);
    pending = undefined;
  }

  function save(state: WorkspaceState): void {
    pending = state;
    timer ??= setTimeout(flush, PERSIST_DELAY_MS);
  }

  return { save, flush };
}

export interface WorkspaceToken {
  token: string;
  origin: string;
}

export function loadToken(dir: string): WorkspaceToken {
  const fromEnv = process.env.TOWER_TOKEN?.trim();
  if (fromEnv) return { token: fromEnv, origin: 'TOWER_TOKEN environment variable' };
  const file = join(dir, 'token');
  const stored = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  if (stored) return { token: stored, origin: file };
  mkdirSync(dir, { recursive: true });
  const token = randomBytes(32).toString('hex');
  writeFileSync(file, token, { mode: 0o600 });
  chmodSync(file, 0o600);
  return { token, origin: file };
}
