import { useEffect, useId, useState, type CSSProperties, type ReactNode } from 'react';
import { Check, Copy } from 'lucide-react';
import type { Agent, AgentClient, ID, Person, Severity, WorkspaceState } from '../../../core/types';
import './kit.css';

export const CLIENT_LABEL: Record<AgentClient, string> = {
  'claude-code': 'Claude Code',
  cursor: 'Cursor',
  codex: 'Codex',
  other: 'Agent',
};

export function personById(state: WorkspaceState, id?: ID): Person | undefined {
  return id ? state.people.find(p => p.id === id) : undefined;
}

export function agentById(state: WorkspaceState, id?: ID): Agent | undefined {
  return id ? state.agents.find(a => a.id === id) : undefined;
}

export function actorName(state: WorkspaceState, id?: ID): string {
  const person = personById(state, id);
  if (person) return person.name;
  const agent = agentById(state, id);
  if (agent) return `${personById(state, agent.personId)?.name ?? 'Unknown'}'s agent`;
  return 'Tower';
}

export function areaLabel(state: WorkspaceState, id: ID): string {
  return state.areas.find(a => a.id === id)?.label ?? id;
}

export function Avatar({ person, size = 24 }: { person?: Person; size?: number }) {
  const initials = person ? person.name.split(' ').map(w => w[0]).slice(0, 2).join('') : '?';
  const style: CSSProperties & { '--hue': number } = { width: size, height: size, fontSize: Math.round(size * 0.42), '--hue': person?.hue ?? 250 };
  return (
    <span className="avatar" style={style} title={person?.name} aria-hidden="true">
      {initials}
    </span>
  );
}

export function ClientTag({ client }: { client: AgentClient }) {
  return <span className="client-tag">{CLIENT_LABEL[client]}</span>;
}

type Tone = 'critical' | 'warning' | 'clear' | 'info';

const SEVERITY_TONE: Record<Severity, Tone> = { critical: 'critical', warning: 'warning', advisory: 'info' };

const SEVERITY_LABEL: Record<Severity, string> = { critical: 'Same file', warning: 'Overlap', advisory: 'Shared area' };

export function Badge({ tone, children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className="badge" data-tone={tone}>
      {children}
    </span>
  );
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  return <Badge tone={SEVERITY_TONE[severity]}>{SEVERITY_LABEL[severity]}</Badge>;
}

function format(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 45) return 'now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

export function Ago({ at }: { at: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15000);
    return () => clearInterval(id);
  }, []);
  return (
    <time className="ago mono" dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString()}>
      {format(now - at)}
    </time>
  );
}

export function Section({ title, meta, actions, children, className }: { title: ReactNode; meta?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={className ? `section ${className}` : 'section'}>
      <header className="section-head">
        <h2>{title}</h2>
        {meta && <span className="meta">{meta}</span>}
        {actions && <div className="section-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <p className="empty-title">{title}</p>
      {children && <div className="empty-body">{children}</div>}
    </div>
  );
}

type CopyStatus = 'idle' | 'copied' | 'failed';

const COPY_LABEL: Record<CopyStatus, string> = { idle: 'Copy', copied: 'Copied', failed: 'Copy failed' };

const COPY_RESET_MS: Record<CopyStatus, number> = { idle: 0, copied: 1600, failed: 4000 };

export function CopyBlock({ code, label }: { code: string; label?: string }) {
  const [status, setStatus] = useState<CopyStatus>('idle');
  const labelId = useId();

  useEffect(() => {
    if (status === 'idle') return;
    const timer = setTimeout(() => setStatus('idle'), COPY_RESET_MS[status]);
    return () => clearTimeout(timer);
  }, [status]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setStatus('copied');
    } catch {
      setStatus('failed');
    }
  }

  return (
    <div className="copy-block">
      {label && (
        <span className="meta" id={labelId}>
          {label}
        </span>
      )}
      <pre>
        <code>{code}</code>
      </pre>
      <button
        type="button"
        className="btn btn-quiet btn-sm copy-btn"
        onClick={copy}
        aria-describedby={label ? labelId : undefined}
        title={status === 'failed' ? 'The browser blocked the clipboard. Select the text and copy it.' : undefined}
      >
        {status === 'copied' ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
        <span aria-live="polite">{COPY_LABEL[status]}</span>
      </button>
    </div>
  );
}

export function Path({ path }: { path: string }) {
  const cut = path.lastIndexOf('/');
  return (
    <span className="path mono" title={path}>
      {cut >= 0 && <span className="path-dir">{path.slice(0, cut + 1)}</span>}
      <span className="path-file">{path.slice(cut + 1)}</span>
    </span>
  );
}
