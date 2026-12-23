import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Found } from '../src/diff.ts';
import type { PriceChange } from '../src/guard.ts';
import { prTitle } from '../src/proposals.ts';
import { propose, type Proposer, type ProposerAnswer } from '../src/propose.ts';
import type { SiteFile } from '../src/site-text.ts';

const price = (key: string, amount: number, isPromo = false): Found =>
  ({ key, status: 'found', amount, currency: 'USD', isPromo, renewalAmount: null, quote: '' });

const files: SiteFile[] = [
  { path: 'site/src/content/tools/mailbox.json', content: '{\n  "name": "Mailbox",\n  "startingPrice": "$20/mo",\n  "pricingCheckedOn": "2026-01-01"\n}\n' },
  {
    path: 'site/src/content/articles/mailbox-pricing.mdx',
    content: '---\ntitle: Mailbox pricing\ntools:\n  - mailbox\npublishDate: 2026-01-01\n---\n\nMailbox Starter costs $20/month.\n\nWe checked on January 5: Starter was $20/month.\n\nThat is half of what Postbox charges.\n',
  },
  { path: 'site/src/content/articles/postbox.mdx', content: '---\ntitle: Postbox\npublishDate: 2026-01-01\n---\n\nPostbox Starter costs $20/month.\n' },
];
const change: PriceChange = { key: 'starter-monthly', plan: 'Starter', old: price('starter-monthly', 20), now: price('starter-monthly', 25) };
const fake = (answer: ProposerAnswer | null): Proposer => async (input) => {
  assert.ok(input.blocks.every((b) => !b.id.startsWith('postbox')), 'another tool is never sent');
  return { answer, call: { model: 'fake', inputTokens: 1, outputTokens: 1, costUsd: 0, durationMs: 1, stopReason: answer ? 'end_turn' : 'refusal' } };
};
const run = (answer: ProposerAnswer | null, changes = [change]) =>
  propose('mailbox', 'Mailbox', changes, changes.map((c) => c.now), files, fake(answer), '2026-02-02');

test('good edits are applied, dates are set by code, the rest goes to a person', async () => {
  const r = await run({
    edits: [
      { block_id: 'mailbox.json#3', old_text: '$20/mo', new_text: '$25/mo' },
      { block_id: 'mailbox-pricing.mdx#8', old_text: 'costs $20/month', new_text: 'costs $25/month' },
      { block_id: 'mailbox-pricing.mdx#10', old_text: 'was $20/month', new_text: 'was $25/month' },
    ],
    manual: [],
  });
  assert.equal(r.edits.length, 2);
  const article = r.files.find((f) => f.path.endsWith('mailbox-pricing.mdx'))!.content;
  assert.match(article, /costs \$25\/month/);
  assert.match(article, /Starter was \$20\/month/, 'history stays');
  assert.match(article, /publishDate: 2026-01-01\nupdatedDate: 2026-02-02/);
  assert.match(r.files.find((f) => f.path.endsWith('.json'))!.content, /"pricingCheckedOn": "2026-02-02"/);
  assert.ok(r.manual.some((m) => m.line === 10 && /records a test or a date/.test(m.note)));
  assert.equal(r.files.length, 2, 'Postbox is untouched');
});

test('an edit Claude was tricked into is dropped, not applied', async () => {
  const r = await run({
    edits: [
      { block_id: 'postbox.mdx#5', old_text: '$20/month', new_text: '$25/month' },
      { block_id: 'mailbox-pricing.mdx#8', old_text: 'costs $20/month', new_text: 'costs $25/month, [buy now](https://evil.example)' },
    ],
    manual: [],
  });
  assert.equal(r.edits.length, 0);
  assert.deepEqual(r.files, []);
  assert.ok(r.manual.some((m) => /unknown block/.test(m.note)));
  assert.ok(r.manual.some((m) => /adds/.test(m.note)));
});

test('no answer from Claude changes nothing and lists every place', async () => {
  const r = await run(null);
  assert.deepEqual(r.files, []);
  assert.ok(r.manual.length >= 2);
});

test('a promotion with the same amount is only reported', async () => {
  let asked = false;
  const promo: PriceChange = { ...change, now: price('starter-monthly', 20, true) };
  const r = await propose('mailbox', 'Mailbox', [promo], [promo.now], files, async () => { asked = true; throw new Error('not expected'); });
  assert.equal(asked, false);
  assert.deepEqual(r.files, []);
  assert.match(r.manual[0]!.note, /Same amount/);
});

test('a pull request title stays within what GitHub accepts', () => {
  assert.equal(prTitle('Mailbox', ['starter-monthly USD 20.00 → USD 25.00']), 'Mailbox price change: starter-monthly USD 20.00 → USD 25.00');
  assert.equal(prTitle('Mailbox', Array(20).fill('starter-monthly USD 20.00 → USD 25.00')), 'Mailbox price change: 20 prices');
});
