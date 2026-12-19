import type {
  ActivityType,
  Agent,
  AgentClient,
  AgentInbox,
  Claim,
  Conflict,
  ConflictKind,
  Customer,
  DispatchPick,
  Email,
  HookEvent,
  HookEventName,
  HookResponse,
  ID,
  InboundEmail,
  MemoryItem,
  MemoryKind,
  MemorySource,
  Message,
  MessageKind,
  Millis,
  Overlap,
  Person,
  Resolution,
  Task,
  TaskStatus,
  TowerEngineApi,
  TriageAsk,
  TriageContext,
  TriageDraft,
  TriagePlan,
  WorkspaceState,
} from './types';
import { areaForPath, areaHitCount, areasForPaths, areasForText, normalizePath } from './areas';
import { searchMemory } from './memory';
import { similarity, tokenize, truncate } from './text';

const MINUTE = 60_000;
const CLAIM_TTL = 15 * MINUTE;
const OFFLINE_AFTER = 30 * MINUTE;
const MAX_ACTIVITY = 300;
const MAX_MESSAGES = 500;
const TOWER: ID = 'tower';
const NEW_INTENT_BELOW = 0.2;
const SIMILAR_INTENT = 0.3;
const TASK_LINK = 0.25;
const CLAIM_OVERLAP = 0.2;
const TASK_OVERLAP = 0.3;
const TASK_MERGE = 0.35;
const MAX_ASKS = 4;

const CLIENT_LABEL: Record<AgentClient, string> = {
  'claude-code': 'Claude Code',
  cursor: 'Cursor',
  codex: 'Codex',
  other: 'agent',
};

const KIND_LABEL: Record<ConflictKind, string> = {
  'same-file': 'same file',
  'same-task': 'same task',
  'similar-intent': 'similar intent',
};

interface Verdict {
  blocks: string[];
  warns: string[];
  explained: Set<ID>;
}

interface MessageInput {
  fromId: ID;
  toId?: ID;
  text: string;
  kind?: MessageKind;
  refs?: ID[];
}

export class TowerEngine implements TowerEngineApi {
  private current: WorkspaceState;
  private readonly listeners = new Set<(state: WorkspaceState) => void>();
  private readonly now: () => number;

  constructor(state: WorkspaceState, now: () => number = Date.now) {
    this.current = state;
    this.now = now;
  }

  get state(): WorkspaceState {
    return this.current;
  }

  subscribe(fn: (state: WorkspaceState) => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  hook(event: HookEvent): HookResponse {
    const at = event.at ?? this.now();
    const d = this.begin();
    const person = ensurePerson(d, event.person);
    const agent = touchAgent(d, person, event, at);
    const files = unique((event.files ?? []).map(normalizePath).filter(Boolean));
    const verdict: Verdict = { blocks: [], warns: [], explained: new Set() };
    switch (event.event) {
      case 'session_start':
        log(d, at, 'session', agent.id, `${agentLabel(d, agent.id)} started a session${event.repo ? ` in ${event.repo}` : ''}`, [agent.id]);
        break;
      case 'prompt':
        onPrompt(d, agent, event.prompt ?? '', at);
        break;
      case 'pre_edit':
        onPreEdit(d, agent, files, at, verdict);
        break;
      case 'post_edit':
        onPostEdit(d, agent, files, at);
        break;
      case 'stop':
        log(d, at, 'stop', agent.id, `${agentLabel(d, agent.id)} is idle`, [agent.id]);
        break;
    }
    const response = respond(d, agent, event.event, verdict);
    this.commit(d);
    return response;
  }

  ingestEmail(input: InboundEmail): Email {
    const duplicate = input.messageId ? this.current.emails.find(e => e.messageId === input.messageId) : undefined;
    if (duplicate) return duplicate;
    const at = this.now();
    const d = this.begin();
    const sender = parseSender(input.from);
    const customer = ensureCustomer(d, sender.domain);
    const email: Email = {
      id: newId('email'),
      messageId: input.messageId,
      from: sender.address,
      fromName: input.fromName?.trim() || sender.name || sender.address,
      to: input.to ?? '',
      subject: input.subject.trim() || 'No subject',
      body: input.body,
      receivedAt: input.receivedAt ?? at,
      source: input.source,
      customerId: customer?.id,
      status: 'new',
    };
    d.emails = [...d.emails, email];
    log(d, at, 'email', customer?.id ?? TOWER, `Email from ${email.fromName}${customer ? ` at ${customer.name}` : ''}: ${email.subject}`, [email.id]);
    this.commit(d);
    return email;
  }

  triageContext(emailId: ID): TriageContext {
    const s = this.current;
    const email = requireItem(s.emails, emailId, 'email');
    return {
      email,
      customer: s.customers.find(c => c.id === email.customerId),
      people: s.people.map(p => ({
        id: p.id,
        handle: p.handle,
        name: p.name,
        role: p.role,
        areas: knownAreas(s, p.id),
        activeTasks: openTasksOf(s, p.id).length,
        workingOn: s.claims.filter(c => c.personId === p.id && c.status === 'active').map(c => doingLabel(s, c)),
      })),
      areas: s.areas,
      openTasks: s.tasks
        .filter(t => t.status !== 'done')
        .map(t => ({ id: t.id, key: t.key, title: t.title, areas: t.areas, assigneeId: t.assigneeId, status: t.status })),
      activeClaims: s.claims
        .filter(c => c.status === 'active')
        .map(c => ({ id: c.id, personId: c.personId, intent: c.intent, files: c.files, areas: c.areas })),
      memory: searchMemory(s, `${email.subject} ${email.body}`, 8).map(h => ({ id: h.item.id, kind: h.item.kind, text: h.item.text })),
    };
  }

  triageHeuristic(emailId: ID): TriagePlan {
    const email = requireItem(this.current.emails, emailId, 'email');
    return this.applyTriage(emailId, heuristicDraft(this.current, email, this.now()));
  }

  applyTriage(emailId: ID, draft: TriageDraft): TriagePlan {
    const at = this.now();
    const d = this.begin();
    const email = requireItem(d.emails, emailId, 'email');
    const areaIds = new Set(d.areas.map(a => a.id));
    const personIds = new Set(d.people.map(p => p.id));
    const memoryIds = new Set(d.memory.map(m => m.id));
    const asks: TriageAsk[] = draft.asks.map(ask => {
      const base = {
        title: ask.title.trim(),
        brief: ask.brief.trim(),
        acceptance: ask.acceptance.map(line => line.trim()).filter(Boolean),
        areas: unique(ask.areas.filter(id => areaIds.has(id))),
        suggestedAssigneeId: ask.suggestedAssigneeId && personIds.has(ask.suggestedAssigneeId) ? ask.suggestedAssigneeId : undefined,
        why: ask.why.trim(),
      };
      return { ...base, ...overlapsFor(d, base) };
    });
    const plan: TriagePlan = {
      id: newId('triage'),
      emailId,
      summary: draft.summary.trim(),
      intent: draft.intent,
      urgency: draft.urgency,
      asks,
      memoryIds: unique(draft.memoryIds.filter(id => memoryIds.has(id))),
      engine: draft.engine,
      model: draft.model,
      createdAt: at,
    };
    d.triage = [...d.triage.filter(p => p.emailId !== emailId), plan];
    d.emails = replaceItem(d.emails, { ...email, status: 'triaged', triageId: plan.id });
    log(d, at, 'triage', TOWER, `Triaged "${email.subject}" into ${plural(asks.length, 'ask')}`, [email.id, plan.id]);
    this.commit(d);
    return plan;
  }

  dispatch(triageId: ID, picks: DispatchPick[], byId: ID): Task[] {
    const at = this.now();
    const d = this.begin();
    const plan = requireItem(d.triage, triageId, 'triage plan');
    const email = requireItem(d.emails, plan.emailId, 'email');
    const from = d.customers.find(c => c.id === email.customerId)?.name ?? email.fromName;
    const tasks: Task[] = [];
    for (const pick of picks) {
      const ask = plan.asks[pick.askIndex];
      if (!ask || pick.skip) continue;
      const target = pick.mergeIntoTaskId ? d.tasks.find(t => t.id === pick.mergeIntoTaskId) : undefined;
      const task = target ? mergeAsk(d, target, ask, email, from, pick.assigneeId, at) : createTask(d, ask, email, pick.assigneeId ?? ask.suggestedAssigneeId, at);
      tasks.push(task);
      if (!task.assigneeId) continue;
      addMessage(d, at, {
        fromId: byId,
        toId: task.assigneeId,
        kind: 'dispatch',
        text: `${task.key} from ${from}: ${ask.title}. ${firstSentence(ask.brief)}`,
        refs: [task.id, email.id],
      });
    }
    d.emails = replaceItem(d.emails, { ...email, status: 'dispatched' });
    const keys = unique(tasks.map(t => t.key));
    log(d, at, 'dispatch', byId, `${actorLabel(d, byId)} dispatched ${keys.length ? joinAnd(keys) : 'nothing'} from "${email.subject}"`, [email.id, ...tasks.map(t => t.id)]);
    this.commit(d);
    return tasks;
  }

  postMessage(input: MessageInput): Message {
    const text = input.text.trim();
    if (!text) throw new Error('The message is empty. Write something before you send it.');
    const at = this.now();
    const d = this.begin();
    const message = addMessage(d, at, { ...input, text });
    const to = input.toId ? ` to ${actorLabel(d, input.toId)}` : ' to everyone';
    log(d, at, 'message', input.fromId, `${actorLabel(d, input.fromId)}${to}: ${truncate(text, 100)}`, [message.id]);
    this.commit(d);
    return message;
  }

  remember(input: { text: string; kind: MemoryKind; authorId: ID; source?: MemorySource; areas?: ID[] }): MemoryItem {
    const text = input.text.trim();
    if (!text) throw new Error('The memory is empty. Write what the team should remember.');
    const at = this.now();
    const d = this.begin();
    const known = new Set(d.areas.map(a => a.id));
    const given = unique((input.areas ?? []).filter(id => known.has(id)));
    const item: MemoryItem = {
      id: newId('mem'),
      text,
      kind: input.kind,
      authorId: input.authorId,
      source: input.source ?? { type: d.agents.some(a => a.id === input.authorId) ? 'agent' : 'person', id: input.authorId },
      areas: given.length ? given : areasForText(d.areas, text).slice(0, 3),
      entities: mentionedEntities(d, text),
      createdAt: at,
    };
    d.memory = [...d.memory, item];
    log(d, at, 'memory', input.authorId, `${actorLabel(d, input.authorId)} remembered: ${truncate(text, 100)}`, [item.id]);
    this.commit(d);
    return item;
  }

  resolveConflict(conflictId: ID, resolution: Resolution, byId: ID, note?: string): Conflict {
    const conflict = requireItem(this.current.conflicts, conflictId, 'conflict');
    if (conflict.status === 'resolved') return conflict;
    const at = this.now();
    const d = this.begin();
    const resolved: Conflict = { ...conflict, status: 'resolved', resolution, resolvedBy: byId, note: note?.trim() || undefined, updatedAt: at };
    d.conflicts = replaceItem(d.conflicts, resolved);
    const newcomer = d.claims.find(c => c.id === conflict.claimIds[0]);
    const holder = d.claims.find(c => c.id === conflict.claimIds[1]);
    if (resolution === 'handoff' && holder) handOff(d, conflict, holder, newcomer, byId, at);
    if (resolution === 'merge') mergeClaims(d, conflict, holder, newcomer, byId, at);
    if (resolution === 'hold' && holder && newcomer) {
      addMessage(d, at, {
        fromId: byId,
        toId: newcomer.personId,
        kind: 'system',
        text: `Hold: wait until ${holderLabel(d, holder)} is done with ${conflictSubject(d, conflict)} before you continue.`,
        refs: [conflict.id],
      });
    }
    log(d, at, 'resolve', byId, `${actorLabel(d, byId)} resolved the ${KIND_LABEL[conflict.kind]} conflict with ${resolution}`, [conflict.id, ...conflict.agentIds]);
    this.commit(d);
    return resolved;
  }

  updateTask(taskId: ID, patch: { status?: TaskStatus; assigneeId?: ID }): Task {
    const task = requireItem(this.current.tasks, taskId, 'task');
    const status = patch.status ?? task.status;
    const assigneeId = patch.assigneeId ?? task.assigneeId;
    if (status === task.status && assigneeId === task.assigneeId) return task;
    const at = this.now();
    const d = this.begin();
    const next: Task = { ...task, status, assigneeId, updatedAt: at };
    d.tasks = replaceItem(d.tasks, next);
    const changes = [
      status !== task.status ? `moved to ${status}` : '',
      assigneeId !== task.assigneeId ? `assigned to ${actorLabel(d, assigneeId ?? TOWER)}` : '',
    ].filter(Boolean);
    log(d, at, 'task', TOWER, `${task.key} ${changes.join(' and ')}`, [task.id]);
    this.commit(d);
    return next;
  }

  inbox(handle: string): AgentInbox {
    const s = this.current;
    const person = findPerson(s, handle);
    if (!person) throw new Error(`No person with handle ${handle}. Check the handle in .tower.json.`);
    return {
      person,
      tasks: s.tasks.filter(t => t.assigneeId === person.id && t.status !== 'done'),
      messages: unreadFor(s, person.id),
      traffic: this.traffic(person.handle),
    };
  }

  traffic(forHandle?: string): string {
    const s = this.current;
    const at = this.now();
    const me = forHandle ? findPerson(s, forHandle) : undefined;
    const claims = s.claims.filter(c => c.status === 'active');
    const conflicts = s.conflicts.filter(c => c.status === 'open');
    const lines = [`${plural(claims.length, 'active claim')}, ${plural(conflicts.length, 'open conflict')}.`];
    for (const claim of claims) {
      const agent = s.agents.find(a => a.id === claim.agentId);
      const who = me && claim.personId === me.id ? 'You' : personOf(s, claim.personId)?.name ?? 'Unknown';
      const client = agent ? CLIENT_LABEL[agent.client] : 'agent';
      const where = claim.areas.length ? ` in ${joinAnd(claim.areas.map(id => areaName(s, id)))}` : '';
      const files = claim.files.length ? `, ${plural(claim.files.length, 'file')}: ${listFiles(claim.files)}` : '';
      lines.push(`${who} (${client})${where}: ${doingLabel(s, claim)}${files}, last activity ${ago(at - claim.lastActivity)}.`);
    }
    for (const conflict of conflicts) lines.push(`Conflict, ${KIND_LABEL[conflict.kind]}: ${conflict.reason}`);
    return lines.join('\n');
  }

  tick(): void {
    const at = this.now();
    const d = this.begin();
    const expired = d.claims.filter(c => c.status === 'active' && at - c.lastActivity >= CLAIM_TTL);
    for (const claim of expired) releaseClaim(d, claim, at, `${agentLabel(d, claim.agentId)} released its claim after 15 minutes without activity`);
    const orphaned = d.conflicts.filter(c => c.status === 'open' && c.claimIds.some(id => d.claims.find(cl => cl.id === id)?.status !== 'active'));
    for (const conflict of orphaned) autoResolve(d, conflict, at);
    const offline = new Set(d.agents.filter(a => a.status !== 'offline' && at - a.lastSeen >= OFFLINE_AFTER).map(a => a.id));
    if (offline.size) d.agents = d.agents.map(a => (offline.has(a.id) ? { ...a, status: 'offline' } : a));
    if (!expired.length && !orphaned.length && !offline.size) return;
    this.commit(d);
  }

  replace(state: WorkspaceState): void {
    this.current = { ...state, version: Math.max(state.version, this.current.version + 1) };
    this.notify();
  }

  private begin(): WorkspaceState {
    return { ...this.current };
  }

  private commit(d: WorkspaceState): void {
    if (d.activity.length > MAX_ACTIVITY) d.activity = d.activity.slice(-MAX_ACTIVITY);
    if (d.messages.length > MAX_MESSAGES) d.messages = d.messages.slice(-MAX_MESSAGES);
    d.version = this.current.version + 1;
    this.current = d;
    this.notify();
  }

  private notify(): void {
    for (const fn of this.listeners) fn(this.current);
  }
}

function onPrompt(d: WorkspaceState, agent: Agent, prompt: string, at: Millis): void {
  const existing = activeClaimOf(d, agent.id);
  const intent = truncate(prompt, 240);
  if (!intent) {
    if (existing) updateClaim(d, existing, { lastActivity: at });
    return;
  }
  const substantive = tokenize(prompt).length >= 3;
  const textAreas = areasForText(d.areas, prompt);
  let claim = existing;
  if (claim && substantive && claim.files.length > 0 && similarity(claim.intent, prompt) < NEW_INTENT_BELOW) {
    releaseClaim(d, claim, at, `${agentLabel(d, agent.id)} moved on from "${truncate(claim.intent, 60)}"`);
    claim = undefined;
  }
  if (!claim) claim = addClaim(d, agent, intent, textAreas, at);
  else if (substantive) claim = updateClaim(d, claim, { intent, areas: unique([...areasForPaths(d.areas, claim.files), ...textAreas]), lastActivity: at });
  else claim = updateClaim(d, claim, { lastActivity: at });
  const task = matchTask(d, agent.personId, prompt, claim.areas);
  if (task && claim.taskId !== task.id) claim = updateClaim(d, claim, { taskId: task.id });
  log(d, at, 'prompt', agent.id, `${agentLabel(d, agent.id)}: ${truncate(intent, 120)}`, [agent.id, claim.id]);
  if (task?.status !== 'queued') return;
  d.tasks = replaceItem(d.tasks, { ...task, status: 'active', updatedAt: at });
  log(d, at, 'task', agent.id, `${task.key} is active, ${agentLabel(d, agent.id)} picked it up`, [task.id, agent.id]);
}

function onPreEdit(d: WorkspaceState, agent: Agent, files: string[], at: Millis, verdict: Verdict): void {
  const existing = activeClaimOf(d, agent.id);
  let claim = existing ? updateClaim(d, existing, { lastActivity: at }) : undefined;
  const fileAreas = areasForPaths(d.areas, files);
  for (const other of liveClaims(d, at).filter(c => c.agentId !== agent.id)) {
    const shared = files.filter(f => other.files.includes(f));
    if (shared.length) {
      if (claim && pairAgreed(d, claim.id, other.id)) {
        verdict.warns.push(`${holderLabel(d, other)} also works on ${listFiles(shared)}. You agreed to share it, so coordinate with ${firstName(personOf(d, other.personId))} in the channel.`);
        continue;
      }
      verdict.blocks.push(blockReason(d, agent, other, shared, at));
      claim ??= addClaim(d, agent, `Editing ${listFiles(files)}`, fileAreas, at);
      const conflict = openConflict(d, claim, other, 'same-file', shared, areaForPath(d.areas, shared[0]), at);
      if (conflict) verdict.explained.add(conflict.id);
      continue;
    }
    if (!claim || hasOpenConflict(d, claim.id, other.id)) continue;
    if (claim.taskId && claim.taskId === other.taskId) {
      verdict.warns.push(`${holderLabel(d, other)} works on the same task, ${doingLabel(d, other)}. Coordinate with ${firstName(personOf(d, other.personId))} before you edit.`);
      continue;
    }
    const sharedAreas = unique([...claim.areas, ...fileAreas]).filter(a => other.areas.includes(a));
    if (sharedAreas.length && similarity(claim.intent, other.intent) >= SIMILAR_INTENT) {
      verdict.warns.push(`${holderLabel(d, other)} works on similar intent in ${areaName(d, sharedAreas[0])}: ${doingLabel(d, other)}. Coordinate with ${firstName(personOf(d, other.personId))} before you edit.`);
    }
  }
  if (verdict.blocks.length) log(d, at, 'conflict', agent.id, `Tower stopped ${agentLabel(d, agent.id)} before it edited ${listFiles(files)}`, [agent.id]);
}

function onPostEdit(d: WorkspaceState, agent: Agent, files: string[], at: Millis): void {
  const base = activeClaimOf(d, agent.id) ?? addClaim(d, agent, `Editing ${listFiles(files) || 'files'}`, [], at);
  const claim = updateClaim(d, base, {
    files: unique([...base.files, ...files]),
    areas: unique([...base.areas, ...areasForPaths(d.areas, files)]),
    lastActivity: at,
  });
  if (!files.length) return;
  log(d, at, 'edit', agent.id, `${agentLabel(d, agent.id)} edited ${listFiles(files)}`, [agent.id, claim.id]);
  for (const other of liveClaims(d, at).filter(c => c.agentId !== agent.id)) {
    const sharedFiles = claim.files.filter(f => other.files.includes(f));
    const sharedAreas = claim.areas.filter(a => other.areas.includes(a));
    if (sharedFiles.length) openConflict(d, claim, other, 'same-file', sharedFiles, areaForPath(d.areas, sharedFiles[0]), at);
    else if (claim.taskId && claim.taskId === other.taskId) openConflict(d, claim, other, 'same-task', [], sharedAreas[0], at);
    else if (sharedAreas.length && similarity(claim.intent, other.intent) >= SIMILAR_INTENT) openConflict(d, claim, other, 'similar-intent', [], sharedAreas[0], at);
  }
}

function respond(d: WorkspaceState, agent: Agent, event: HookEventName, verdict: Verdict): HookResponse {
  const lines: string[] = [];
  for (const block of verdict.blocks) lines.push(`Tower: stop. ${block}`);
  for (const warn of verdict.warns) lines.push(`Tower: caution. ${warn}`);
  const conflicts = d.conflicts.filter(c => c.status === 'open' && c.agentIds.includes(agent.id));
  for (const conflict of conflicts) {
    if (!verdict.explained.has(conflict.id)) lines.push(`Tower: open conflict. ${conflictForAgent(d, conflict, agent.id)}`);
  }
  if (event === 'session_start' || event === 'prompt') {
    for (const task of openTasksOf(d, agent.personId)) {
      lines.push(`Tower: ${task.key} is assigned to you (${task.status}): ${task.title}`);
      if (task.acceptance.length) lines.push(`  Acceptance: ${task.acceptance.join('; ')}`);
    }
  }
  const unread = unreadFor(d, agent.personId).filter(m => m.fromId !== agent.id);
  for (const message of unread) lines.push(`Tower: message from ${actorLabel(d, message.fromId)}: ${message.text}`);
  if (unread.length) {
    const ids = new Set(unread.map(m => m.id));
    d.messages = d.messages.map(m => (ids.has(m.id) ? { ...m, readBy: unique([...m.readBy, agent.personId, agent.id]) } : m));
  }
  const decision = verdict.blocks.length ? 'block' : conflicts.length || verdict.warns.length ? 'warn' : 'allow';
  const reason = verdict.blocks[0] ?? verdict.warns[0] ?? (conflicts[0] ? conflictForAgent(d, conflicts[0], agent.id) : undefined);
  return { decision, context: lines.join('\n'), reason, conflicts };
}

function openConflict(d: WorkspaceState, claim: Claim, other: Claim, kind: ConflictKind, files: string[], areaId: ID | undefined, at: Millis): Conflict | undefined {
  const reason = conflictReason(d, kind, claim, other, files, areaId);
  const existing = d.conflicts.find(c => c.status === 'open' && c.kind === kind && samePair(c.claimIds, claim.id, other.id));
  if (existing) {
    const refreshed: Conflict = { ...existing, files: unique([...existing.files, ...files]), areaId: existing.areaId ?? areaId, reason, updatedAt: at };
    d.conflicts = replaceItem(d.conflicts, refreshed);
    return refreshed;
  }
  if (isSuppressed(d, claim.id, other.id, kind)) return undefined;
  const conflict: Conflict = {
    id: newId('conflict'),
    kind,
    severity: kind === 'same-file' ? 'critical' : 'warning',
    claimIds: [claim.id, other.id],
    agentIds: [claim.agentId, other.agentId],
    areaId,
    files,
    reason,
    detectedAt: at,
    updatedAt: at,
    status: 'open',
  };
  d.conflicts = [...d.conflicts, conflict];
  log(d, at, 'conflict', claim.agentId, reason, [conflict.id, claim.agentId, other.agentId]);
  addMessage(d, at, { fromId: TOWER, kind: 'alert', text: reason, refs: [conflict.id] });
  return conflict;
}

function conflictReason(d: WorkspaceState, kind: ConflictKind, claim: Claim, other: Claim, files: string[], areaId: ID | undefined): string {
  const both = `${agentLabel(d, claim.agentId)} and ${agentLabel(d, other.agentId)}`;
  if (kind === 'same-file') return `${both} both need ${listFiles(files)}.`;
  if (kind === 'same-task') return `${both} both work on ${doingLabel(d, other)}.`;
  const where = areaId ? ` in ${areaName(d, areaId)}` : '';
  return `${both} have similar work${where}: "${truncate(claim.intent, 60)}" and "${truncate(other.intent, 60)}".`;
}

function conflictForAgent(d: WorkspaceState, conflict: Conflict, agentId: ID): string {
  const mine = conflict.agentIds[0] === agentId ? 0 : 1;
  const other = d.claims.find(c => c.id === conflict.claimIds[mine === 0 ? 1 : 0]);
  const name = other ? holderLabel(d, other) : agentLabel(d, conflict.agentIds[mine === 0 ? 1 : 0]);
  const what = conflict.kind === 'same-file' ? `Same file ${listFiles(conflict.files)}` : conflict.kind === 'same-task' ? 'Same task' : `Similar work${conflict.areaId ? ` in ${areaName(d, conflict.areaId)}` : ''}`;
  const doing = other ? `, who is on ${doingLabel(d, other)}` : '';
  const first = firstName(personOf(d, other?.personId));
  return `${what} with ${name}${doing}. Coordinate before you continue: message ${first} with the tower_send tool or ask your human.`;
}

function blockReason(d: WorkspaceState, agent: Agent, holder: Claim, files: string[], at: Millis): string {
  const verb = files.length === 1 ? 'is' : 'are';
  const subject = files.length === 1 ? 'it' : 'them';
  const tail = `last activity ${ago(at - holder.lastActivity)}`;
  if (holder.personId === agent.personId) {
    return `${listFiles(files)} ${verb} held by your other agent (${clientOf(d, holder.agentId)}), working on ${doingLabel(d, holder)}, ${tail}. Do not edit ${subject} here. Ask your human which session should own ${subject}.`;
  }
  const first = firstName(personOf(d, holder.personId));
  return `${listFiles(files)} ${verb} held by ${holderLabel(d, holder)}, working on ${doingLabel(d, holder)}, ${tail}. Do not edit ${subject} now. Message ${first} with the tower_send tool to coordinate, or ask your human.`;
}

function handOff(d: WorkspaceState, conflict: Conflict, holder: Claim, newcomer: Claim | undefined, byId: ID, at: Millis): void {
  const files = unique([...conflict.files, ...(newcomer ? holder.files.filter(f => newcomer.files.includes(f)) : [])]);
  const remaining = holder.files.filter(f => !files.includes(f));
  updateClaim(d, holder, {
    files: remaining,
    areas: unique([...areasForPaths(d.areas, remaining), ...areasForText(d.areas, holder.intent)]),
    taskId: conflict.kind === 'same-task' ? undefined : holder.taskId,
  });
  const subject = conflictSubject(d, conflict);
  const holderName = personOf(d, holder.personId)?.name ?? 'The other agent';
  if (newcomer) {
    addMessage(d, at, {
      fromId: byId,
      toId: newcomer.personId,
      kind: 'handoff',
      text: `${holderName} handed off ${subject} to you. Go ahead.`,
      refs: [conflict.id, holder.id, newcomer.id],
    });
  }
  const newcomerName = newcomer ? personOf(d, newcomer.personId)?.name ?? 'the other agent' : 'the other agent';
  addMessage(d, at, {
    fromId: byId,
    toId: holder.personId,
    kind: 'handoff',
    text: `You handed off ${subject} to ${newcomerName}. Do not edit it again; message ${firstName(personOf(d, newcomer?.personId))} with the tower_send tool if you need a change there.`,
    refs: [conflict.id, holder.id],
  });
}

function mergeClaims(d: WorkspaceState, conflict: Conflict, holder: Claim | undefined, newcomer: Claim | undefined, byId: ID, at: Millis): void {
  const taskId = holder?.taskId ?? newcomer?.taskId;
  if (taskId && holder) updateClaim(d, holder, { taskId });
  if (taskId && newcomer) updateClaim(d, newcomer, { taskId });
  if (!newcomer) return;
  const task = d.tasks.find(t => t.id === taskId);
  const partner = holder ? holderLabel(d, holder) : 'the other agent';
  addMessage(d, at, {
    fromId: byId,
    toId: newcomer.personId,
    kind: 'system',
    text: `Merged with ${partner}${task ? ` on ${task.key}` : ''}. Split ${conflictSubject(d, conflict)} in the channel before you edit.`,
    refs: [conflict.id, ...(task ? [task.id] : [])],
  });
}

function conflictSubject(d: WorkspaceState, conflict: Conflict): string {
  if (conflict.files.length) return listFiles(conflict.files);
  const claim = d.claims.find(c => c.id === conflict.claimIds[1]);
  const task = claim?.taskId ? d.tasks.find(t => t.id === claim.taskId) : undefined;
  if (task) return task.key;
  return conflict.areaId ? `the ${areaName(d, conflict.areaId)} work` : 'the shared work';
}

function releaseClaim(d: WorkspaceState, claim: Claim, at: Millis, text: string): void {
  updateClaim(d, claim, { status: 'released' });
  for (const conflict of d.conflicts.filter(c => c.status === 'open' && c.claimIds.includes(claim.id))) autoResolve(d, conflict, at);
  log(d, at, 'claim', claim.agentId, text, [claim.id]);
}

function autoResolve(d: WorkspaceState, conflict: Conflict, at: Millis): void {
  d.conflicts = replaceItem(d.conflicts, { ...conflict, status: 'resolved', resolvedBy: TOWER, note: 'Claim released', updatedAt: at });
}

function isSuppressed(d: WorkspaceState, a: ID, b: ID, kind: ConflictKind): boolean {
  return d.conflicts.some(c => c.status === 'resolved' && samePair(c.claimIds, a, b) && !(c.resolution === 'handoff' && kind === 'same-file'));
}

function pairAgreed(d: WorkspaceState, a: ID, b: ID): boolean {
  return d.conflicts.some(c => c.status === 'resolved' && samePair(c.claimIds, a, b) && (c.resolution === 'merge' || c.resolution === 'dismiss'));
}

function hasOpenConflict(d: WorkspaceState, a: ID, b: ID): boolean {
  return d.conflicts.some(c => c.status === 'open' && samePair(c.claimIds, a, b));
}

function samePair(ids: [ID, ID], a: ID, b: ID): boolean {
  return (ids[0] === a && ids[1] === b) || (ids[0] === b && ids[1] === a);
}

function matchTask(d: WorkspaceState, personId: ID, prompt: string, areas: ID[]): Task | undefined {
  const open = openTasksOf(d, personId);
  const byKey = open.find(t => mentions(prompt, t.key));
  if (byKey) return byKey;
  return open
    .filter(t => t.areas.some(a => areas.includes(a)))
    .map(task => ({ task, score: similarity(task.title, prompt) }))
    .filter(entry => entry.score >= TASK_LINK)
    .sort((a, b) => b.score - a.score)[0]?.task;
}

function touchAgent(d: WorkspaceState, person: Person, event: HookEvent, at: Millis): Agent {
  const existing = d.agents.find(a => a.client === event.client && a.sessionId === event.sessionId);
  const status = event.event === 'stop' ? 'idle' : 'working';
  if (existing) {
    const next: Agent = { ...existing, status, lastSeen: at, repo: event.repo ?? existing.repo, simulated: event.simulated === true };
    d.agents = replaceItem(d.agents, next);
    return next;
  }
  const agent: Agent = {
    id: newId('agent'),
    personId: person.id,
    client: event.client,
    sessionId: event.sessionId,
    repo: event.repo,
    status,
    firstSeen: at,
    lastSeen: at,
    simulated: event.simulated === true,
  };
  d.agents = [...d.agents, agent];
  return agent;
}

function ensurePerson(d: WorkspaceState, raw: string): Person {
  const found = findPerson(d, raw);
  if (found) return found;
  const handle = handleOf(raw).replace(/\s+/g, '.') || 'unknown';
  const person: Person = { id: newId('person'), handle, name: nameFromHandle(handle), role: 'dev', hue: hueFor(handle) };
  d.people = [...d.people, person];
  return person;
}

function findPerson(s: WorkspaceState, raw: string): Person | undefined {
  const handle = handleOf(raw);
  const full = raw.trim().toLowerCase();
  return s.people.find(p => p.handle.toLowerCase() === handle) ?? s.people.find(p => p.name.toLowerCase() === full);
}

function handleOf(raw: string): string {
  const handle = raw.trim().replace(/^@/, '').toLowerCase();
  return handle.includes('@') ? handle.split('@')[0] : handle;
}

function nameFromHandle(handle: string): string {
  return handle
    .split(/[._\-\s]+/)
    .filter(Boolean)
    .map(capitalize)
    .join(' ');
}

function hueFor(text: string): number {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) % 360;
  return hash;
}

function parseSender(from: string): { address: string; name: string; domain: string } {
  const match = from.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  const address = (match ? match[2] : from).trim().toLowerCase();
  const name = match ? match[1].trim() : '';
  const at = address.lastIndexOf('@');
  return { address, name, domain: at >= 0 ? address.slice(at + 1) : '' };
}

function ensureCustomer(d: WorkspaceState, domain: string): Customer | undefined {
  if (!domain) return undefined;
  const found = d.customers.find(c => {
    const known = c.domain.toLowerCase();
    return known === domain || domain.endsWith(`.${known}`);
  });
  if (found) return found;
  const customer: Customer = { id: newId('customer'), name: nameFromDomain(domain), domain };
  d.customers = [...d.customers, customer];
  return customer;
}

function nameFromDomain(domain: string): string {
  const labels = domain.split('.').filter(label => !['www', 'mail', 'email', 'support', 'info', 'mx'].includes(label));
  const core = labels.length > 1 ? labels[labels.length - 2] : (labels[0] ?? domain);
  return nameFromHandle(core);
}

function mentionedEntities(d: WorkspaceState, text: string): ID[] {
  return unique([
    ...d.people.filter(p => mentions(text, p.handle) || mentions(text, firstName(p))).map(p => p.id),
    ...d.tasks.filter(t => mentions(text, t.key)).map(t => t.id),
    ...d.customers.filter(c => mentions(text, c.name)).map(c => c.id),
  ]);
}

function createTask(d: WorkspaceState, ask: TriageAsk, email: Email, assigneeId: ID | undefined, at: Millis): Task {
  const task: Task = {
    id: newId('task'),
    key: `TWR-${d.taskSeq + 1}`,
    title: ask.title,
    brief: ask.brief,
    acceptance: ask.acceptance,
    status: 'queued',
    assigneeId,
    areas: ask.areas,
    emailId: email.id,
    customerId: email.customerId,
    createdAt: at,
    updatedAt: at,
  };
  d.taskSeq += 1;
  d.tasks = [...d.tasks, task];
  return task;
}

function mergeAsk(d: WorkspaceState, task: Task, ask: TriageAsk, email: Email, from: string, assigneeId: ID | undefined, at: Millis): Task {
  const next: Task = {
    ...task,
    brief: `${task.brief}\n\nFrom ${from}: ${ask.brief}`.trim(),
    acceptance: unique([...task.acceptance, ...ask.acceptance]),
    areas: unique([...task.areas, ...ask.areas]),
    assigneeId: task.assigneeId ?? assigneeId ?? ask.suggestedAssigneeId,
    emailId: task.emailId ?? email.id,
    customerId: task.customerId ?? email.customerId,
    updatedAt: at,
  };
  d.tasks = replaceItem(d.tasks, next);
  return next;
}

function overlapsFor(d: WorkspaceState, ask: { title: string; brief: string; areas: ID[] }): { overlaps: Overlap[]; mergeIntoTaskId?: ID } {
  const text = `${ask.title} ${ask.brief}`;
  const overlaps: Overlap[] = [];
  for (const claim of d.claims.filter(c => c.status === 'active')) {
    const mentioned = claim.files.filter(file => mentionsFile(ask.brief, file));
    if (mentioned.length) {
      overlaps.push({ kind: 'claim', id: claim.id, personId: claim.personId, severity: 'critical', reason: `${agentLabel(d, claim.agentId)} is editing ${listFiles(mentioned)}` });
      continue;
    }
    const sharedArea = claim.areas.find(a => ask.areas.includes(a));
    if (!sharedArea || similarity(claim.intent, text) < CLAIM_OVERLAP) continue;
    overlaps.push({ kind: 'claim', id: claim.id, personId: claim.personId, severity: 'warning', reason: `${agentLabel(d, claim.agentId)} is working on ${doingLabel(d, claim)} in ${areaName(d, sharedArea)}` });
  }
  const candidates = d.tasks
    .filter(t => t.status !== 'done' && t.areas.some(a => ask.areas.includes(a)))
    .map(task => ({ task, score: similarity(task.title, ask.title) }))
    .filter(entry => entry.score >= TASK_OVERLAP)
    .sort((a, b) => b.score - a.score);
  const merge = candidates[0] && candidates[0].score >= TASK_MERGE ? candidates[0].task : undefined;
  for (const { task, score } of candidates) {
    const owner = task.assigneeId ? `, assigned to ${actorLabel(d, task.assigneeId)}` : '';
    overlaps.push({
      kind: 'task',
      id: task.id,
      personId: task.assigneeId,
      severity: task === merge ? 'warning' : 'advisory',
      reason: `${task.key} ${task.title} is ${task.status}${owner}, ${Math.round(score * 100)}% similar title`,
    });
  }
  return { overlaps, mergeIntoTaskId: merge?.id };
}

function mentionsFile(text: string, file: string): boolean {
  if (text.includes(file)) return true;
  const base = file.slice(file.lastIndexOf('/') + 1);
  return base.includes('.') && base.length >= 4 && mentions(text, base);
}

function knownAreas(s: WorkspaceState, personId: ID): ID[] {
  const agentIds = new Set(s.agents.filter(a => a.personId === personId).map(a => a.id));
  return unique([
    ...s.memory.filter(m => m.authorId === personId || agentIds.has(m.authorId)).flatMap(m => m.areas),
    ...s.tasks.filter(t => t.assigneeId === personId).flatMap(t => t.areas),
    ...s.claims.filter(c => c.personId === personId).flatMap(c => c.areas),
  ]);
}

function openTasksOf(s: WorkspaceState, personId: ID): Task[] {
  return s.tasks.filter(t => t.assigneeId === personId && (t.status === 'queued' || t.status === 'active'));
}

function unreadFor(s: WorkspaceState, personId: ID): Message[] {
  const agentIds = new Set(s.agents.filter(a => a.personId === personId).map(a => a.id));
  return s.messages.filter(m => m.toId !== undefined && (m.toId === personId || agentIds.has(m.toId)) && !m.readBy.includes(personId));
}

function activeClaimOf(d: WorkspaceState, agentId: ID): Claim | undefined {
  return d.claims.find(c => c.agentId === agentId && c.status === 'active');
}

function liveClaims(d: WorkspaceState, at: Millis): Claim[] {
  return d.claims.filter(c => c.status === 'active' && at - c.lastActivity < CLAIM_TTL);
}

function addClaim(d: WorkspaceState, agent: Agent, intent: string, areas: ID[], at: Millis): Claim {
  const claim: Claim = { id: newId('claim'), agentId: agent.id, personId: agent.personId, intent, files: [], areas, startedAt: at, lastActivity: at, status: 'active' };
  d.claims = [...d.claims, claim];
  return claim;
}

function updateClaim(d: WorkspaceState, claim: Claim, patch: Partial<Claim>): Claim {
  const latest = d.claims.find(c => c.id === claim.id) ?? claim;
  const next = { ...latest, ...patch };
  d.claims = replaceItem(d.claims, next);
  return next;
}

function addMessage(d: WorkspaceState, at: Millis, input: MessageInput): Message {
  const message: Message = { id: newId('msg'), fromId: input.fromId, toId: input.toId, text: input.text, kind: input.kind ?? 'chat', at, refs: input.refs ?? [], readBy: [] };
  d.messages = [...d.messages, message];
  return message;
}

function log(d: WorkspaceState, at: Millis, type: ActivityType, actorId: ID, text: string, refs: ID[]): void {
  d.activity = [...d.activity, { id: newId('act'), at, type, actorId, text, refs }];
}

function personOf(s: WorkspaceState, id: ID | undefined): Person | undefined {
  return id === undefined ? undefined : s.people.find(p => p.id === id);
}

function firstName(person: Person | undefined): string {
  return person?.name.split(' ')[0] ?? 'them';
}

function clientOf(s: WorkspaceState, agentId: ID): string {
  const agent = s.agents.find(a => a.id === agentId);
  return agent ? CLIENT_LABEL[agent.client] : 'agent';
}

function agentLabel(s: WorkspaceState, agentId: ID): string {
  const agent = s.agents.find(a => a.id === agentId);
  if (!agent) return 'An agent';
  return `${personOf(s, agent.personId)?.name.split(' ')[0] ?? 'Someone'}'s ${CLIENT_LABEL[agent.client]}`;
}

function holderLabel(s: WorkspaceState, claim: Claim): string {
  return `${personOf(s, claim.personId)?.name ?? 'Someone'} (${clientOf(s, claim.agentId)})`;
}

function actorLabel(s: WorkspaceState, id: ID): string {
  const person = personOf(s, id);
  if (person) return person.name;
  if (s.agents.some(a => a.id === id)) return agentLabel(s, id);
  return 'Tower';
}

function doingLabel(s: WorkspaceState, claim: Claim): string {
  const task = claim.taskId ? s.tasks.find(t => t.id === claim.taskId) : undefined;
  return task ? `${task.key} ${task.title}` : `"${truncate(claim.intent, 80)}"`;
}

function areaName(s: WorkspaceState, id: ID): string {
  return s.areas.find(a => a.id === id)?.label ?? id;
}

function requireItem<T extends { id: ID }>(items: T[], id: ID, what: string): T {
  const item = items.find(x => x.id === id);
  if (!item) throw new Error(`No ${what} with id ${id}. Reload the state and try again.`);
  return item;
}

function newId(kind: string): ID {
  return `${kind}_${crypto.randomUUID().slice(0, 8)}`;
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

function replaceItem<T extends { id: ID }>(items: T[], next: T): T[] {
  return items.map(item => (item.id === next.id ? next : item));
}

function plural(count: number, word: string): string {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}

function joinAnd(items: string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function listFiles(files: string[]): string {
  if (files.length <= 3) return files.join(', ');
  return `${files.slice(0, 3).join(', ')} and ${files.length - 3} more`;
}

function ago(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / MINUTE);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function mentions(text: string, term: string): boolean {
  const clean = term.trim();
  if (clean.length < 2) return false;
  return new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(clean)}(?![\\p{L}\\p{N}])`, 'iu').test(text);
}

function firstSentence(text: string): string {
  const sentence = text.trim().split(/(?<=[.!?])\s+/)[0] ?? '';
  return /[.!?]$/.test(sentence) ? sentence : `${sentence}.`;
}

const PROBLEM_CUES = [
  /\berrors?\b/, /\bfail/, /\bbroken\b/, /\bbreaks?\b/, /\bwrong\b/, /\btimes? out\b/, /\btimed out\b/, /\btime-?outs?\b/,
  /\bslow/, /\bmissing\b/, /\bcannot\b/, /\bcan'?t\b/, /\bcan not\b/, /\bdoesn'?t\b/, /\bdoes not\b/, /\bwon'?t\b/,
  /\bcrash/, /\bbugs?\b/, /\bincorrect/, /\bstuck\b/, /\bproblems?\b/, /\bissues?\b/, /\binstead of\b/, /\baffected\b/,
  /fehler/, /falsch/, /kaputt/, /funktioniert nicht/, /geht nicht/, /langsam/, /\bfehlt\b/, /\bfehlen\b/, /abbruch/, /bricht/, /stürzt/, /hängt/, /\bstatt\b/, /betroffen/,
];
const REQUEST_CUES = [
  /\bplease\b/, /\bcould you\b/, /\bcan you\b/, /\bcan we\b/, /\bneed/, /\bwould like\b/, /\bwe'd like\b/, /\badd\b/, /\bsupport/, /\ballow/,
  /\boption to\b/, /\bpossible\b/, /\bis there a way\b/, /\bdo you (support|offer|have)\b/, /\bwould (also )?help\b/,
  /bitte/, /könnten sie/, /können sie/, /brauchen/, /benötigen/, /hinzufügen/, /unterstütz/, /hätten gern/, /möchten/, /wünschen/, /möglich/, /gibt es/,
];
const FEATURE_CUES = [/\badd\b/, /\bsupport\b/, /\bfeature/, /would like/, /\boption\b/, /\ballow/, /\bintegrat/, /\bnew\b/, /hinzufüg/, /wünsch/, /möglichkeit/];
const BILLING_CUES = [/\bcharged?\b/, /\brefund/, /\bsubscription/, /\bour bill\b/, /\bpric(e|ing)\b/, /overcharg/, /\bcancel/, /abbuchung/, /erstattung/, /\babo\b/, /kündig/];
const HIGH_URGENCY = [/\burgent/, /\basap\b/, /as soon as possible/, /\btoday\b/, /\bdeadline/, /month[- ]end/, /\bblocking\b/, /\bblocks?\b/, /\bblocker\b/, /\bblocked\b/, /dringend/, /sofort/, /\bheute\b/, /monatsabschluss/, /\bfrist/];
const LOW_URGENCY = [/no rush/, /whenever you/, /low priority/, /nice to have/, /keine eile/, /bei gelegenheit/];
const NOISE_START = /^(hi|hello|hey|dear|hallo|guten (tag|morgen|abend)|liebe[rs]?|sehr geehrte[rs]?|thanks|thank you|many thanks|best|kind regards|regards|cheers|viele grüße|beste grüße|mit freundlichen grüßen|freundliche grüße|danke)\b/i;
const NOISE_ANY = /let (me|us) know|looking forward|in advance|freue mich|vielen dank|hope (you're|you are) (well|doing)/i;
const OVERVIEW = /\b(two|three|four|several|a few|some|multiple|a couple of|zwei|drei|mehrere|einige)\s+(problems|issues|things|bugs|questions|requests|probleme|fragen|dinge|fehler)\b/i;
const INFO_REQUEST = /\b(a list|list of|information|details|overview|let us know|tell us|send us|would (also )?help)\b|liste|informationen|übersicht/i;
const SHORT_OVERVIEW = /\b(one|one more|another|ein|eine|noch ein|noch eine)\s+(problem|issue|thing|bug|question|request|fehler|frage|sache)\b/i;
const LEAD_INS = [
  /^(also|additionally|furthermore|plus|and|but|however|unfortunately|sadly|currently|right now|leider|außerdem|zudem|auch)[,:]?\s+/i,
  /^since [^,]{1,40},\s*/i,
  /^(we|i)(?:'ve| have)? (?:noticed|found|realized|realised|saw|see|discovered|think|believe)(?: that)?\s+/i,
  /^it (?:seems|looks)(?: like| as if| that)?\s+/i,
  /^the (?:problem|issue) is(?: that)?\s+/i,
  /^(?:there is|there's|there are) (?:a |an |some )?(?:problem|issue|bug)s? (?:with|in)\s+/i,
  /^(?:could|can|would) you(?: please)?\s+/i,
  /^please\s+/i,
  /^(?:we|i)(?:'d| would) (?:really )?(?:like|love)(?: to (?:have|see|get)| you to| to)?\s+/i,
  /^(?:we|i) (?:need|want|require)(?: to have| you to| to)?\s+/i,
  /^it would be (?:great|nice|helpful|good|useful)(?: if (?:you could )?| to have )?\s*/i,
  /^is it possible to\s+/i,
  /^(?:könnten|können) sie(?: bitte)?\s+/i,
  /^bitte\s+/i,
  /^wir (?:brauchen|benötigen|hätten gerne?|möchten|wünschen uns)\s+/i,
];
const IMPERATIVE = /^(add|allow|support|show|enable|let|make|include|provide|send|remove|translate|improve|create|display|integrate|fix)\b/i;
const TIME_UNIT = /^(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|sekunden|minuten|stunden|tagen?|wochen|monaten?|jahren?|uhr)$/i;

interface Sentence {
  index: number;
  text: string;
}

interface AskGroup {
  areaId?: ID;
  cues: string[];
  sentences: Sentence[];
}

function cueMatch(cues: RegExp[], text: string): boolean {
  const lower = text.toLowerCase();
  return cues.some(re => re.test(lower));
}

function cueCount(cues: RegExp[], text: string): number {
  const lower = text.toLowerCase();
  return cues.filter(re => re.test(lower)).length;
}

const isProblem = (text: string) => cueMatch(PROBLEM_CUES, text);
const isRequest = (text: string) => cueMatch(REQUEST_CUES, text);
const isOverview = (text: string) => OVERVIEW.test(text) || (SHORT_OVERVIEW.test(text) && text.split(/\s+/).length <= 6);
const isCue = (text: string) => !isOverview(text) && (isProblem(text) || isRequest(text));
const isQuestion = (text: string) => text.trim().endsWith('?') && !/^(could|can|would) you\b|please|bitte|könnten sie|können sie/i.test(text.trim());

function isNoise(sentence: string): boolean {
  return (NOISE_START.test(sentence) && sentence.split(/\s+/).length <= 5) || NOISE_ANY.test(sentence);
}

function emailParagraphs(body: string): string[][] {
  const text = body.replace(/\r/g, '').replace(/[’‘]/g, "'");
  const cut = text.search(/^(--\s*$|On .+wrote:|Am .+schrieb)/m);
  return (cut >= 0 ? text.slice(0, cut) : text)
    .split('\n')
    .filter(line => !line.trimStart().startsWith('>'))
    .join('\n')
    .split(/\n\s*\n/)
    .map(paragraph =>
      paragraph
        .split(/\n+|(?<=[.!?])\s+/)
        .map(part => part.replace(/^\s*(?:[-*•]+|\d+[.)])\s+/, '').trim())
        .filter(part => part.length > 2 && !isNoise(part)),
    )
    .filter(paragraph => paragraph.length > 0);
}

function groupAsks(s: WorkspaceState, paragraphs: string[][]): AskGroup[] {
  const groups: AskGroup[] = [];
  const leftovers: Sentence[][] = [];
  const groupFor = (areaId: ID | undefined): AskGroup | undefined => {
    const found = groups.find(g => g.areaId === areaId);
    if (found || groups.length >= MAX_ASKS) return found;
    const created: AskGroup = { areaId, cues: [], sentences: [] };
    groups.push(created);
    return created;
  };
  let last: AskGroup | undefined;
  let index = 0;
  for (const paragraph of paragraphs) {
    const paragraphArea = areasForText(s.areas, paragraph.join(' '))[0];
    let current: AskGroup | undefined;
    let pending: Sentence[] = [];
    for (const text of paragraph) {
      const sentence = { index: index++, text };
      if (!isCue(text)) {
        if (current) current.sentences.push(sentence);
        else pending.push(sentence);
        continue;
      }
      const anchor = current ?? last;
      const areaId = areasForText(s.areas, text)[0] ?? current?.areaId ?? paragraphArea;
      const group = anchor && INFO_REQUEST.test(text) ? anchor : areaId ? groupFor(areaId) : (last ?? groupFor(undefined));
      if (!group) continue;
      group.sentences.push(...pending, sentence);
      group.cues.push(text);
      pending = [];
      current = group;
      last = group;
    }
    if (pending.length) leftovers.push(pending);
  }
  const merged = settleLooseGroup(s, groups);
  for (const leftover of leftovers) {
    const text = leftover.map(x => x.text).join(' ');
    const scored = merged.map(group => {
      const area = s.areas.find(a => a.id === group.areaId);
      return { group, hits: area ? areaHitCount(area, text) : 0 };
    });
    scored.filter(x => x.hits > 0).sort((a, b) => b.hits - a.hits)[0]?.group.sentences.push(...leftover);
  }
  for (const group of merged) group.sentences.sort((a, b) => a.index - b.index);
  return merged;
}

function settleLooseGroup(s: WorkspaceState, groups: AskGroup[]): AskGroup[] {
  const loose = groups.find(g => !g.areaId);
  if (!loose) return groups;
  loose.areaId = closestArea(s, loose.sentences.map(x => x.text).join(' '));
  const twin = groups.find(g => g !== loose && g.areaId === loose.areaId);
  if (!twin) return groups;
  twin.cues.push(...loose.cues);
  twin.sentences.push(...loose.sentences);
  return groups.filter(g => g !== loose);
}

function condense(sentence: string): string {
  let core = sentence.trim().replace(/[.!?]+$/, '');
  for (let pass = 0; pass < 4; pass++) {
    const before = core;
    for (const re of LEAD_INS) core = core.replace(re, '');
    if (core === before) break;
  }
  core = core.split(/,\s*(?:which|and|so|but|because|since|as|da|weil|und|aber|sodass)\s/i)[0];
  core = core
    .replace(/\b(?:when|if) (?:we|i|you|they|users?|customers?) (?:\w+ ){1,2}(?:more than|over|above) (\d[\d.,]*)\s/i, 'for $1+ ')
    .replace(/\bmore than (\d[\d.,]*)/gi, '$1+')
    .replace(/\s+\b(?:also|very|really|just|quite|auch|sehr|wirklich)\b/gi, '')
    .replace(/\b(?:our|my)\s+/gi, '')
    .replace(/\s+(?:too|as well)$/i, '')
    .replace(/^(?:the|a|an|der|die|das|ein|eine|unser|unsere)\s+/i, '')
    .trim();
  return core || sentence.trim();
}

function askTitle(text: string, problem: boolean, request: boolean): string {
  const core = capitalize(condense(text));
  if (/^fix\b/i.test(core)) return truncate(core, 69);
  if (problem) return truncate(`Fix: ${core}`, 69);
  if (IMPERATIVE.test(core) || !request) return truncate(core, 69);
  return truncate(`Add: ${core}`, 69);
}

function keywordTokens(s: WorkspaceState): Set<string> {
  return new Set(s.areas.flatMap(area => tokenize([area.label, ...area.keywords].join(' '))));
}

function figures(s: WorkspaceState, sentences: string[]): { volume?: string; timing?: string } {
  const keywords = keywordTokens(s);
  const found: { volume?: string; timing?: string } = {};
  for (const match of sentences.join(' ').matchAll(/(\d[\d.,]*\+?)\s+(\p{L}[\p{L}-]*)/gu)) {
    if (!found.timing && TIME_UNIT.test(match[2])) found.timing = match[0];
    if (!found.volume && keywords.has(tokenize(match[2])[0] ?? '')) found.volume = match[0];
  }
  return found;
}

function titleFor(s: WorkspaceState, group: AskGroup, subject: string, single: boolean): string {
  const area = s.areas.find(a => a.id === group.areaId);
  const density = (text: string) => (area ? areaHitCount(area, text) / Math.max(1, tokenize(text).length) : 0);
  const best = group.cues.map((cue, index) => ({ cue, index, score: density(cue) })).sort((a, b) => b.score - a.score || a.index - b.index)[0];
  const source = single && tokenize(subject).length >= 3 ? subject : best.cue;
  const problem = isProblem(source) || group.cues.some(isProblem);
  const title = askTitle(source, problem, isRequest(source) || group.cues.some(isRequest));
  const volume = figures(s, group.sentences.map(x => x.text)).volume;
  if (!problem || !volume || /\d/.test(title) || title.length + volume.length + 5 > 69) return title;
  return `${title} for ${volume}`;
}

function acceptanceFor(s: WorkspaceState, group: AskGroup): string[] {
  const lines = group.cues
    .map(cue => ({ cue, core: truncate(capitalize(condense(cue)), 100) }))
    .filter(entry => tokenize(entry.core).length >= 2)
    .slice(0, 2)
    .map(({ cue, core }) => (isProblem(cue) ? `No longer happens: ${core}` : isQuestion(cue) ? `Answered: ${core}` : `Works as asked: ${core}`));
  const { volume, timing } = figures(s, group.sentences.map(x => x.text));
  if (volume) lines.push(`Works with the volume from the email: ${volume}`);
  else if (timing) lines.push(`Checked against the timing in the email: ${timing}`);
  if (lines.length < 3) lines.push(group.cues.some(isProblem) ? 'A regression test covers this case' : 'A test covers the new behavior');
  return unique(lines).slice(0, 3);
}

function closestArea(s: WorkspaceState, text: string): ID | undefined {
  return searchMemory(s, text, 3).find(hit => hit.item.areas.length)?.item.areas[0];
}

function suggestAssignee(s: WorkspaceState, areas: ID[], at: Millis): { id?: ID; why: string } {
  const devs = s.people.filter(p => p.role === 'dev');
  if (!devs.length) return { why: 'No developers in this workspace yet.' };
  const label = areas.length ? areaName(s, areas[0]) : 'this area';
  const scored = devs
    .map(person => {
      const agentIds = new Set(s.agents.filter(a => a.personId === person.id).map(a => a.id));
      const memories = s.memory.filter(m => (m.authorId === person.id || agentIds.has(m.authorId)) && m.areas.some(a => areas.includes(a)));
      const tasks = s.tasks.filter(t => t.assigneeId === person.id && t.areas.some(a => areas.includes(a)));
      const edits = new Map<string, Millis>();
      for (const claim of s.claims.filter(c => c.personId === person.id)) {
        for (const file of claim.files) {
          const area = areaForPath(s.areas, file);
          if (area && areas.includes(area)) edits.set(file, Math.max(edits.get(file) ?? 0, claim.lastActivity));
        }
      }
      const files = [...edits].sort((a, b) => b[1] - a[1]);
      const load = openTasksOf(s, person.id).length;
      return { person, memories, tasks, files, load, score: memories.length * 2 + tasks.length + files.length - 0.5 * load };
    })
    .sort((a, b) => b.score - a.score || a.load - b.load || a.person.name.localeCompare(b.person.name));
  const best = scored[0];
  const total = s.memory.filter(m => m.areas.some(a => areas.includes(a))).length;
  const parts: string[] = [];
  if (best.memories.length) {
    const latest = Math.max(...best.memories.map(m => m.createdAt));
    const tail = best.files.length ? '' : `, the latest ${ago(at - latest)}`;
    parts.push(`wrote ${best.memories.length} of ${total} ${label} ${total === 1 ? 'memory' : 'memories'}${tail}`);
  }
  if (best.tasks.length) parts.push(`worked on ${plural(best.tasks.length, `${label} task`)}`);
  if (best.files.length) parts.push(`edited ${best.files[0][0]} ${ago(at - best.files[0][1])}`);
  const load = best.load ? `Has ${plural(best.load, 'open task')}.` : 'No open tasks.';
  if (!parts.length) return { id: best.person.id, why: `No ${label} history yet. ${load}` };
  return { id: best.person.id, why: `${capitalize(joinAnd(parts))}. ${load}` };
}

function alreadyOnIt(s: WorkspaceState, areas: ID[], brief: string, at: Millis): { id: ID; why: string } | undefined {
  const match = liveClaims(s, at)
    .filter(c => c.areas.length > 0 && areas.includes(c.areas[0]))
    .map(claim => ({ claim, score: similarity(claim.intent, brief) }))
    .filter(x => x.score >= 0.15)
    .sort((a, b) => b.score - a.score)[0];
  const person = match && s.people.find(p => p.id === match.claim.personId && p.role === 'dev');
  if (!match || !person) return undefined;
  const name = firstName(person);
  return {
    id: person.id,
    why: `${name}'s agent is already on this: "${truncate(match.claim.intent, 80)}", ${ago(at - match.claim.lastActivity)}. Giving it to ${name} keeps a second agent from doing the same work.`,
  };
}

function classifyIntent(text: string): TriagePlan['intent'] {
  const scores: [TriagePlan['intent'], number][] = [
    ['bug', cueCount(PROBLEM_CUES, text)],
    ['feature', cueCount(FEATURE_CUES, text)],
    ['billing', cueCount(BILLING_CUES, text) * 2],
  ];
  const [intent, score] = scores.reduce((best, entry) => (entry[1] > best[1] ? entry : best));
  if (score > 0) return intent;
  return text.includes('?') ? 'question' : 'other';
}

function classifyUrgency(text: string): TriagePlan['urgency'] {
  if (cueMatch(HIGH_URGENCY, text)) return 'high';
  if (cueMatch(LOW_URGENCY, text)) return 'low';
  return 'normal';
}

function heuristicDraft(s: WorkspaceState, email: Email, at: Millis): TriageDraft {
  const paragraphs = emailParagraphs(email.body);
  const groups = groupAsks(s, paragraphs);
  const single = groups.length === 1;
  const asks: TriageAsk[] = groups.map(group => {
    const areas = group.areaId ? [group.areaId] : [];
    const brief = group.sentences.map(x => x.text).join(' ');
    const assignee = alreadyOnIt(s, areas, brief, at) ?? suggestAssignee(s, areas, at);
    return {
      title: titleFor(s, group, email.subject, single),
      brief,
      acceptance: acceptanceFor(s, group),
      areas,
      suggestedAssigneeId: assignee.id,
      why: assignee.why,
      overlaps: [],
    };
  });
  const text = `${email.subject}\n${email.body}`;
  if (!asks.length) asks.push(fallbackAsk(s, email, paragraphs.flat(), at));
  const customer = s.customers.find(c => c.id === email.customerId);
  const labels = unique(asks.flatMap(a => a.areas)).map(id => areaName(s, id));
  const who = customer ? `${email.fromName} at ${customer.name}` : email.fromName;
  return {
    summary: `${who}: ${email.subject.replace(/[.!?]+$/, '')}. ${plural(asks.length, 'ask')}${labels.length ? ` in ${joinAnd(labels)}` : ''}.`,
    intent: classifyIntent(text),
    urgency: classifyUrgency(text),
    asks,
    memoryIds: searchMemory(s, text, 4).map(hit => hit.item.id),
    engine: 'heuristic',
  };
}

function fallbackAsk(s: WorkspaceState, email: Email, sentences: string[], at: Millis): TriageAsk {
  const text = `${email.subject} ${email.body}`;
  const areaId = areasForText(s.areas, text)[0] ?? closestArea(s, text);
  const areas = areaId ? [areaId] : [];
  const assignee = suggestAssignee(s, areas, at);
  return {
    title: askTitle(email.subject, isProblem(email.subject), isRequest(email.subject)),
    brief: sentences.slice(0, 3).join(' ') || email.subject,
    acceptance: [`${email.fromName} has an answer to: ${email.subject}`, 'Any follow-up work has its own task'],
    areas,
    suggestedAssigneeId: assignee.id,
    why: assignee.why,
    overlaps: [],
  };
}
