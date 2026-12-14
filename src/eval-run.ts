// npm run eval:run -- claude-opus-5-5 claude-sonnet-5-5 claude-haiku-5-5
// Runs every case through the production path (extract → verify → diff) and saves what came out.
// This costs money. The Python code in evals/ scores the results; it never calls the API.
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { describe, diff } from './diff.ts';
import type { EvalCase } from './eval-types.ts';
import { extractorFor, type LlmCall, type RawPrice } from './extract.ts';
import { verify, type Reading } from './verify.ts';

const PARALLEL = 4;
const models = process.argv.slice(2);
if (!models.length) throw new Error('Usage: npm run eval:run -- <model> [<model> ...]');
if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is empty.');

const read = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as EvalCase[];
const cases = await read('evals/cases/synthetic.json');
if (existsSync('data/evals/cases.json')) cases.push(...(await read('data/evals/cases.json')));
else console.log('No data/evals/cases.json: only the invented pages are used. Run npm run eval:build for the rest.');

async function runCase(c: EvalCase, model: string) {
  const source = { tool: c.tool, url: '', known: [], mode: 'auto' as const, currency: null, watch: c.watch };
  let call: LlmCall | null = null;
  let error: string | null = null;
  let raw: RawPrice[] | null = null;
  let readings: Reading[] = c.watch.map((w) => ({ key: w.key, status: 'rejected', reason: 'no answer' }));
  try {
    const result = await extractorFor(model)(source, c.text);
    call = result.call;
    raw = result.prices;
    if (result.prices) readings = verify(c.watch, result.prices, c.text);
  } catch (e) {
    error = (e as Error).message.split('\n')[0] ?? 'unknown error';
  }
  return {
    id: c.id, kind: c.kind, error, call, raw,
    prices: readings.map((r) => {
      const expected = c.expected[r.key]!;
      const approved = c.approved[r.key];
      return {
        key: r.key,
        status: r.status,
        value: describe(r),
        expected: describe(expected.status === 'found' ? { ...expected, quote: '' } : expected),
        expected_change: approved ? diff(approved, expected.status === 'found' ? { ...expected, quote: '' } : expected) !== null : null,
        reported_change: approved ? diff(approved, r) !== null : null,
      };
    }),
  };
}

await mkdir('data/evals/results', { recursive: true });
for (const model of models) {
  const queue = [...cases];
  const results: Awaited<ReturnType<typeof runCase>>[] = [];
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let c = queue.shift(); c; c = queue.shift()) results.push(await runCase(c, model));
  }));
  results.sort((a, b) => a.id.localeCompare(b.id));
  await writeFile(`data/evals/results/${model}.json`, JSON.stringify({ model, cases: results }, null, 1));
  const cost = results.reduce((sum, r) => sum + (r.call?.costUsd ?? 0), 0);
  console.log(`${model}: ${results.length} cases, ${results.filter((r) => r.error).length} errors, $${cost.toFixed(3)}`);
}
