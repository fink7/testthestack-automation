import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { RawPrice } from '../src/extract.ts';
import { cutSection } from '../src/page.ts';
import type { Watch } from '../src/sources.ts';
import { verify } from '../src/verify.ts';

// An invented vendor whose price list gives a base price and, in a table, the extra for more emails.
const PAGE = `=== VIEW: base prices ===
| Plan | Monthly | Yearly total |
| --- | --- | --- |
| Basic | \\$9.00 | \\$97.00 |

=== VIEW: Basic emails ===
#### Recurring email credits
| Volume | Monthly | Yearly total |
| --- | --- | --- |
| 5,001–10,000 | \\$8.00 | \\$86.00 |
| 10,001–15,000 | C$16.00 | \\$1,173.50 |

=== VIEW: doubled ===
| Volume | Monthly |
| --- | --- |
| 5,001–10,000 | $8.00 |

| Volume | Monthly |
| --- | --- |
| 5,001–10,000 | $9.00 |`;

const base: Watch = { key: 'basic-monthly', plan: 'Basic', tier: 'base price', billing: 'monthly', unit: 'per month', view: 'base prices' };
const cell = (row: string, column: string, over: Partial<Watch> = {}): Watch =>
  ({ key: 'extra', plan: 'Basic', tier: row, billing: 'monthly', unit: 'per month', view: 'Basic emails', cell: { row, column }, ...over });
const answer = (over: Partial<RawPrice> = {}): RawPrice => ({
  key: 'basic-monthly', status: 'found', amount: 9, currency: 'USD', quote: '| Basic | \\$9.00', is_promo: false, renewal_amount: null, renewal_quote: null, ...over,
});
const read = (watch: Watch[], prices: RawPrice[] = [], page = PAGE) => {
  const r = verify(watch, prices, page).at(-1)!;
  return r.status === 'found' ? `${r.currency} ${r.amount}` : r.status === 'rejected' ? r.reason : r.status;
};

test('code reads a table cell without asking Claude', () => {
  assert.equal(read([cell('5,001–10,000', 'Monthly')]), 'USD 8');
  assert.equal(read([cell('5,001–10,000', 'Yearly total')]), 'USD 86');
  assert.equal(read([cell('10,001–15,000', 'Yearly total')]), 'USD 1173.5');
});

test('a row that is gone is not found; anything unclear is rejected', () => {
  assert.equal(read([cell('15,001–20,000', 'Monthly')]), 'not_found');
  assert.equal(read([cell('5,001–10,000', 'Monthly', { view: 'base prices' })]), 'not_found');
  assert.equal(read([cell('10,001–15,000', 'Monthly')]), '"C$16.00" under "Monthly" is not a price');
  assert.equal(read([cell('5,001–10,000', 'Weekly')]), '"" under "Weekly" is not a price');
  assert.equal(read([cell('5,001–10,000', 'Monthly', { view: 'doubled' })]), '2 table rows start with "5,001–10,000"');
});

test('base price and extra are added by code, with both as evidence', () => {
  const tier = cell('5,001–10,000', 'Monthly', { key: 'basic-10000-monthly', plus: 'basic-monthly' });
  const [, sum] = verify([base, tier], [answer()], PAGE);
  assert.deepEqual(sum, {
    key: 'basic-10000-monthly', status: 'found', amount: 17, currency: 'USD', isPromo: false, renewalAmount: null,
    quote: '| Basic | \\$9.00 + 5,001–10,000 | \\$8.00 | \\$86.00',
  });
  assert.equal(read([base, tier], [answer({ is_promo: true, renewal_amount: 97, renewal_quote: '\\$97.00' })]), 'USD 17');
  assert.equal(verify([tier, base], [answer()], PAGE)[0]?.status, 'found', 'the order of the watch list does not matter');
});

test('a sum is never made from a base price that was not read', () => {
  const tier = cell('5,001–10,000', 'Monthly', { plus: 'basic-monthly' });
  assert.equal(read([base, tier], [answer({ status: 'not_found', amount: null, quote: null })]), 'not_found');
  assert.match(read([base, tier], [answer({ amount: 7 })]), /^"basic-monthly" is needed for this price: quote does not contain USD 7$/);
  assert.match(read([tier]), /it is not on the watch list/);
  const euro = PAGE.replace('\\$9.00', '€9.00');
  assert.equal(read([base, tier], [answer({ currency: 'EUR', quote: '| Basic | €9.00' })], euro), 'EUR and USD cannot be added');
});

test('a yearly total is twelve monthly payments', () => {
  const total: Watch = { key: 'basic-yearly-total', plan: 'Basic', tier: 'base price', billing: 'yearly', unit: 'total per year', twelveTimes: 'basic-monthly' };
  assert.deepEqual(verify([base, total], [answer()], PAGE)[1], {
    key: 'basic-yearly-total', status: 'found', amount: 108, currency: 'USD', isPromo: false, renewalAmount: null, quote: '12 × | Basic | \\$9.00',
  });
  assert.equal(read([base, total], [answer({ status: 'not_found', amount: null, quote: null })]), 'not_found');
});

test('a section can be found step by step, because every currency repeats the same headings', () => {
  const list = '### EUR\n#### Basic\n€9\n#### Plus\n### USD\n#### Basic\n$9\n#### Plus\n$18\n### GBP';
  assert.equal(cutSection(list, { start: ['### USD', '#### Basic'], end: '#### Plus' }), '#### Basic\n$9');
  assert.equal(cutSection(list, { start: '#### Basic', end: '#### Plus' }), '#### Basic\n€9');
  assert.equal(cutSection(list, { start: ['### GBP', '#### Basic'], end: '#### Plus' }), null);
  assert.equal(cutSection(list, { start: ['### USD', '#### Plus'], end: '#### Basic' }), null);
});
