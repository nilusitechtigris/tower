const DEFAULT_QUERY = 'label:tower -label:tower-sent newer_than:7d';
const SENT_LABEL = 'tower-sent';
const SENT_IDS_KEY = 'TOWER_SENT_IDS';
const MAX_THREADS = 20;
const MAX_REMEMBERED_IDS = 500;
const MAX_BODY_CHARS = 20000;

function towerSettings() {
  const props = PropertiesService.getScriptProperties();
  const url = (props.getProperty('TOWER_PUBLIC_URL') || '').replace(/\/+$/, '');
  const token = props.getProperty('TOWER_TOKEN') || '';
  if (!url || !token) {
    throw new Error('Set TOWER_PUBLIC_URL and TOWER_TOKEN under Project settings, Script properties, then run towerPush again.');
  }
  return { url, token, query: props.getProperty('TOWER_QUERY') || DEFAULT_QUERY, props };
}

function parseAddress(raw) {
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(raw);
  if (!match) return { email: raw.trim(), name: '' };
  return { email: match[2].trim(), name: match[1].trim() };
}

function toInboundEmail(message) {
  const from = parseAddress(message.getFrom());
  return {
    from: from.email,
    fromName: from.name || undefined,
    to: message.getTo(),
    subject: message.getSubject() || '(no subject)',
    body: message.getPlainBody().slice(0, MAX_BODY_CHARS),
    receivedAt: message.getDate().getTime(),
    messageId: message.getHeader('Message-ID') || message.getId(),
    source: 'webhook',
  };
}

function postToTower(settings, email) {
  const response = UrlFetchApp.fetch(`${settings.url}/api/inbound/email`, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: `Bearer ${settings.token}` },
    payload: JSON.stringify(email),
    muteHttpExceptions: true,
  });
  const status = response.getResponseCode();
  if (status < 200 || status >= 300) {
    throw new Error(`Tower answered ${status} for "${email.subject}": ${response.getContentText().slice(0, 200)}`);
  }
}

function towerPush() {
  const settings = towerSettings();
  const sentLabel = GmailApp.getUserLabelByName(SENT_LABEL) || GmailApp.createLabel(SENT_LABEL);
  const sentIds = JSON.parse(settings.props.getProperty(SENT_IDS_KEY) || '[]');
  let pushed = 0;
  for (const thread of GmailApp.search(settings.query, 0, MAX_THREADS)) {
    for (const message of thread.getMessages()) {
      if (sentIds.includes(message.getId()) || message.isInTrash() || message.isDraft()) continue;
      postToTower(settings, toInboundEmail(message));
      sentIds.push(message.getId());
      settings.props.setProperty(SENT_IDS_KEY, JSON.stringify(sentIds.slice(-MAX_REMEMBERED_IDS)));
      pushed += 1;
    }
    thread.addLabel(sentLabel);
  }
  console.log(`Tower push: ${pushed} new messages sent.`);
}

function installTowerTrigger() {
  for (const trigger of ScriptApp.getProjectTriggers()) {
    if (trigger.getHandlerFunction() === 'towerPush') ScriptApp.deleteTrigger(trigger);
  }
  ScriptApp.newTrigger('towerPush').timeBased().everyMinutes(1).create();
  console.log('Tower push runs every minute.');
}
