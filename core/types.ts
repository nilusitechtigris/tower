export type ID = string;
export type Millis = number;

export type Role = 'pm' | 'dev';
export type AgentClient = 'claude-code' | 'cursor' | 'codex' | 'other';

export interface Person {
  id: ID;
  handle: string;
  name: string;
  role: Role;
  hue: number;
}

export interface Agent {
  id: ID;
  personId: ID;
  client: AgentClient;
  sessionId: string;
  repo?: string;
  status: 'working' | 'idle' | 'offline';
  firstSeen: Millis;
  lastSeen: Millis;
  simulated: boolean;
}

export interface Area {
  id: ID;
  label: string;
  paths: string[];
  keywords: string[];
}

export interface Customer {
  id: ID;
  name: string;
  domain: string;
}

export type EmailSource = 'gmail-imap' | 'gmail-connector' | 'webhook' | 'demo' | 'manual';

export interface InboundEmail {
  from: string;
  fromName?: string;
  to?: string;
  subject: string;
  body: string;
  receivedAt?: Millis;
  messageId?: string;
  source: EmailSource;
}

export interface Email {
  id: ID;
  messageId?: string;
  from: string;
  fromName: string;
  to: string;
  subject: string;
  body: string;
  receivedAt: Millis;
  source: EmailSource;
  customerId?: ID;
  status: 'new' | 'triaging' | 'triaged' | 'dispatched';
  triageId?: ID;
}

export type TaskStatus = 'queued' | 'active' | 'review' | 'done';

export interface Task {
  id: ID;
  key: string;
  title: string;
  brief: string;
  acceptance: string[];
  status: TaskStatus;
  assigneeId?: ID;
  areas: ID[];
  emailId?: ID;
  customerId?: ID;
  createdAt: Millis;
  updatedAt: Millis;
}

export interface Claim {
  id: ID;
  agentId: ID;
  personId: ID;
  taskId?: ID;
  intent: string;
  files: string[];
  areas: ID[];
  startedAt: Millis;
  lastActivity: Millis;
  status: 'active' | 'released';
}

export type ConflictKind = 'same-file' | 'same-task' | 'similar-intent';
export type Severity = 'critical' | 'warning' | 'advisory';
export type Resolution = 'handoff' | 'merge' | 'hold' | 'dismiss';

export interface Conflict {
  id: ID;
  kind: ConflictKind;
  severity: Severity;
  claimIds: [ID, ID];
  agentIds: [ID, ID];
  areaId?: ID;
  files: string[];
  reason: string;
  detectedAt: Millis;
  updatedAt: Millis;
  status: 'open' | 'resolved';
  resolution?: Resolution;
  resolvedBy?: ID;
  note?: string;
}

export type MessageKind = 'chat' | 'handoff' | 'alert' | 'dispatch' | 'system';

export interface Message {
  id: ID;
  fromId: ID;
  toId?: ID;
  text: string;
  kind: MessageKind;
  at: Millis;
  refs: ID[];
  readBy: ID[];
}

export type MemoryKind = 'decision' | 'fact' | 'convention' | 'incident' | 'summary';

export interface MemorySource {
  type: 'email' | 'agent' | 'person' | 'task';
  id: ID;
}

export interface MemoryItem {
  id: ID;
  text: string;
  kind: MemoryKind;
  authorId: ID;
  source: MemorySource;
  areas: ID[];
  entities: ID[];
  createdAt: Millis;
}

export interface MemoryHit {
  item: MemoryItem;
  score: number;
}

export interface Overlap {
  kind: 'claim' | 'task';
  id: ID;
  personId?: ID;
  reason: string;
  severity: Severity;
}

export interface TriageAsk {
  title: string;
  brief: string;
  acceptance: string[];
  areas: ID[];
  suggestedAssigneeId?: ID;
  why: string;
  overlaps: Overlap[];
  mergeIntoTaskId?: ID;
}

export interface TriagePlan {
  id: ID;
  emailId: ID;
  summary: string;
  intent: 'bug' | 'feature' | 'question' | 'billing' | 'other';
  urgency: 'low' | 'normal' | 'high';
  asks: TriageAsk[];
  memoryIds: ID[];
  engine: 'claude' | 'heuristic';
  model?: string;
  createdAt: Millis;
}

export type TriageDraft = Omit<TriagePlan, 'id' | 'emailId' | 'createdAt'>;

export type ActivityType =
  | 'session'
  | 'prompt'
  | 'edit'
  | 'stop'
  | 'claim'
  | 'conflict'
  | 'resolve'
  | 'email'
  | 'triage'
  | 'dispatch'
  | 'message'
  | 'memory'
  | 'task';

export interface Activity {
  id: ID;
  at: Millis;
  type: ActivityType;
  actorId: ID;
  text: string;
  refs: ID[];
}

export interface WorkspaceState {
  version: number;
  name: string;
  people: Person[];
  agents: Agent[];
  areas: Area[];
  customers: Customer[];
  emails: Email[];
  tasks: Task[];
  claims: Claim[];
  conflicts: Conflict[];
  messages: Message[];
  memory: MemoryItem[];
  triage: TriagePlan[];
  activity: Activity[];
  taskSeq: number;
}

export type HookEventName = 'session_start' | 'prompt' | 'pre_edit' | 'post_edit' | 'stop';

export interface HookEvent {
  client: AgentClient;
  event: HookEventName;
  sessionId: string;
  person: string;
  repo?: string;
  prompt?: string;
  files?: string[];
  tool?: string;
  simulated?: boolean;
  at?: Millis;
}

export interface HookResponse {
  decision: 'allow' | 'warn' | 'block';
  context: string;
  reason?: string;
  conflicts: Conflict[];
}

export interface AgentInbox {
  person: Person;
  tasks: Task[];
  messages: Message[];
  traffic: string;
}

export interface DispatchPick {
  askIndex: number;
  assigneeId?: ID;
  mergeIntoTaskId?: ID;
  skip?: boolean;
}

export interface GraphNode {
  id: ID;
  type: 'person' | 'agent' | 'customer' | 'email' | 'task' | 'area' | 'file' | 'memory';
  label: string;
  weight: number;
}

export interface GraphEdge {
  source: ID;
  target: ID;
  type: string;
  weight: number;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface TriageContext {
  email: Email;
  customer?: Customer;
  people: { id: ID; handle: string; name: string; role: Role; areas: ID[]; activeTasks: number; workingOn: string[] }[];
  areas: Area[];
  openTasks: { id: ID; key: string; title: string; areas: ID[]; assigneeId?: ID; status: TaskStatus }[];
  activeClaims: { id: ID; personId: ID; intent: string; files: string[]; areas: ID[] }[];
  memory: { id: ID; kind: MemoryKind; text: string }[];
}

export type Action =
  | { type: 'triage'; emailId: ID }
  | { type: 'apply-triage'; emailId: ID; draft: TriageDraft }
  | { type: 'dispatch'; triageId: ID; picks: DispatchPick[]; byId: ID }
  | { type: 'message'; fromId: ID; toId?: ID; text: string; kind?: MessageKind }
  | { type: 'remember'; text: string; kind: MemoryKind; authorId: ID; areas?: ID[] }
  | { type: 'resolve'; conflictId: ID; resolution: Resolution; byId: ID; note?: string }
  | { type: 'task'; taskId: ID; status?: TaskStatus; assigneeId?: ID }
  | { type: 'email'; email: InboundEmail }
  | { type: 'gmail-import' }
  | { type: 'scenario'; op: 'start' | 'stop' | 'reset' };

export interface ActionResult {
  ok: boolean;
  error?: string;
  plan?: TriagePlan;
  tasks?: Task[];
  imported?: number;
}

export interface TowerEngineApi {
  readonly state: WorkspaceState;
  subscribe(fn: (state: WorkspaceState) => void): () => void;
  hook(event: HookEvent): HookResponse;
  ingestEmail(email: InboundEmail): Email;
  triageContext(emailId: ID): TriageContext;
  triageHeuristic(emailId: ID): TriagePlan;
  applyTriage(emailId: ID, draft: TriageDraft): TriagePlan;
  dispatch(triageId: ID, picks: DispatchPick[], byId: ID): Task[];
  postMessage(input: { fromId: ID; toId?: ID; text: string; kind?: MessageKind; refs?: ID[] }): Message;
  remember(input: { text: string; kind: MemoryKind; authorId: ID; source?: MemorySource; areas?: ID[] }): MemoryItem;
  resolveConflict(conflictId: ID, resolution: Resolution, byId: ID, note?: string): Conflict;
  updateTask(taskId: ID, patch: { status?: TaskStatus; assigneeId?: ID }): Task;
  inbox(handle: string): AgentInbox;
  traffic(forHandle?: string): string;
  tick(): void;
  replace(state: WorkspaceState): void;
}
