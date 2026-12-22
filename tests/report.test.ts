// Weekly report: number check, bot bursts, tool periods and the agent's limits. No database, no API calls:
// the model is a scripted stand-in and the data sources are in memory.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type Anthropic from '@anthropic-ai/sdk';
import type { Pool } from 'pg';
import { LIMITS, ReportError, summaryOf, writeReport, type CreateMessage } from '../src/report/agent.ts';
import { splitBursts, type Click } from '../src/report/clicks.ts';
import { collectNumbers, numbersInText, unsupportedNumbers } from '../src/report/numbers.ts';
import type { SearchSource } from '../src/report/search-console.ts';
import { runTool, type ToolDeps } from '../src/report/tools.ts';

const NOW = new Date('2026-12-21T07:00:00Z');
const click = (ts: string, tool: string, page: string | null = '/kit-pricing/', confirmed: number | null = 1): Click => ({ ts, tool, page, confirmed, placement: confirmed ? 'verdict' : null });

test('numbers in Slovenian and English formats', () => {
  const found = numbersInText('Prikazi 2.670, pozicija 57,7, CTR 0,04 %, $1,234 in 12. 12. 2026\n1. seznam\n[link](https://x.com/a-2025)');
  assert.deepEqual(found.map((n) => n.value), [2670, 57.7, 0.04, 1234, 12, 12, 2026]);
  // A space never groups digits.
  assert.deepEqual(numbersInText('7 120').map((n) => n.value), [7, 120]);
});

test('rounded numbers pass, invented ones do not', () => {
  const data = collectNumbers({ cost: 1.8749, position: 57.66, label: 'Starter $39/mo', period: '2026-12-14' });
  assert.deepEqual(unsupportedNumbers('Strošek 1,87 $, pozicija 57,7, Starter 39 $, 14. 12. 2026', data), []);
  assert.deepEqual(unsupportedNumbers('Rast 25 %, skupaj 96', data), ['25', '96']);
});

test('bursts of 5 clicks in 60 s are bots', () => {
  const rows = [
    click('2026-12-20T10:00:00Z', 'kit'),
    ...[0, 5, 10, 20, 50].map((s) => click(`2026-12-20T11:00:${String(s).padStart(2, '0')}Z`, 'wix')),
    click('2026-12-20T12:00:00Z', 'brevo'),
  ];
  const { real, burst } = splitBursts(rows);
  assert.equal(real.length, 2);
  assert.equal(burst.length, 5);
});

const fakeClicks = (rows: Click[]) => ({ since: async (since: string) => rows.filter((r) => r.ts >= since) });
const deps = (over: Partial<ToolDeps> = {}): ToolDeps => ({ db: {} as Pool, sources: [], clicks: null, search: null, now: () => NOW, ...over });

test('affiliate_clicks compares with the period before', async () => {
  const r = await runTool(deps({ clicks: fakeClicks([
    click('2026-12-10T09:00:00Z', 'kit'),
    click('2026-12-18T09:00:00Z', 'kit'),
    click('2026-12-19T09:00:00Z', 'beehiiv'),
    click('2026-12-19T10:00:00Z', 'wix', null, 0),
  ]) }), 'affiliate_clicks', { days: 7 });
  assert.ok(r.ok);
  const x = r.result as { confirmed_clicks: number; confirmed_clicks_previous_period: number; change_pct: number; unconfirmed_clicks: number; by_tool: { tool: string; previous_period: number }[]; by_placement: unknown };
  assert.equal(x.confirmed_clicks, 2);
  assert.equal(x.confirmed_clicks_previous_period, 1);
  assert.equal(x.change_pct, 100);
  assert.equal(x.unconfirmed_clicks, 1);
  assert.ok(!x.by_tool.some((t) => t.tool === 'wix'));
  assert.deepEqual(x.by_placement, [{ placement: 'verdict', clicks: 2 }]);
  assert.deepEqual(x.by_tool.find((t) => t.tool === 'kit')?.previous_period, 1);
});

test('clicks from before the check are counted apart and give no percentage', async () => {
  const old: Click = { ts: '2026-12-12T09:00:00Z', tool: 'kit', page: '/' }; // row without the new columns
  const r = await runTool(deps({ clicks: fakeClicks([old, click('2026-12-18T09:00:00Z', 'kit')]) }), 'affiliate_clicks', { days: 7 });
  assert.ok(r.ok);
  const x = r.result as Record<string, unknown>;
  assert.equal(x.confirmed_clicks, 1);
  assert.equal(x.confirmed_clicks_previous_period, 0);
  assert.equal(x.before_check_clicks_previous_period, 1);
  assert.equal(x.change_pct, null);
});

test('search periods end 3 days ago and do not overlap', async () => {
  const asked: string[][] = [];
  const search: SearchSource = { query: async (s, e, d) => { asked.push([s, e, String(d)]); return [{ keys: d ? ['https://testthestack.com/kit-pricing/'] : [], clicks: 2, impressions: 400, ctr: 0.005, position: 41.26 }]; } };
  const r = await runTool(deps({ search }), 'search_performance', { days: 7 });
  assert.ok(r.ok);
  assert.deepEqual(asked, [['2026-12-12', '2026-12-18', 'null'], ['2026-12-05', '2026-12-11', 'null'], ['2026-12-12', '2026-12-18', 'page']]);
  const x = r.result as { totals: { ctr_pct: number; position: number }; rows: { page: string }[] };
  assert.equal(x.totals.ctr_pct, 0.5);
  assert.equal(x.totals.position, 41.3);
  assert.equal(x.rows[0]?.page, '/kit-pricing/');
});

test('tool inputs are bounded and missing sources are reported', async () => {
  const big = await runTool(deps(), 'affiliate_clicks', { days: 1000 });
  assert.equal(big.ok, false);
  const none = await runTool(deps(), 'affiliate_clicks', {});
  assert.ok(!none.ok && /not configured/.test(none.error));
  assert.equal((await runTool(deps(), 'drop_table', {})).ok, false);
});

/** A model stand-in that answers from a script and records what it was sent. */
function scripted(...replies: ((req: Anthropic.MessageCreateParamsNonStreaming) => Partial<Anthropic.Message>)[]) {
  const seen: Anthropic.MessageCreateParamsNonStreaming[] = [];
  const create: CreateMessage = async (req) => {
    seen.push(structuredClone(req));
    const reply = replies[Math.min(seen.length - 1, replies.length - 1)]!(req);
    return { usage: { input_tokens: 1000, output_tokens: 500 }, content: [], stop_reason: 'end_turn', ...reply } as Anthropic.Message;
  };
  return { create, seen };
}
const useTool = (name: string, input: unknown) => () => ({ stop_reason: 'tool_use' as const, content: [{ type: 'tool_use', id: `t${Math.random()}`, name, input }] as Anthropic.ContentBlock[] });
const say = (text: string) => () => ({ content: [{ type: 'text', text }] as Anthropic.ContentBlock[] });

test('agent: invented number gets one correction round, then the report is verified', async () => {
  const m = scripted(
    useTool('affiliate_clicks', { days: 7 }),
    say('# Tedensko poročilo\n\n## Povzetek\n\n- Kliki: 2, rast 40 %\n\n## Cene\n\n- nič'),
    say('# Tedensko poročilo\n\n## Povzetek\n\n- Kliki: 2 (prej 1, +100 %)\n\n## Cene\n\n- nič'),
  );
  const calls: number[] = [];
  const r = await writeReport(deps({ clicks: fakeClicks([click('2026-12-12T09:00:00Z', 'kit'), click('2026-12-18T09:00:00Z', 'kit'), click('2026-12-19T09:00:00Z', 'wix')]) }), {
    create: m.create, log: async (c) => { calls.push(c.costUsd); },
  });
  assert.equal(r.verified, true);
  assert.equal(r.steps, 3);
  assert.equal(calls.length, 3);
  assert.equal(r.summary, '- Kliki: 2 (prej 1, +100 %)');
  const fix = m.seen[2]!.messages.at(-1)!;
  assert.match(String(fix.content), /not in any tool result: 40/);
});

test('agent: still wrong after the correction round → returned unverified, with the numbers', async () => {
  const m = scripted(say('## Povzetek\n\n- 17 klikov'));
  const r = await writeReport(deps(), { create: m.create });
  assert.equal(r.verified, false);
  assert.deepEqual(r.unsupported, ['17']);
  assert.equal(r.steps, 1 + LIMITS.maxFixRounds);
});

test('agent: stops after the step limit', async () => {
  const m = scripted(useTool('llm_costs', { days: 7 }));
  await assert.rejects(writeReport(deps(), { create: m.create }), (e: ReportError) => /after 10 steps/.test(e.message));
  assert.equal(m.seen.length, LIMITS.maxSteps);
});

test('agent: stops when the dollar limit is reached', async () => {
  const create: CreateMessage = async () => ({ usage: { input_tokens: 200_000, output_tokens: 0 }, stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'x', name: 'llm_costs', input: {} }] } as unknown as Anthropic.Message);
  await assert.rejects(writeReport(deps(), { create }), (e: ReportError) => /limit/.test(e.message) && e.costUsd >= LIMITS.maxCostUsd);
});

test('agent: a refusal is an error, not an empty report', async () => {
  const m = scripted(() => ({ stop_reason: 'refusal' as const }));
  await assert.rejects(writeReport(deps(), { create: m.create }), /refusal/);
});

test('summary is the Povzetek section only', () => {
  assert.equal(summaryOf('# T\n\n## Povzetek\n\n- a\n- b\n\n## Cene\n\n- c'), '- a\n- b');
});
