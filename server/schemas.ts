import { z } from 'zod';
import type { Action, HookEvent, InboundEmail, TriageDraft } from '../core/types';

export const MAX_EMAIL_BODY = 20_000;
export const MAX_HOOK_PROMPT = 2_000;
export const MAX_HOOK_FILES = 50;

const Id = z.string().min(1).max(200);
const nonEmptyText = (max: number) => z.string().trim().min(1).max(max);

const IntentSchema = z.enum(['bug', 'feature', 'question', 'billing', 'other']);
const UrgencySchema = z.enum(['low', 'normal', 'high']);
const SeveritySchema = z.enum(['critical', 'warning', 'advisory']);

const OverlapSchema = z.object({
  kind: z.enum(['claim', 'task']),
  id: Id,
  personId: Id.optional(),
  reason: z.string().max(2_000),
  severity: SeveritySchema,
});

const TriageAskInputSchema = z.object({
  title: nonEmptyText(300),
  brief: z.string().max(4_000),
  acceptance: z.array(z.string().max(1_000)).max(20),
  areas: z.array(Id).max(20),
  suggestedAssigneeId: Id.optional(),
  why: z.string().max(2_000),
  overlaps: z.array(OverlapSchema).max(20),
  mergeIntoTaskId: Id.optional(),
});

const TriageDraftInputSchema = z.object({
  summary: z.string().max(4_000),
  intent: IntentSchema,
  urgency: UrgencySchema,
  asks: z.array(TriageAskInputSchema).max(10),
  memoryIds: z.array(Id).max(50),
  engine: z.enum(['claude', 'heuristic']),
  model: z.string().max(100).optional(),
});

export const TriageDraftSchema: z.ZodType<TriageDraft> = z.object({
  summary: z.string().describe('One or two plain sentences on what the customer needs.'),
  intent: z.enum(['bug', 'feature', 'question', 'billing', 'other']),
  urgency: z.enum(['low', 'normal', 'high']),
  asks: z
    .array(
      z.object({
        title: z.string().describe('Short task title in sentence case.'),
        brief: z.string().describe('Two to four sentences a developer can act on.'),
        acceptance: z.array(z.string()).describe('Short, testable acceptance criteria.'),
        areas: z.array(z.string()).describe('Area ids from the listed areas only.'),
        suggestedAssigneeId: z.string().optional().describe('A person id from the listed people only.'),
        why: z.string().describe('One sentence with concrete evidence for the owner and any overlap.'),
        overlaps: z
          .array(
            z.object({
              kind: z.enum(['claim', 'task']),
              id: z.string(),
              personId: z.string().optional(),
              reason: z.string(),
              severity: z.enum(['critical', 'warning', 'advisory']),
            }),
          )
          .describe('Always an empty array. Tower computes overlaps itself.'),
        mergeIntoTaskId: z.string().optional().describe('An open task id when this ask is the same work.'),
      }),
    )
    .describe('At most 4 asks.'),
  memoryIds: z.array(z.string()).describe('Ids of the memory items this plan relies on.'),
  engine: z.literal('claude'),
  model: z.string(),
});

const EmailSourceSchema = z.enum(['gmail-imap', 'gmail-connector', 'webhook', 'demo', 'manual']);

export const InboundEmailSchema: z.ZodType<InboundEmail> = z.object({
  from: nonEmptyText(320),
  fromName: z.string().trim().max(200).optional(),
  to: z.string().max(2_000).optional(),
  subject: z.string().max(1_000),
  body: z.string().transform(body => body.slice(0, MAX_EMAIL_BODY)),
  receivedAt: z.number().int().nonnegative().optional(),
  messageId: z.string().max(1_000).optional(),
  source: EmailSourceSchema.default('webhook'),
});

export const HookEventSchema: z.ZodType<HookEvent> = z
  .object({
    client: z.enum(['claude-code', 'cursor', 'codex', 'other']),
    event: z.enum(['session_start', 'prompt', 'pre_edit', 'post_edit', 'stop']),
    sessionId: nonEmptyText(256),
    person: nonEmptyText(80),
    repo: z.string().max(256).optional(),
    prompt: z.string().optional(),
    files: z.array(z.string().min(1).max(1_024)).optional(),
    tool: z.string().max(100).optional(),
    simulated: z.boolean().optional(),
    at: z.number().int().nonnegative().optional(),
  })
  .transform(event => ({
    ...event,
    prompt: event.prompt?.slice(0, MAX_HOOK_PROMPT),
    files: event.files?.slice(0, MAX_HOOK_FILES),
  }));

const DispatchPickSchema = z.object({
  askIndex: z.number().int().nonnegative(),
  assigneeId: Id.optional(),
  mergeIntoTaskId: Id.optional(),
  skip: z.boolean().optional(),
});

export const ActionSchema: z.ZodType<Action> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('triage'), emailId: Id }),
  z.object({ type: z.literal('apply-triage'), emailId: Id, draft: TriageDraftInputSchema }),
  z.object({ type: z.literal('dispatch'), triageId: Id, picks: z.array(DispatchPickSchema).max(20), byId: Id }),
  z.object({
    type: z.literal('message'),
    fromId: Id,
    toId: Id.optional(),
    text: nonEmptyText(4_000),
    kind: z.enum(['chat', 'handoff', 'alert', 'dispatch', 'system']).optional(),
  }),
  z.object({
    type: z.literal('remember'),
    text: nonEmptyText(4_000),
    kind: z.enum(['decision', 'fact', 'convention', 'incident', 'summary']),
    authorId: Id,
    areas: z.array(Id).max(20).optional(),
  }),
  z.object({
    type: z.literal('resolve'),
    conflictId: Id,
    resolution: z.enum(['handoff', 'merge', 'hold', 'dismiss']),
    byId: Id,
    note: z.string().max(2_000).optional(),
  }),
  z.object({
    type: z.literal('task'),
    taskId: Id,
    status: z.enum(['queued', 'active', 'review', 'done']).optional(),
    assigneeId: Id.optional(),
  }),
  z.object({ type: z.literal('email'), email: InboundEmailSchema }),
  z.object({ type: z.literal('gmail-import') }),
  z.object({ type: z.literal('scenario'), op: z.enum(['start', 'stop', 'reset']) }),
]);

export function describeIssues(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return 'Request body is not valid.';
  const path = issue.path.join('.');
  return path ? `Invalid ${path}: ${issue.message}` : issue.message;
}
