const STOP_WORDS = new Set(
  [
    'a an and are as at be been being but by can could did do does doing for from had has have having he her here hers him his how i if in into is it its just me my no nor not of off on once only or our ours out over own same she should so some such than that the their theirs them then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours also all any both each few more most other about again against further can will shall may might must let get got use using make made want like need fix add',
    'hi hello hey dear thanks thank regards cheers best please ok okay yes',
    'aber alle allem allen aller alles als also am an ans auch auf aus bei beim bin bis bist da damit dann das dass dein deine dem den der des dessen die dies diese diesem diesen dieser dieses doch dort du durch ein eine einem einen einer eines er es etwas euer eure für hab habe haben hat hatte hier ich ihr ihre im in ins ist ja jede jedem jeden jeder jedes kann kein keine können man mein meine mich mir mit muss nach nicht noch nun nur ob oder ohne sehr sein seine sich sie sind so soll sollte sonst um und uns unser unter vom von vor war waren warum was weil welche wenn wer wie wir wird wo zu zum zur über bitte danke hallo gruss gruß grüße',
  ]
    .join(' ')
    .split(' '),
);

function stem(word: string): string {
  if (word.length > 5 && word.endsWith('ing')) return undouble(word.slice(0, -3));
  if (word.length > 4 && word.endsWith('ed')) return undouble(word.slice(0, -2));
  if (word.length > 4 && /(s|x|z|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

function undouble(word: string): string {
  return /([^aeiouslz])\1$/.test(word) ? word.slice(0, -1) : word;
}

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(word => word.length > 1 && !STOP_WORDS.has(word))
    .map(stem);
}

export function termCounts(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}

export function similarity(a: string, b: string): number {
  const left = termCounts(tokenize(a));
  const right = termCounts(tokenize(b));
  if (left.size === 0 || right.size === 0) return 0;
  let dot = 0;
  for (const [term, count] of left) dot += count * (right.get(term) ?? 0);
  if (dot === 0) return 0;
  return Math.min(1, Math.round((dot / (norm(left) * norm(right))) * 10_000) / 10_000);
}

function norm(counts: Map<string, number>): number {
  let sum = 0;
  for (const count of counts.values()) sum += count * count;
  return Math.sqrt(sum);
}

export function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, '');
}
