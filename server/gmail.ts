import { AuthenticationFailure, ImapFlow, type FetchMessageObject, type SearchObject } from 'imapflow';
import { simpleParser, type AddressObject } from 'mailparser';
import type { InboundEmail, TowerEngineApi } from '../core/types';
import { MAX_EMAIL_BODY } from './schemas';

const POLL_INTERVAL_MS = 30_000;
const LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000;
const MAX_PER_POLL = 50;
const MAX_SOURCE_BYTES = 2 * 1024 * 1024;

interface GmailCredentials {
  user: string;
  pass: string;
}

let target: TowerEngineApi | undefined;
let inFlight: Promise<number> | undefined;

export function gmailConfigured(): boolean {
  return credentials() !== undefined;
}

export function startGmail(engine: TowerEngineApi): boolean {
  if (!gmailConfigured()) return false;
  target = engine;
  const poll = () => void pollNow().catch(logPollError);
  poll();
  setInterval(poll, POLL_INTERVAL_MS);
  return true;
}

export function pollNow(): Promise<number> {
  const creds = credentials();
  if (!target || !creds) return Promise.reject(new Error('Gmail is not connected.'));
  inFlight ??= pollOnce(target, creds).finally(() => {
    inFlight = undefined;
  });
  return inFlight;
}

function credentials(): GmailCredentials | undefined {
  const user = process.env.GMAIL_USER?.trim();
  const pass = process.env.GMAIL_APP_PASSWORD?.replace(/\s+/g, '');
  return user && pass ? { user, pass } : undefined;
}

async function pollOnce(engine: TowerEngineApi, auth: GmailCredentials): Promise<number> {
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth, logger: false });
  await client.connect();
  try {
    await client.mailboxOpen('INBOX', { readOnly: true });
    return await importNew(client, engine);
  } finally {
    await client.logout();
  }
}

async function importNew(client: ImapFlow, engine: TowerEngineApi): Promise<number> {
  const found = await client.search(searchQuery(), { uid: true });
  if (!found || found.length === 0) return 0;
  const envelopes = await client.fetchAll(found, { uid: true, envelope: true }, { uid: true });
  const wanted = envelopes
    .filter(message => !alreadyStored(engine, messageIdOf(message)))
    .map(message => message.uid)
    .sort((a, b) => a - b)
    .slice(-MAX_PER_POLL);
  if (wanted.length === 0) return 0;
  let imported = 0;
  for await (const message of client.fetch(wanted, { uid: true, envelope: true, source: { maxLength: MAX_SOURCE_BYTES } }, { uid: true })) {
    if (!message.source) continue;
    engine.ingestEmail(await toInbound(message.source, messageIdOf(message)));
    imported += 1;
  }
  return imported;
}

function searchQuery(): SearchObject {
  const since = new Date(Date.now() - LOOKBACK_MS);
  const raw = process.env.GMAIL_SEARCH?.trim();
  return raw ? { since, gmraw: raw } : { since };
}

function messageIdOf(message: FetchMessageObject): string {
  return message.envelope?.messageId ?? `imap-uid-${message.uid}`;
}

function alreadyStored(engine: TowerEngineApi, messageId: string): boolean {
  return engine.state.emails.some(email => email.messageId === messageId);
}

async function toInbound(source: Buffer, messageId: string): Promise<InboundEmail> {
  const mail = await simpleParser(source);
  const sender = mail.from?.value[0];
  return {
    from: sender?.address ?? 'unknown@invalid',
    fromName: sender?.name || undefined,
    to: addressText(mail.to),
    subject: mail.subject ?? '',
    body: (mail.text ?? '').trim().slice(0, MAX_EMAIL_BODY),
    receivedAt: mail.date?.getTime() ?? Date.now(),
    messageId,
    source: 'gmail-imap',
  };
}

function addressText(value: AddressObject | AddressObject[] | undefined): string | undefined {
  if (!value) return undefined;
  return Array.isArray(value) ? value.map(entry => entry.text).join(', ') : value.text;
}

export function describeGmailError(error: unknown): string {
  if (error instanceof AuthenticationFailure) {
    return 'Gmail rejected the login. Check GMAIL_USER and GMAIL_APP_PASSWORD in .env, then restart Tower.';
  }
  return error instanceof Error ? `Gmail poll failed: ${error.message}` : 'Gmail poll failed.';
}

function logPollError(error: unknown): void {
  const kind = error instanceof Error ? error.constructor.name : typeof error;
  console.error(`[tower] gmail ${kind}: ${describeGmailError(error)}`);
}
