import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const { nodes } = JSON.parse(await readFile(new URL('../n8n/daily-price-check.json', import.meta.url), 'utf8')) as { nodes: { name: string; parameters: { jsCode?: string } }[] };
const write = new Function('$input', nodes.find((n) => n.name === 'Write messages')!.parameters.jsCode!) as
  (input: unknown) => { json: { telegram: { text: string } } }[];
const messages = (result: object) =>
  write({ first: () => ({ json: { date: '2026-01-05', sources: [], closed: [], proposals: [], errors: [], costUsd: 0.1, ...result } }) }).map((m) => m.json.telegram.text);

const change = (i: number) => ({ key: `standard-${i}0000-yearly`, oldValue: 'USD 1933.00', newValue: 'USD 2126.30', quote: 'x'.repeat(300), state: 'confirmed' });
const many = Array.from({ length: 80 }, (_, i) => change(i));
/** Telegram takes 4096 characters; the answer to a button press is added to a message later, so it needs some room. */
const LIMIT = 3900;

test('a price list that moves as a whole still fits into one Telegram message', () => {
  const manual = Array.from({ length: 60 }, (_, i) => ({ path: 'a/b/mailbox-pricing.mdx', line: i, note: 'still quotes $1,933; check it', text: '' }));
  const proposal = { tool: 'mailbox', proposalId: '7', headSha: 'abcdef1234567', prUrl: 'https://github.com/o/r/pull/7', changes: many, edits: 80, manual };
  const [summary, opened, byHand] = messages({
    sources: [{ tool: 'mailbox', outcome: 'ok', detail: '', changes: many }, { tool: 'postbox', outcome: 'ok', detail: '', changes: [] }],
    proposals: [{ ...proposal, status: 'opened' }, { ...proposal, status: 'manual' }],
  });
  for (const text of [summary!, opened!, byHand!]) {
    assert.ok(text.length <= LIMIT, `${text.length} characters`);
    assert.match(text, /standard-00000-yearly: USD 1933\.00 → USD 2126\.30/);
    assert.match(text, /… and \d+ more/);
  }
  assert.match(summary!, /1 of 2 unchanged/);
  assert.match(opened!, /80 edits by code[\s\S]*60 places for you[\s\S]*pull\/7$/);
  assert.match(byHand!, /npm run approve -- mailbox$/);
});

test('when everything fails, every tool is still named', () => {
  const tools = Array.from({ length: 17 }, (_, i) => `tool-${i}`);
  const texts = messages({
    sources: tools.map((tool) => ({ tool, outcome: 'needs_review', detail: 'could not open view '.repeat(30), changes: many })),
    errors: [{ tool: 'tool-1', step: 'read prices', error: 'y'.repeat(9_000) }],
  });
  for (const text of texts) assert.ok(text.length <= 4096, `${text.length} characters`);
  for (const tool of tools) assert.ok(texts[0]!.includes(`${tool} –`), tool);
});

test('a short list is shown in full', () => {
  const [summary] = messages({ sources: [{ tool: 'mailbox', outcome: 'ok', detail: '', changes: many.slice(0, 3) }] });
  assert.equal(summary!.match(/confirmed/g)?.length, 3);
  assert.doesNotMatch(summary!, /more/);
});
