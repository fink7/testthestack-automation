// Compares each source in the newest probe run with the previous reading of the same URL:
//   npm run compare
// Shows how much page text changes between runs, and whether any amount changed.
import { existsSync, readFileSync, readdirSync } from 'node:fs';

interface Entry { tool: string; url: string; textLength: number; challenge: boolean; error?: string }

const runs = readdirSync('data').sort().reverse();
const summary = (run: string) => JSON.parse(readFileSync(`data/${run}/summary.json`, 'utf8')) as Entry[];
const lines = (run: string, tool: string) =>
  readFileSync(`data/${run}/${tool}.txt`, 'utf8').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
const AMOUNT = /(?:[$€] ?\d[\d.,]*\d|[$€] ?\d|\d[\d.,]* ?(?:€|\$|EUR|USD))/g;
/** Order matters less than which amounts are on the page, so compare sorted lists. */
const amounts = (l: string[]) => (l.join(' ').match(AMOUNT) ?? []).map((a) => a.replace(/ /g, '')).sort();
const minus = (a: string[], b: string[]) => {
  const left = [...b];
  return a.filter((x) => { const i = left.indexOf(x); if (i < 0) return true; left.splice(i, 1); return false; });
};

const [latest, ...older] = runs;
if (!latest) throw new Error('No probe runs in data/');
for (const e of summary(latest)) {
  const prev = older.find((r) => existsSync(`data/${r}/${e.tool}.txt`) && summary(r).some((o) => o.tool === e.tool && o.url === e.url && !o.challenge));
  if (!prev || e.error || e.challenge) { console.log(`${e.tool.padEnd(15)} | not comparable`, e.error ?? ''); continue; }
  const [now, before] = [lines(latest, e.tool), lines(prev, e.tool)];
  const added = minus(now, before);
  const removed = minus(before, now);
  const up = minus(amounts(now), amounts(before));
  const down = minus(amounts(before), amounts(now));
  console.log([e.tool.padEnd(15), prev.slice(0, 16), `lines +${added.length} -${removed.length}`,
    up.length || down.length ? `AMOUNTS +[${up.join(' ')}] -[${down.join(' ')}]` : 'amounts same'].join(' | '));
  for (const l of [...removed.slice(0, 2).map((x) => `  - ${x}`), ...added.slice(0, 2).map((x) => `  + ${x}`)]) console.log(l.slice(0, 130));
}
