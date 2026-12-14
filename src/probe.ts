// Phase 0 feasibility probe: can each official pricing page be read automatically?
//   npm run probe              all sources
//   npm run probe -- kit wix   only these tools
// One page load per source, robots.txt respected, no attempt to get around bot protection.
// Page text goes to data/ (git-ignored); the summary goes to data/<run>/summary.json.
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { hasAmount } from './amount.ts';
import { isChallenge, robotsStatus, type Robots } from './page.ts';
import { loadSources } from './sources.ts';

interface ProbeResult {
  tool: string;
  url: string;
  finalUrl: string;
  robots: Robots;
  status: number | null;
  title: string;
  textLength: number;
  usd: number;
  eur: number;
  knownFound: string[];
  knownMissing: string[];
  challenge: boolean;
  error?: string;
}

const only = process.argv.slice(2);
const all = await loadSources();
const sources = only.length ? all.filter((s) => only.includes(s.tool)) : all.filter((s) => s.mode === 'auto');
const run = new Date().toISOString().replace(/[:.]/g, '-');
const dir = `data/${run}`;
await mkdir(dir, { recursive: true });

const browser = await chromium.launch();
const results: ProbeResult[] = [];

for (const s of sources) {
  const r: ProbeResult = {
    tool: s.tool, url: s.url, finalUrl: s.url, robots: await robotsStatus(s.url), status: null, title: '',
    textLength: 0, usd: 0, eur: 0, knownFound: [], knownMissing: s.known, challenge: false,
  };
  if (r.robots === 'allowed') {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    try {
      const res = await page.goto(s.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      r.status = res?.status() ?? null;
      await page.waitForTimeout(6_000); // client-side prices
      const text = await page.locator('body').innerText();
      r.finalUrl = page.url();
      r.title = await page.title();
      r.textLength = text.length;
      r.usd = (text.match(/\$\s?\d/g) ?? []).length;
      r.eur = (text.match(/€\s?\d|\d\s?€/g) ?? []).length;
      r.knownFound = s.known.filter((k) => hasAmount(text, k));
      r.knownMissing = s.known.filter((k) => !hasAmount(text, k));
      r.challenge = isChallenge(r.title, text);
      await writeFile(`${dir}/${s.tool}.txt`, text);
      await page.screenshot({ path: `${dir}/${s.tool}.jpg`, type: 'jpeg', quality: 50 });
    } catch (e) {
      r.error = (e as Error).message.split('\n')[0];
    }
    await context.close();
  }
  results.push(r);
  console.log(
    [r.tool.padEnd(15), `robots=${r.robots}`, r.status, `len=${r.textLength}`, `$=${r.usd}`, `€=${r.eur}`,
      `found=${r.knownFound.join(' ') || '-'}`, `missing=${r.knownMissing.join(' ') || '-'}`,
      r.challenge ? 'CHALLENGE' : '', r.finalUrl !== r.url ? `→ ${r.finalUrl}` : '', r.error ?? ''].join(' | '),
  );
}

await browser.close();
await writeFile(`${dir}/summary.json`, JSON.stringify(results, null, 2));
console.log(`\nSaved to ${dir}`);
