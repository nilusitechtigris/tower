import { fileNodeId as file } from './graph';
import { truncate } from './text';
import type {
  Activity,
  Agent,
  Area,
  Claim,
  Customer,
  Email,
  ID,
  MemoryItem,
  MemorySource,
  Message,
  Person,
  Task,
  TriagePlan,
  WorkspaceState,
} from './types';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SEEBLICK_RECEIVED = 5 * DAY + 2 * HOUR;
const SEEBLICK_TRIAGED = SEEBLICK_RECEIVED - 6 * MINUTE;
const SEEBLICK_DISPATCHED = SEEBLICK_RECEIVED - 14 * MINUTE;

const STRIPE_HANDOFF = 'Signature check in src/api/webhooks/stripe.ts is done and tested. Handing the file to you for the retry work on TWR-40.';
const MIA_EXPORT_SUMMARY =
  'The dashboard CSV export spent most of its time formatting dates per row in web/dashboard/ExportButton.tsx. Moving the formatting into src/export/csv.ts cut a 5,400 invoice month from 88 s to 14 s locally.';

type Ago = (ms: number) => number;

export function createSeedState(now: number = Date.now()): WorkspaceState {
  const ago: Ago = ms => now - ms;
  return {
    version: 1,
    name: 'Ledgerline',
    people: seedPeople(),
    agents: seedAgents(ago),
    areas: seedAreas(),
    customers: seedCustomers(),
    emails: seedEmails(ago),
    tasks: seedTasks(ago),
    claims: seedClaims(ago),
    conflicts: [],
    messages: seedMessages(ago),
    memory: seedMemory(ago),
    triage: seedTriage(ago),
    activity: seedActivity(ago),
    taskSeq: 40,
  };
}

function seedPeople(): Person[] {
  return [
    { id: 'person-sophie', handle: 'sophie', name: 'Sophie Gruber', role: 'pm', hue: 20 },
    { id: 'person-jonas', handle: 'jonas', name: 'Jonas Leitner', role: 'dev', hue: 235 },
    { id: 'person-mia', handle: 'mia', name: 'Mia Hofer', role: 'dev', hue: 160 },
    { id: 'person-lukas', handle: 'lukas', name: 'Lukas Brandt', role: 'dev', hue: 85 },
    { id: 'person-elif', handle: 'elif', name: 'Elif Kaya', role: 'dev', hue: 300 },
  ];
}

function seedAreas(): Area[] {
  return [
    { id: 'billing', label: 'Billing', paths: ['src/billing/'], keywords: ['invoice', 'vat', 'tax', 'rate', 'payment', 'refund'] },
    { id: 'exports', label: 'Exports', paths: ['src/export/'], keywords: ['pdf', 'csv', 'export', 'download', 'batch', 'report'] },
    { id: 'auth', label: 'Auth', paths: ['src/auth/'], keywords: ['login', 'session', 'token', 'sso', 'password', '2fa'] },
    { id: 'dashboard', label: 'Dashboard', paths: ['web/dashboard/'], keywords: ['dashboard', 'chart', 'filter', 'button', 'page'] },
    { id: 'api', label: 'API', paths: ['src/api/'], keywords: ['api', 'webhook', 'endpoint', 'stripe', 'integration', 'limit'] },
    { id: 'notifications', label: 'Notifications', paths: ['src/notify/'], keywords: ['reminder', 'notification', 'email', 'sms'] },
  ];
}

function seedCustomers(): Customer[] {
  return [
    { id: 'cust-alpenrose', name: 'Alpenrose Hotels', domain: 'alpenrose-hotels.example' },
    { id: 'cust-lindner', name: 'Gasthof Lindner', domain: 'lindner.example' },
    { id: 'cust-seeblick', name: 'Seeblick Resorts', domain: 'seeblick.example' },
  ];
}

function seedAgents(ago: Ago): Agent[] {
  const agent = (id: ID, personId: ID, client: Agent['client'], sessionId: string, firstSeen: number, lastSeen: number): Agent => ({
    id,
    personId,
    client,
    sessionId,
    repo: 'ledgerline',
    status: 'working',
    firstSeen: ago(firstSeen),
    lastSeen: ago(lastSeen),
    simulated: true,
  });
  return [
    agent('agent-jonas-cc', 'person-jonas', 'claude-code', 'sim-jonas-cc-1', 95 * MINUTE, 4 * MINUTE),
    agent('agent-elif-cursor', 'person-elif', 'cursor', 'sim-elif-cursor-1', 80 * MINUTE, 1 * MINUTE),
    agent('agent-mia-cursor', 'person-mia', 'cursor', 'sim-mia-cursor-1', 52 * MINUTE, 2 * MINUTE),
  ];
}

function seedEmails(ago: Ago): Email[] {
  return [
    {
      id: 'email-seeblick-csv',
      messageId: '<dashboard-csv-followup@seeblick.example>',
      from: 'katharina.wimmer@seeblick.example',
      fromName: 'Katharina Wimmer',
      to: 'sophie.gruber@ledgerline.example',
      subject: 'CSV export from the dashboard is still slow',
      body: [
        'Hello Sophie,',
        '',
        'Thank you for the quick fix in November, the CSV export works again.',
        '',
        'One problem is left. When we export a full month of invoices from the dashboard (all three properties, about 5,400 invoices), the download takes around 90 seconds and the button gives no sign that anything is happening. Our front office staff then click again, and we end up with two or three identical files that our accountant has to sort out.',
        '',
        'Could you make the export faster, or at least show that it is running? We export on the first working day of each month, so the next one is January 4.',
        '',
        'Best regards,',
        'Katharina Wimmer',
        'Accounting, Seeblick Resorts',
      ].join('\n'),
      receivedAt: ago(SEEBLICK_RECEIVED),
      source: 'demo',
      customerId: 'cust-seeblick',
      status: 'dispatched',
      triageId: 'triage-seeblick-csv',
    },
    {
      id: 'email-lindner-sso',
      messageId: '<sso-question@lindner.example>',
      from: 'markus.lindner@lindner.example',
      fromName: 'Markus Lindner',
      to: 'sophie.gruber@ledgerline.example',
      subject: 'Sign in with our Microsoft accounts?',
      body: [
        'Dear Ms Gruber,',
        '',
        'A quick question before we renew in January. Our team already uses Microsoft accounts for mail and the staff rota. We would like single sign-on (SSO) with those accounts in Ledgerline too. Is that possible?',
        '',
        'At the moment 14 people at the front desk and in the restaurant each have their own Ledgerline login and password, and when someone leaves we have to remember to remove them by hand.',
        '',
        'Which plan would we need for SSO, and is there anything we have to set up on our side?',
        '',
        'Thank you and best regards,',
        'Markus Lindner',
        'Gasthof Lindner',
      ].join('\n'),
      receivedAt: ago(38 * MINUTE),
      source: 'demo',
      customerId: 'cust-lindner',
      status: 'new',
    },
  ];
}

function seedTriage(ago: Ago): TriagePlan[] {
  return [
    {
      id: 'triage-seeblick-csv',
      emailId: 'email-seeblick-csv',
      summary: 'Seeblick Resorts says a full month CSV export from the dashboard takes about 90 seconds with no feedback, so staff click again and download duplicate files.',
      intent: 'bug',
      urgency: 'normal',
      asks: [
        {
          title: 'Speed up dashboard CSV export',
          brief: 'A month of about 5,400 invoices across three properties takes around 90 seconds to export from the dashboard. The button shows nothing while it runs, so staff click again and get duplicates.',
          acceptance: [
            'A month of 5,400 invoices exports in under 10 seconds',
            'The export button shows progress and ignores repeat clicks',
            'The CSV keeps the semicolon separator and UTF-8 BOM',
          ],
          areas: ['exports', 'dashboard'],
          suggestedAssigneeId: 'person-mia',
          why: 'Mia fixed the Nov 28 CSV timeout for Seeblick Resorts in src/export/csv.ts.',
          overlaps: [],
        },
      ],
      memoryIds: ['mem-csv-timeout', 'mem-csv-format'],
      engine: 'heuristic',
      createdAt: ago(SEEBLICK_TRIAGED),
    },
  ];
}

function seedTasks(ago: Ago): Task[] {
  return [
    {
      id: 'task-twr-37',
      key: 'TWR-37',
      title: 'Read guest country from the booking channel',
      brief: 'Take the guest country from the booking channel payload instead of the front desk form, so front desk staff stop retyping it.',
      acceptance: [
        'Guest country is filled from the booking channel at check-in',
        'Front desk can still override the country',
        'Existing guests keep their stored country',
      ],
      status: 'done',
      assigneeId: 'person-elif',
      areas: ['api', 'billing'],
      createdAt: ago(16 * DAY),
      updatedAt: ago(8 * DAY),
    },
    {
      id: 'task-twr-38',
      key: 'TWR-38',
      title: 'Speed up dashboard CSV export',
      brief: 'A month of about 5,400 invoices across three properties takes around 90 seconds to export from the dashboard. The button shows nothing while it runs, so staff click again and get duplicates.',
      acceptance: [
        'A month of 5,400 invoices exports in under 10 seconds',
        'The export button shows progress and ignores repeat clicks',
        'The CSV keeps the semicolon separator and UTF-8 BOM',
      ],
      status: 'active',
      assigneeId: 'person-mia',
      areas: ['exports', 'dashboard'],
      emailId: 'email-seeblick-csv',
      customerId: 'cust-seeblick',
      createdAt: ago(SEEBLICK_DISPATCHED),
      updatedAt: ago(25 * MINUTE),
    },
    {
      id: 'task-twr-39',
      key: 'TWR-39',
      title: 'Rotate refresh tokens on reuse',
      brief: 'Issue a new refresh token on every refresh and revoke the whole token family when an old token is used again.',
      acceptance: [
        'Each refresh returns a new refresh token and invalidates the old one',
        'Reusing a revoked token signs out every session in that family',
        'Reuse is logged with IP address and user agent',
      ],
      status: 'active',
      assigneeId: 'person-jonas',
      areas: ['auth'],
      createdAt: ago(4 * DAY),
      updatedAt: ago(40 * MINUTE),
    },
    {
      id: 'task-twr-40',
      key: 'TWR-40',
      title: 'Retry failed Stripe webhooks',
      brief: 'Failed Stripe webhook deliveries are dropped today. Retry them with backoff and park the ones that keep failing.',
      acceptance: [
        'Failed events retry with exponential backoff, at most 6 attempts',
        'Events that fail 6 times land in the stripe_dead_letters table',
        'A payment is never booked twice when Stripe redelivers an event',
      ],
      status: 'active',
      assigneeId: 'person-elif',
      areas: ['api', 'billing'],
      createdAt: ago(3 * DAY),
      updatedAt: ago(15 * MINUTE),
    },
  ];
}

function seedClaims(ago: Ago): Claim[] {
  return [
    {
      id: 'claim-jonas-twr-39',
      agentId: 'agent-jonas-cc',
      personId: 'person-jonas',
      taskId: 'task-twr-39',
      intent: 'Rotate refresh tokens on every use and revoke the token family on reuse',
      files: ['src/auth/refresh.ts', 'src/auth/token-family.ts'],
      areas: ['auth'],
      startedAt: ago(92 * MINUTE),
      lastActivity: ago(4 * MINUTE),
      status: 'active',
    },
    {
      id: 'claim-elif-twr-40',
      agentId: 'agent-elif-cursor',
      personId: 'person-elif',
      taskId: 'task-twr-40',
      intent: 'Retry failed Stripe webhooks with exponential backoff and a dead-letter table',
      files: ['src/api/webhooks/retry.ts', 'src/billing/payment-events.ts'],
      areas: ['api', 'billing'],
      startedAt: ago(78 * MINUTE),
      lastActivity: ago(1 * MINUTE),
      status: 'active',
    },
    {
      id: 'claim-mia-twr-38',
      agentId: 'agent-mia-cursor',
      personId: 'person-mia',
      taskId: 'task-twr-38',
      intent: 'Speed up the dashboard CSV export: format dates on the server and stream rows',
      files: ['src/export/csv.ts', 'web/dashboard/ExportButton.tsx'],
      areas: ['exports', 'dashboard'],
      startedAt: ago(50 * MINUTE),
      lastActivity: ago(2 * MINUTE),
      status: 'active',
    },
  ];
}

function seedMessages(ago: Ago): Message[] {
  const message = (at: number, fields: Omit<Message, 'at'>): Message => ({ ...fields, at: ago(at) });
  return [
    message(SEEBLICK_DISPATCHED, {
      id: 'msg-dispatch-twr-38',
      fromId: 'person-sophie',
      toId: 'person-mia',
      kind: 'dispatch',
      text: 'TWR-38 is yours, from the Seeblick Resorts email. They export on January 4, so that is the real deadline.',
      refs: ['task-twr-38', 'email-seeblick-csv'],
      readBy: ['person-sophie', 'person-mia'],
    }),
    message(70 * MINUTE, {
      id: 'msg-handoff-stripe',
      fromId: 'agent-jonas-cc',
      toId: 'agent-elif-cursor',
      kind: 'handoff',
      text: STRIPE_HANDOFF,
      refs: ['task-twr-40'],
      readBy: ['person-jonas', 'agent-jonas-cc', 'person-elif', 'agent-elif-cursor'],
    }),
    message(66 * MINUTE, {
      id: 'msg-elif-thanks',
      fromId: 'agent-elif-cursor',
      toId: 'agent-jonas-cc',
      kind: 'chat',
      text: 'Got it. I will keep your signature check as the first step of the handler.',
      refs: ['task-twr-40'],
      readBy: ['person-elif', 'agent-elif-cursor', 'person-jonas', 'agent-jonas-cc'],
    }),
    message(30 * MINUTE, {
      id: 'msg-release-notes',
      fromId: 'person-sophie',
      toId: 'agent-jonas-cc',
      kind: 'chat',
      text: 'When TWR-39 lands, add a line to the release notes about forced sign-outs on token reuse.',
      refs: ['task-twr-39'],
      readBy: ['person-sophie'],
    }),
    message(20 * MINUTE, {
      id: 'msg-freeze',
      fromId: 'person-sophie',
      kind: 'chat',
      text: 'Release freeze for 4.13 starts Monday at 12:00. Anything not merged by then ships in January.',
      refs: [],
      readBy: ['person-sophie', 'person-jonas', 'person-mia'],
    }),
    message(12 * MINUTE, {
      id: 'msg-mia-progress',
      fromId: 'person-mia',
      toId: 'person-sophie',
      kind: 'chat',
      text: 'Seeblick export is down to 14 s locally. The button state is next.',
      refs: ['task-twr-38'],
      readBy: ['person-mia'],
    }),
  ];
}

function seedMemory(ago: Ago): MemoryItem[] {
  const memory = (at: number, fields: Omit<MemoryItem, 'createdAt'>): MemoryItem => ({ ...fields, createdAt: ago(at) });
  const person = (id: ID): MemorySource => ({ type: 'person', id });
  return [
    memory(200 * DAY, {
      id: 'mem-invoice-numbers',
      kind: 'fact',
      authorId: 'person-lukas',
      source: person('person-lukas'),
      areas: ['billing'],
      entities: [file('src/billing/credit-notes.ts')],
      text: 'Invoice numbers run sequentially per property with no gaps, as §11 UStG requires. Never delete a sent invoice; cancel it with a credit note from src/billing/credit-notes.ts.',
    }),
    memory(150 * DAY, {
      id: 'mem-reminder-schedule',
      kind: 'convention',
      authorId: 'person-sophie',
      source: person('person-sophie'),
      areas: ['notifications'],
      entities: [],
      text: 'Payment reminders go out 7, 14 and 30 days after the due date, in the guest language (German or English). SMS reminders only go to guests who opted in.',
    }),
    memory(120 * DAY, {
      id: 'mem-csv-format',
      kind: 'convention',
      authorId: 'person-mia',
      source: person('person-mia'),
      areas: ['exports'],
      entities: [file('src/export/csv.ts')],
      text: 'CSV exports use a semicolon separator, a decimal comma and a UTF-8 BOM, so spreadsheets set to German open them with umlauts intact.',
    }),
    memory(90 * DAY, {
      id: 'mem-api-rate-limit',
      kind: 'fact',
      authorId: 'person-elif',
      source: person('person-elif'),
      areas: ['api'],
      entities: [],
      text: 'The public API rate limit is 600 requests per minute per workspace; over it, the API answers 429 with a Retry-After header. Integration partners get 1,200.',
    }),
    memory(66 * DAY, {
      id: 'mem-sso-plan',
      kind: 'decision',
      authorId: 'person-sophie',
      source: person('person-sophie'),
      areas: ['auth'],
      entities: [],
      text: 'Oct 14: SAML single sign-on stays Enterprise only. Sign-in with Microsoft accounts over OIDC is planned for Q1 and not built yet; it would live in src/auth/sso/.',
    }),
    memory(60 * DAY, {
      id: 'mem-vat-rates',
      kind: 'fact',
      authorId: 'person-lukas',
      source: person('person-lukas'),
      areas: ['billing'],
      entities: [file('src/billing/tax-rates.ts')],
      text: 'VAT rates live in src/billing/tax-rates.ts, keyed by ISO 3166 alpha-2 country code. Austria (AT) is 20% standard with reduced rates of 10% and 13%. Room nights use 10%.',
    }),
    memory(45 * DAY, {
      id: 'mem-alpenrose-plan',
      kind: 'fact',
      authorId: 'person-sophie',
      source: person('person-sophie'),
      areas: [],
      entities: ['cust-alpenrose'],
      text: 'Alpenrose Hotels is on the Enterprise plan with a 4 business hour response time. Their finance lead is Clara Moser, and month-end close is their busiest week.',
    }),
    memory(37 * DAY, {
      id: 'mem-pdf-worker',
      kind: 'decision',
      authorId: 'person-jonas',
      source: person('person-jonas'),
      areas: ['exports'],
      entities: [file('src/export/pdf-worker.ts'), file('src/export/queue.ts')],
      text: 'PDF invoices render in a streaming worker in src/export/pdf-worker.ts, never on the request thread. Batches over 200 invoices go through the job queue in src/export/queue.ts.',
    }),
    memory(21 * DAY, {
      id: 'mem-csv-timeout',
      kind: 'incident',
      authorId: 'person-mia',
      source: person('person-mia'),
      areas: ['exports'],
      entities: ['cust-seeblick', file('src/export/csv.ts')],
      text: 'Nov 28: the CSV export for Seeblick Resorts timed out at 1,800 rows. The cause was an N+1 query that loaded line items per invoice. Fixed with one join in src/export/csv.ts; the same export now takes 2.1 s.',
    }),
    memory(16 * DAY, {
      id: 'mem-reminder-dupes',
      kind: 'incident',
      authorId: 'person-elif',
      source: person('person-elif'),
      areas: ['notifications'],
      entities: ['cust-lindner', file('src/notify/scheduler.ts')],
      text: 'Dec 3: Gasthof Lindner guests got every payment reminder twice because the reminder job ran on both app instances. Fixed with a Postgres advisory lock in src/notify/scheduler.ts.',
    }),
    memory(8 * DAY, {
      id: 'mem-release-4-12',
      kind: 'summary',
      authorId: 'person-sophie',
      source: { type: 'task', id: 'task-twr-37' },
      areas: ['api', 'billing'],
      entities: ['task-twr-37'],
      text: 'Release 4.12 went out on Dec 11 with TWR-37: the guest country now comes from the booking channel instead of the front desk form.',
    }),
    memory(SEEBLICK_TRIAGED, {
      id: 'mem-seeblick-export',
      kind: 'fact',
      authorId: 'person-sophie',
      source: { type: 'email', id: 'email-seeblick-csv' },
      areas: ['exports', 'dashboard'],
      entities: ['cust-seeblick'],
      text: 'Seeblick Resorts exports a full month of invoices from the dashboard on the first working day: 3 properties, about 5,400 invoices. Repeat clicks on the export button create duplicate files.',
    }),
    memory(4 * DAY - 2 * HOUR, {
      id: 'mem-refresh-rotation',
      kind: 'decision',
      authorId: 'person-jonas',
      source: { type: 'task', id: 'task-twr-39' },
      areas: ['auth'],
      entities: ['task-twr-39', file('src/auth/refresh.ts')],
      text: 'Refresh tokens rotate on every use. Reusing an old refresh token revokes the whole token family and signs out every session in it. Access tokens live 15 minutes.',
    }),
    memory(3 * DAY - 3 * HOUR, {
      id: 'mem-stripe-retries',
      kind: 'convention',
      authorId: 'person-elif',
      source: { type: 'task', id: 'task-twr-40' },
      areas: ['api', 'billing'],
      entities: ['task-twr-40', file('src/api/webhooks/retry.ts')],
      text: 'Stripe webhooks retry with exponential backoff starting at 30 s, at most 6 attempts. After the 6th failure the event goes to the stripe_dead_letters table for manual replay.',
    }),
    memory(30 * MINUTE, {
      id: 'mem-dashboard-export-session',
      kind: 'summary',
      authorId: 'person-mia',
      source: { type: 'agent', id: 'agent-mia-cursor' },
      areas: ['dashboard', 'exports'],
      entities: ['task-twr-38', file('web/dashboard/ExportButton.tsx'), file('src/export/csv.ts')],
      text: MIA_EXPORT_SUMMARY,
    }),
  ];
}

function seedActivity(ago: Ago): Activity[] {
  const activity = (at: number, fields: Omit<Activity, 'at'>): Activity => ({ ...fields, at: ago(at) });
  const seeblick = 'CSV export from the dashboard is still slow';
  return [
    activity(SEEBLICK_RECEIVED, {
      id: 'act-email-seeblick',
      type: 'email',
      actorId: 'cust-seeblick',
      text: `Email from Katharina Wimmer at Seeblick Resorts: ${seeblick}`,
      refs: ['email-seeblick-csv'],
    }),
    activity(SEEBLICK_TRIAGED, {
      id: 'act-triage-seeblick',
      type: 'triage',
      actorId: 'tower',
      text: `Triaged "${seeblick}" into 1 ask`,
      refs: ['email-seeblick-csv', 'triage-seeblick-csv'],
    }),
    activity(SEEBLICK_DISPATCHED, {
      id: 'act-dispatch-twr-38',
      type: 'dispatch',
      actorId: 'person-sophie',
      text: `Sophie Gruber dispatched TWR-38 from "${seeblick}"`,
      refs: ['email-seeblick-csv', 'task-twr-38'],
    }),
    activity(95 * MINUTE, {
      id: 'act-session-jonas',
      type: 'session',
      actorId: 'agent-jonas-cc',
      text: "Jonas's Claude Code started a session in ledgerline",
      refs: ['agent-jonas-cc'],
    }),
    activity(80 * MINUTE, {
      id: 'act-session-elif',
      type: 'session',
      actorId: 'agent-elif-cursor',
      text: "Elif's Cursor started a session in ledgerline",
      refs: ['agent-elif-cursor'],
    }),
    activity(70 * MINUTE, {
      id: 'act-handoff-stripe',
      type: 'message',
      actorId: 'agent-jonas-cc',
      text: `Jonas's Claude Code to Elif's Cursor: ${truncate(STRIPE_HANDOFF, 100)}`,
      refs: ['msg-handoff-stripe'],
    }),
    activity(52 * MINUTE, {
      id: 'act-session-mia',
      type: 'session',
      actorId: 'agent-mia-cursor',
      text: "Mia's Cursor started a session in ledgerline",
      refs: ['agent-mia-cursor'],
    }),
    activity(38 * MINUTE, {
      id: 'act-email-lindner',
      type: 'email',
      actorId: 'cust-lindner',
      text: 'Email from Markus Lindner at Gasthof Lindner: Sign in with our Microsoft accounts?',
      refs: ['email-lindner-sso'],
    }),
    activity(30 * MINUTE, {
      id: 'act-memory-mia',
      type: 'memory',
      actorId: 'person-mia',
      text: `Mia Hofer remembered: ${truncate(MIA_EXPORT_SUMMARY, 100)}`,
      refs: ['mem-dashboard-export-session'],
    }),
    activity(25 * MINUTE, {
      id: 'act-edit-mia-csv',
      type: 'edit',
      actorId: 'agent-mia-cursor',
      text: "Mia's Cursor edited src/export/csv.ts",
      refs: ['agent-mia-cursor', 'claim-mia-twr-38'],
    }),
    activity(4 * MINUTE, {
      id: 'act-edit-jonas',
      type: 'edit',
      actorId: 'agent-jonas-cc',
      text: "Jonas's Claude Code edited src/auth/token-family.ts",
      refs: ['agent-jonas-cc', 'claim-jonas-twr-39'],
    }),
    activity(2 * MINUTE, {
      id: 'act-prompt-mia',
      type: 'prompt',
      actorId: 'agent-mia-cursor',
      text: "Mia's Cursor: Speed up the dashboard CSV export: format dates on the server and stream rows",
      refs: ['agent-mia-cursor', 'claim-mia-twr-38'],
    }),
    activity(1 * MINUTE, {
      id: 'act-edit-elif',
      type: 'edit',
      actorId: 'agent-elif-cursor',
      text: "Elif's Cursor edited src/api/webhooks/retry.ts",
      refs: ['agent-elif-cursor', 'claim-elif-twr-40'],
    }),
  ];
}
