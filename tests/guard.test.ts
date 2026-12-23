import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Found } from '../src/diff.ts';
import { allowedNumbers, checkEdit, type PriceChange } from '../src/guard.ts';
import { blocks, findMentions, money, type SiteFile } from '../src/site-text.ts';

// An invented tool, "Mailbox", on an invented website.
const price = (key: string, amount: number, currency = 'USD'): Found =>
  ({ key, status: 'found', amount, currency, isPromo: false, renewalAmount: null, quote: '' });

const ARTICLE: SiteFile = {
  path: 'site/src/content/articles/mailbox-pricing.mdx',
  content: `---
title: 'Mailbox pricing: what you pay'
description: >-
  Mailbox Starter costs $20/month, or $200/year
  at 1,000 subscribers.
tools:
  - mailbox
updatedDate: 2026-01-01
---

Mailbox has two plans. **Starter** costs $20/month or $200/year,
and Growth costs $50/month.

| Plan | Monthly | Yearly |
|---|---|---|
| Starter | $20/mo | $200/yr (save $40) |

We checked the price on January 5, 2026: Starter was $20/month at checkout.

Starter is about half the price of Growth ($50/month).

![Mailbox billing page showing $20](../../assets/x.png)
`,
};
const TOOL: SiteFile = { path: 'site/src/content/tools/mailbox.json', content: '{\n  "name": "Mailbox",\n  "startingPrice": "$20/mo for Starter"\n}\n' };
const OTHER: SiteFile = { path: 'site/src/content/articles/other.mdx', content: '---\ntitle: Other\n---\n\nPostbox costs $20/month.\n' };

const change: PriceChange = { key: 'starter-monthly', plan: 'Starter', old: price('starter-monthly', 20), now: price('starter-monthly', 25) };
const current = [price('starter-monthly', 25), price('starter-yearly', 250), price('growth-monthly', 50)];
const allowed = allowedNumbers([change], current);
const all = [ARTICLE, TOOL];
const blockOf = (id: string) => [...blocks(ARTICLE), ...blocks(TOOL)].find((b) => b.id === id);
const check = (blockId: string, oldText: string, newText: string) => {
  const block = blockOf(blockId);
  return checkEdit({ blockId, oldText, newText }, block, all.find((f) => f.path === block?.path), [change], allowed);
};

test('amounts are written the way articles write them', () => {
  assert.deepEqual([money(39, 'USD'), money(10.8, 'USD'), money(5389, 'USD'), money(87.2, 'EUR'), money(90, '%')], ['$39', '$10.80', '$5,389', '€87.20', '90%']);
});

test('a folded frontmatter field, a paragraph and a table row are one block each', () => {
  const ids = blocks(ARTICLE).map((b) => b.id);
  assert.ok(ids.includes('mailbox-pricing.mdx#3'), 'description');
  assert.ok(ids.includes('mailbox-pricing.mdx#11'), 'paragraph');
  assert.ok(ids.includes('mailbox-pricing.mdx#16'), 'table row');
  assert.match(blockOf('mailbox-pricing.mdx#3')!.text, /\$200\/year\n  at 1,000/);
  assert.match(blockOf('mailbox-pricing.mdx#11')!.text, /\$200\/year,\nand Growth/);
});

test('only blocks about this tool that quote the old price are found', () => {
  const found = findMentions([ARTICLE, TOOL, OTHER], 'mailbox', 'Mailbox', ['$20'], ['Starter']).map((b) => b.id);
  assert.ok(found.includes('mailbox.json#3'));
  assert.ok(found.includes('mailbox-pricing.mdx#16'));
  assert.ok(!found.some((id) => id.startsWith('other.mdx')), 'another tool at the same price');
});

test('a plain price edit passes', () => {
  assert.equal(check('mailbox-pricing.mdx#11', '**Starter** costs $20/month', '**Starter** costs $25/month'), null);
  assert.equal(check('mailbox.json#3', '"$20/mo for Starter"', '"$25/mo for Starter"'), null);
  assert.equal(check('mailbox-pricing.mdx#3', 'Starter costs $20/month', 'Starter costs $25/month'), null);
});

test('prices over 1,000 are found and may be edited too', () => {
  const file: SiteFile = { path: TOOL.path, content: '{\n  "name": "Mailbox",\n  "plans": [\n    { "plan": "Pro", "yearly": "$1,140" }\n  ]\n}\n' };
  const pro: PriceChange = { key: 'pro-yearly', plan: 'Pro', old: price('pro-yearly', 1140), now: price('pro-yearly', 1254) };
  const [block] = findMentions([file], 'mailbox', 'Mailbox', ['$1,140'], ['Pro']);
  assert.equal(block?.line, 4);
  const edit = { blockId: block!.id, oldText: '"yearly": "$1,140"', newText: '"yearly": "$1,254"' };
  assert.equal(checkEdit(edit, block, file, [pro], allowedNumbers([pro], [])), null);
});

test('a saving computed by code may be written; an invented one may not', () => {
  assert.equal(check('mailbox-pricing.mdx#16', '| $20/mo | $200/yr (save $40) |', '| $25/mo | $250/yr (save $50) |'), null);
  assert.match(check('mailbox-pricing.mdx#16', '| $20/mo | $200/yr (save $40) |', '| $25/mo | $250/yr (save $45) |')!, /45 is not on the pricing page/);
});

test('history, screenshots and dates stay as written', () => {
  assert.match(check('mailbox-pricing.mdx#18', 'Starter was $20/month', 'Starter was $25/month')!, /records a test or a date/);
  assert.match(check('mailbox-pricing.mdx#22', 'showing $20', 'showing $25')!, /records a test or a date/);
});

test('an edit cannot add a link, HTML or break the frontmatter', () => {
  assert.match(check('mailbox-pricing.mdx#11', '** costs $20/month', '** costs [$25/month](https://evil.example)')!, /adds/);
  assert.match(check('mailbox-pricing.mdx#11', '** costs $20/month', '** costs <b>$25</b>/month')!, /adds "<"/);
  assert.match(check('mailbox-pricing.mdx#3', 'Starter costs $20/month', "Starter costs $25/month, it's")!, /frontmatter/);
});

test('the old text must exist exactly once and actually change the price', () => {
  assert.equal(check('mailbox-pricing.mdx#11', 'costs $30/month', 'costs $25/month'), 'old text is not in the block');
  assert.equal(check('mailbox-pricing.mdx#11', '$20/month', '$25/month'), null, 'unique in its block is enough');
  assert.equal(check('mailbox-pricing.mdx#11', 'costs', 'costs only'), 'old text is not unique in the block');
  assert.equal(check('mailbox-pricing.mdx#11', 'and Growth costs $50/month', 'and Growth costs $25/month'), 'does not replace an old price with its new one');
  assert.equal(check('mailbox-pricing.mdx#11', '** costs $20/month', '** costs $20/month'), 'nothing changes');
  assert.equal(checkEdit({ blockId: 'x#1', oldText: 'a', newText: 'b' }, undefined, undefined, [change], allowed), 'unknown block');
});
