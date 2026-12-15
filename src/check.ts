// npm run check -- kit      one or more sources
// npm run check -- --all    every automatic source that has a watch list
// --date=YYYY-MM-DD          pretend the run happens on that day (end-to-end test of the two-day rule)
import { chromium } from 'playwright';
import { checkSource } from './check-source.ts';
import { openDb } from './db.ts';
import { describe } from './diff.ts';
import { extractWithClaude } from './extract.ts';
import { readPage } from './page.ts';
import { loadSources } from './sources.ts';

const dateArg = process.argv.find((a) => a.startsWith('--date='))?.slice(7);
const args = process.argv.slice(2).filter((a) => !a.startsWith('--date='));
if (!args.length) throw new Error('Usage: npm run check -- kit   or   npm run check -- --all');
const ready = (await loadSources()).filter((s) => s.mode === 'auto' && s.watch?.length);
const sources = args.includes('--all') ? ready : ready.filter((s) => args.includes(s.tool));
const unknown = args.filter((a) => a !== '--all' && !ready.some((s) => s.tool === a));
if (unknown.length) throw new Error(`No automatic source with a watch list: ${unknown.join(', ')}`);
if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is empty. Paste the key into .env and save the file.');

const db = await openDb();
const browser = await chromium.launch();
const today = dateArg ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Ljubljana' }).format(new Date());
let failed = false;
let cost = 0;
for (const source of sources) {
  const r = await checkSource(source, { db, read: (s) => readPage(browser, s), extract: extractWithClaude, today });
  failed ||= r.outcome === 'failed';
  cost += r.call?.costUsd ?? 0;
  console.log(`\n${r.tool}: ${r.outcome}${r.detail ? ` – ${r.detail}` : ''}`);
  console.log(r.call
    ? `  Claude: ${r.call.inputTokens} in, ${r.call.outputTokens} out, $${r.call.costUsd.toFixed(4)}, ${(r.call.durationMs / 1000).toFixed(1)} s`
    : '  Claude: not called');
  for (const p of r.readings) console.log(`  ${p.key.padEnd(24)} ${describe(p)}${p.status === 'found' ? `   « ${p.quote} »` : ''}`);
  for (const c of r.changes) console.log(`  CHANGE ${c.key}: ${c.oldValue} → ${c.newValue} [${c.state}${c.reason ? `: ${c.reason}` : ''}]`);
  if (r.unapproved.length) console.log(`  Not approved yet: compare with ${source.url}, then npm run approve -- ${r.tool}`);
}
console.log(`\nTotal: ${sources.length} sources, $${cost.toFixed(4)}`);
await browser.close();
await db.end();
if (failed) process.exitCode = 1;
