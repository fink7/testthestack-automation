// Plain code decides whether to believe what Claude reported.
import { containsAmount, normalize } from './amount.ts';
import { addTo, readCell, twelveTimes } from './by-code.ts';
import type { RawPrice } from './extract.ts';
import type { Watch } from './sources.ts';

export type Reading =
  | { key: string; status: 'found'; amount: number; currency: string; isPromo: boolean; renewalAmount: number | null; quote: string }
  | { key: string; status: 'not_found' }
  | { key: string; status: 'rejected'; reason: string };

const MAX_QUOTE = 400;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function verify(watch: Watch[], prices: RawPrice[], pageText: string): Reading[] {
  // Each view is searched on its own, so a quote cannot be stitched together from two of them.
  const views = [...pageText.matchAll(/^=== VIEW: (.*) ===\n([\s\S]*?)(?=\n\n=== VIEW: |$(?![\s\S]))/gm)].map((m) => ({ name: m[1], lines: m[2]!, text: normalize(m[2]!) }));

  const checkAnswer = ({ key, plan, view, mustSay, viewMustNotSay }: Watch): Reading => {
    const onPage = (quote: string) => views.some((v) => (!view || v.name === view) && v.text.includes(normalize(quote)));
    const reject = (reason: string): Reading => ({ key, status: 'rejected', reason });
    const answers = prices.filter((p) => p.key === key);
    const p = answers[0];
    if (!p || answers.length > 1) return reject(`${answers.length} answers for this price`);
    if (p.status === 'not_found') return { key, status: 'not_found' };
    if (p.amount === null || p.amount < 0 || !p.currency || !p.quote) return reject('incomplete answer');
    if (p.quote.length > MAX_QUOTE) return reject('quote too long to prove anything');
    if (!onPage(p.quote)) return reject(view ? `quote is not in the "${view}" view` : 'quote is not on the page');
    if (!containsAmount(p.quote, p.amount, p.currency)) return reject(`quote does not contain ${p.currency} ${p.amount}`);
    if (!new RegExp(`(?<![\\p{L}\\d])${escape(plan)}(?![\\p{L}\\d])`, 'iu').test(normalize(p.quote))) return reject(`quote does not name the plan "${plan}"`);
    if (mustSay && !normalize(p.quote).toLowerCase().includes(mustSay.toLowerCase())) return reject(`quote does not say "${mustSay}"`);
    if (viewMustNotSay && views.some((v) => v.name === view && v.text.toLowerCase().includes(viewMustNotSay.toLowerCase()))) return reject(`the "${view}" view says "${viewMustNotSay}", so it is in the wrong state`);
    if (p.renewal_amount !== null) {
      if (!p.renewal_quote || !onPage(p.renewal_quote)) return reject('renewal quote is not on the page');
      if (!containsAmount(p.renewal_quote, p.renewal_amount, p.currency)) return reject('renewal quote does not contain the renewal price');
    }
    return { key, status: 'found', amount: p.amount, currency: p.currency, isPromo: p.is_promo, renewalAmount: p.renewal_amount, quote: normalize(p.quote) };
  };

  const read = new Map<string, Reading>();
  for (const w of watch) {
    if (w.cell) read.set(w.key, readCell(w.key, w.cell, views.find((v) => !w.view || v.name === w.view)?.lines ?? ''));
    else if (!w.twelveTimes) read.set(w.key, checkAnswer(w));
  }
  return watch.map((w) => {
    if (w.twelveTimes) return twelveTimes(w.key, w.twelveTimes, read.get(w.twelveTimes));
    const own = read.get(w.key)!;
    return w.plus ? addTo(w.plus, read.get(w.plus), own) : own;
  });
}
