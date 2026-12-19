import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Action, ActionResult, ID, WorkspaceState } from '../../../core/types';

export interface ClientInfo {
  mode: 'live' | 'demo';
  ai: 'claude' | 'heuristic';
  gmail: 'imap' | 'connector' | 'webhook' | 'off';
  scenario: boolean;
  serverUrl?: string;
}

export interface TowerClient {
  info(): ClientInfo;
  start(): Promise<WorkspaceState>;
  subscribe(fn: (state: WorkspaceState) => void): () => void;
  onInfo(fn: (info: ClientInfo) => void): () => void;
  act(action: Action): Promise<ActionResult>;
}

interface TowerValue {
  state: WorkspaceState;
  info: ClientInfo;
  act: (action: Action) => Promise<ActionResult>;
  me: ID;
}

const TowerContext = createContext<TowerValue | null>(null);

export function TowerProvider({ client, me, fallback, children }: { client: TowerClient; me: ID; fallback: ReactNode; children: ReactNode }) {
  const [state, setState] = useState<WorkspaceState | null>(null);
  const [info, setInfo] = useState<ClientInfo>(client.info());

  useEffect(() => {
    let live = true;
    client.start().then(s => live && setState(s));
    const offState = client.subscribe(s => live && setState(s));
    const offInfo = client.onInfo(i => live && setInfo(i));
    return () => {
      live = false;
      offState();
      offInfo();
    };
  }, [client]);

  if (!state) return <>{fallback}</>;
  return <TowerContext.Provider value={{ state, info, act: a => client.act(a), me }}>{children}</TowerContext.Provider>;
}

export function useTower(): TowerValue {
  const value = useContext(TowerContext);
  if (!value) throw new Error('useTower outside TowerProvider');
  return value;
}
