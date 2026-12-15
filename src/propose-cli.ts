// npm run propose -- kit creator-1000-monthly=45
// Dry run on the local copy of the website: pretends a watched price changed, asks Claude for edits,
// runs the guards and prints what the pull request would contain. Writes nothing.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openDb } from './db.ts';
import type { Found } from './diff.ts';
import type { PriceChange } from './guard.ts';
import { propose, proposeWithClaude } from './propose.ts';
import { ARTICLES_DIR, TOOLS_DIR, type SiteFile } from './site-text.ts';
import { loadSources } from './sources.ts';

const [tool, ...pretend] = process.argv.slice(2);
if (!tool || !pretend.length) throw new Error('Usage: npm run propose -- kit creator-1000-monthly=45');
const siteDir = process.env.SITE_DIR ?? '../affiliate';

export async function localSiteFiles(dir: string): Promise<SiteFile[]> {
  const files: SiteFile[] = [];
  for (const sub of [TOOLS_DIR, ARTICLES_DIR]) {
    for (const name of await readdir(join(dir, sub))) {
      files.push({ path: `${sub}/${name}`, content: (await readFile(join(dir, sub, name), 'utf8')).replace(/\r\n/g, '\n') });
    }
  }
  return files;
}

const source = (await loadSources()).find((s) => s.tool === tool);
if (!source?.watch) throw new Error(`No watch list for ${tool}`);
const db = await openDb();
const rows = await db.query<{ key: string; reading: Found }>('SELECT key, reading FROM approved_prices WHERE tool = $1', [tool]);
await db.end();
const current = new Map(rows.rows.map((r) => [r.key, r.reading]));
const changes: PriceChange[] = pretend.map((p) => {
  const [key = '', amount = ''] = p.split('=');
  const old = current.get(key);
  const watch = source.watch!.find((w) => w.key === key);
  if (!old || !watch) throw new Error(`No approved price ${tool} ${key}`);
  const now = { ...old, amount: Number(amount) };
  current.set(key, now);
  return { key, plan: watch.plan, old, now };
});

const toolJson = JSON.parse((await readFile(join(siteDir, TOOLS_DIR, `${tool}.json`), 'utf8'))) as { name: string };
const result = await propose(tool, toolJson.name, changes, [...current.values()], await localSiteFiles(siteDir), proposeWithClaude);

console.log(`\n${result.edits.length} edits in ${result.files.length} files`);
for (const e of result.edits) console.log(`  ${e.path.split('/').pop()}\n    - ${e.oldText.replace(/\n/g, '⏎')}\n    + ${e.newText.replace(/\n/g, '⏎')}`);
console.log(`\n${result.manual.length} for a person:`);
for (const m of result.manual) console.log(`  ${m.path.split('/').pop()}:${m.line}  ${m.note}`);
if (result.call) console.log(`\nClaude: ${result.call.inputTokens} in, ${result.call.outputTokens} out, $${result.call.costUsd.toFixed(4)}, ${(result.call.durationMs / 1000).toFixed(1)} s`);
