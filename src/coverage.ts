// npm run coverage
// Lists amounts the articles attribute to a tool that no watched price explains: higher tiers, new tools, old prices.
// Run it after a new article: each line is either a price to add to the watch list or a number that is not a price.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openDb } from './db.ts';
import type { Found } from './diff.ts';
import { localSiteFiles } from './site-files.ts';
import { belongsTo, blocks, money, TOOLS_DIR } from './site-text.ts';
import { loadSources } from './sources.ts';

const siteDir = process.env.SITE_DIR ?? '../affiliate';
const sources = await loadSources();
const files = await localSiteFiles(siteDir);
const names = new Map<string, string>();
for (const s of sources) {
  const json = JSON.parse(await readFile(join(siteDir, TOOLS_DIR, `${s.tool}.json`), 'utf8')) as { name: string };
  names.set(s.tool, json.name);
}
const db = await openDb();
const approved = await db.query<{ tool: string; reading: Found }>('SELECT tool, reading FROM approved_prices');
await db.end();

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const nameRe = new Map([...names].map(([t, n]) => [t, new RegExp(`(?<![\\p{L}\\d])${escape(n)}(?![\\p{L}\\d])`, 'iu')]));
const AMOUNT = /(?:US)?\$ ?\d[\d,]*(?:\.\d+)?|€ ?\d[\d,]*(?:\.\d+)?|\d[\d,]*(?:\.\d+)? ?€/g;
const normal = (a: string) => {
  const currency = a.includes('€') ? 'EUR' : 'USD';
  return money(Number(a.replace(/[^\d.]/g, '')), currency);
};

let total = 0;
for (const source of sources) {
  const tool = source.tool;
  const name = names.get(tool)!;
  const watched = new Set<string>();
  for (const { reading: r } of approved.rows.filter((a) => a.tool === tool)) {
    watched.add(money(r.amount, r.currency));
    if (r.renewalAmount !== null) watched.add(money(r.renewalAmount, r.currency));
    if (r.key.endsWith('-yearly')) watched.add(money(Number((r.amount / 12).toFixed(2)), r.currency));
  }
  const found = new Map<string, string[]>();
  for (const file of files.filter((f) => belongsTo(f, tool, name))) {
    for (const block of blocks(file)) {
      // A table row or a sentence counts only if it names this tool and no other.
      const pieces = block.text.startsWith('|') ? [block.text] : block.text.split(/(?<=[.!?])\s+/);
      for (const piece of pieces) {
        const own = file.path.endsWith(`${tool}.json`) || nameRe.get(tool)!.test(piece);
        const others = [...nameRe].some(([t, re]) => t !== tool && re.test(piece));
        if (!own || others || /\bchecked\b|!\[/i.test(piece)) continue;
        for (const m of piece.match(AMOUNT) ?? []) {
          const a = normal(m);
          if (watched.has(a) || /^[$€]0$/.test(a)) continue; // free plans are not prices to watch
          const where = `${file.path.split('/').pop()}:${block.line}`;
          found.set(a, [...(found.get(a) ?? []), where]);
        }
      }
    }
  }
  if (!found.size) continue;
  console.log(`\n${tool}${source.mode === 'manual' ? ' (manual source: checked by a person)' : ''}`);
  for (const [a, where] of [...found].sort()) {
    total++;
    console.log(`  ${a.padEnd(10)} ${[...new Set(where)].slice(0, 4).join(', ')}${where.length > 4 ? ` +${where.length - 4}` : ''}`);
  }
}
console.log(`\n${total} amounts no watched price explains. Add real prices to config/sources.json (watch), ignore the rest.`);
