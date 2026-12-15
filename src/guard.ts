// Guardrails 5 and 6: plain code decides whether a proposed edit may go into a pull request.
import { hasAmount } from './amount.ts';
import type { Found } from './diff.ts';
import { money, type Block, type SiteFile } from './site-text.ts';

export interface PriceChange {
  key: string;
  plan: string;
  old: Found;
  now: Found;
}

export interface Edit {
  blockId: string;
  oldText: string;
  newText: string;
}

export interface CheckedEdit extends Edit { path: string }

/** Sentences that record what we did or saw: tests, checkouts, dates. They stay as written. */
const HISTORY = [
  /\bchecked\b/i, /\bour (test|trial|account|new account)\b/i, /\bwe (tested|saw|paid|bought|signed up|tried)\b/i,
  /\bcheckout\b/i, /\bbilling page\b/i, /\binvoice\b/i, /\bscreenshot\b/i, /!\[/,
  /\b(January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}\b/,
  /\b20\d\d-\d\d-\d\d\b/,
];
/** Markup an edit may never add: links, HTML, components, code, images. */
const MARKUP = ['<', '>', '](', 'http', 'www.', '{', '}', '`', '[', ']'];
/** Characters that could break a YAML value in the frontmatter. */
const YAML = ["'", '"', '#', ': '];

const count = (s: string, part: string) => s.split(part).length - 1;
const numbers = (s: string) => (s.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => Number(n.replace(/,/g, '')));

/** Every number an edit may introduce: the new prices and the values code derives from them. */
export function allowedNumbers(changes: PriceChange[], current: Found[]): Set<number> {
  const allowed = new Set<number>();
  const add = (n: number) => { allowed.add(Number(n.toFixed(2))); allowed.add(Math.round(n)); };
  for (const r of [...current, ...changes.map((c) => c.now)]) {
    add(r.amount);
    if (r.renewalAmount !== null) add(r.renewalAmount);
  }
  // A monthly and a yearly price of the same plan: per-month equivalent, yearly saving and saving in percent.
  const byKey = new Map([...current, ...changes.map((c) => c.now)].map((r) => [r.key, r]));
  for (const [key, monthly] of byKey) {
    if (!key.endsWith('-monthly')) continue;
    const yearly = byKey.get(key.replace(/-monthly$/, '-yearly'));
    if (!yearly || yearly.currency !== monthly.currency || yearly.amount <= monthly.amount) continue;
    add(yearly.amount / 12);
    add(monthly.amount * 12 - yearly.amount);
    add((1 - yearly.amount / (monthly.amount * 12)) * 100);
  }
  return allowed;
}

/** The whole sentence or sentences the old text sits in. */
function sentenceAround(block: string, oldText: string): string {
  const start = block.indexOf(oldText);
  const end = start + oldText.length;
  const before = block.slice(0, start).search(/[^.!?|]*$/);
  const after = block.slice(end).search(/[.!?|]/);
  return block.slice(before, after < 0 ? block.length : end + after + 1);
}

/** null = the edit is safe to apply; otherwise the reason it goes to the list of manual work. */
export function checkEdit(edit: Edit, block: Block | undefined, file: SiteFile | undefined, changes: PriceChange[], allowed: Set<number>): string | null {
  if (!block || !file || block.path !== file.path) return 'unknown block';
  const { oldText, newText } = edit;
  if (!oldText.trim() || !newText.trim()) return 'empty text';
  if (oldText === newText) return 'nothing changes';
  if (!block.text.includes(oldText)) return 'old text is not in the block';
  if (count(block.text, oldText) !== 1) return 'old text is not unique in the block';
  if (count(file.content, block.text) !== 1) return 'the block is not unique in the file';
  if (newText.length > oldText.length * 1.5 + 40) return 'new text is much longer than the old one';
  for (const m of MARKUP) if (count(newText, m) > count(oldText, m)) return `new text adds "${m}"`;
  if (block.inFrontmatter) for (const c of YAML) if (count(newText, c) > count(oldText, c)) return `new text adds "${c}" to the frontmatter`;
  const sentence = sentenceAround(block.text, oldText);
  const history = HISTORY.find((h) => h.test(sentence));
  if (history) return `records a test or a date (${history.source}), so it stays as written`;
  const before = new Set(numbers(oldText));
  const invented = numbers(newText).filter((n) => !before.has(n) && !allowed.has(n));
  if (invented.length) return `new number ${invented.join(', ')} is not on the pricing page and not computed by code`;
  const moves = changes.some((c) => {
    const [o, n] = [money(c.old.amount, c.old.currency), money(c.now.amount, c.now.currency)];
    return o !== n && hasAmount(oldText, o) && hasAmount(newText, n);
  });
  if (!moves) return 'does not replace an old price with its new one';
  return null;
}
