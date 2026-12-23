// Prices code reads or adds up itself. A table cell and a sum leave nothing to interpret, so Claude is not asked for them.
import type { Watch } from './sources.ts';
import type { Reading } from './verify.ts';

type Found = Extract<Reading, { status: 'found' }>;

export const isReadByCode = (w: Watch) => Boolean(w.cell || w.twelveTimes);

/** One cell of a Markdown table. The row must be there exactly once and hold nothing but a price: "C$10" is not "$10". */
export function readCell(key: string, cell: { row: string; column: string }, view: string): Reading {
  const hits: { value: string; row: string[] }[] = [];
  let heading: string[] = [];
  for (const line of view.split('\n')) {
    const cells = line.startsWith('|') ? line.split('|').slice(1, -1).map((c) => c.trim()) : [];
    // The first line of every table is its heading.
    if (!cells.length || !heading.length) heading = cells;
    else if (cells[0] === cell.row) hits.push({ value: cells[heading.indexOf(cell.column)] ?? '', row: cells });
  }
  const [hit] = hits;
  if (!hit) return { key, status: 'not_found' };
  if (hits.length > 1) return { key, status: 'rejected', reason: `${hits.length} table rows start with "${cell.row}"` };
  const m = hit.value.match(/^\\?([$€])(\d[\d,]*(?:\.\d+)?)$/);
  if (!m) return { key, status: 'rejected', reason: `"${hit.value}" under "${cell.column}" is not a price` };
  return {
    key, status: 'found', amount: Number(m[2]!.replace(/,/g, '')), currency: m[1] === '$' ? 'USD' : 'EUR',
    isPromo: false, renewalAmount: null, quote: hit.row.join(' | '),
  };
}

const cents = (n: number) => Number(n.toFixed(2));

/** A part that was not read leaves the result unread too, for the same reason. */
function unread(key: string, name: string, part: Reading | undefined): Reading | null {
  if (part?.status === 'found') return null;
  if (part?.status === 'not_found') return { key, status: 'not_found' };
  return { key, status: 'rejected', reason: `"${name}" is needed for this price: ${part?.reason ?? 'it is not on the watch list'}` };
}

/** Base price + extra, e.g. Brevo Starter $9 + $8 for 10,000 emails. */
export function addTo(baseKey: string, base: Reading | undefined, extra: Reading): Reading {
  const { key } = extra;
  if (extra.status !== 'found') return extra;
  const problem = unread(key, baseKey, base);
  if (problem) return problem;
  const b = base as Found;
  if (b.currency !== extra.currency) return { key, status: 'rejected', reason: `${b.currency} and ${extra.currency} cannot be added` };
  return {
    ...extra,
    amount: cents(b.amount + extra.amount),
    isPromo: b.isPromo || extra.isPromo,
    renewalAmount: b.renewalAmount === null ? null : cents(b.renewalAmount + extra.amount),
    quote: `${b.quote} + ${extra.quote}`,
  };
}

/** A year of monthly payments, e.g. beehiiv "$69/mo billed yearly" is $828 a year. */
export function twelveTimes(key: string, monthlyKey: string, monthly: Reading | undefined): Reading {
  const problem = unread(key, monthlyKey, monthly);
  if (problem) return problem;
  const m = monthly as Found;
  return {
    ...m, key, amount: cents(m.amount * 12),
    renewalAmount: m.renewalAmount === null ? null : cents(m.renewalAmount * 12),
    quote: `12 × ${m.quote}`,
  };
}
