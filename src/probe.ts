// Phase 0 feasibility probe: can each official pricing page be read automatically?
//   npm run probe              all sources
//   npm run probe -- kit wix   only these tools
// One page load per source, robots.txt respected, no attempt to get around bot protection.
// Page text goes to data/ (git-ignored); the summary goes to data/<run>/summary.json.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import robotsParser from 'robots-parser';

interface Source {
  tool: string;
  url: string;
  /** Amounts the website currently publishes for this tool, used as a sanity check. */
  known: string[];
  /** manual = the site does not let us read it automatically; a person checks it. */
  mode: 'auto' | 'manual';
  /** Currency the page shows to us in Europe. Never converted. */
  currency: string | null;
  /** Clicks needed to reach every price the articles quote (phase 1). */
  interactions: string[];
}

interface ProbeResult {
  tool: string;
  url: string;
  finalUrl: string;
  robots: 'allowed' | 'disallowed' | 'unavailable';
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

const AGENT = 'TestTheStackPriceMonitor';
const CHALLENGE = /just a moment|verify you are human|access denied|are you a robot|captcha|unusual traffic|attention required/i;

const only = process.argv.slice(2);
const all = JSON.parse(await readFile('config/sources.json', 'utf8')) as Source[];
const sources = only.length ? all.filter((s) => only.includes(s.tool)) : all.filter((s) => s.mode === 'auto');
const run = new Date().toISOString().replace(/[:.]/g, '-');
const dir = `data/${run}`;
await mkdir(dir, { recursive: true });

/** robots.txt missing (4xx) means crawling is allowed; a server or network error means we do not know. */
async function robotsStatus(url: string): Promise<ProbeResult['robots']> {
  const robotsUrl = new URL('/robots.txt', url).href;
  try {
    const res = await fetch(robotsUrl, { headers: { 'user-agent': AGENT }, signal: AbortSignal.timeout(15_000) });
    if (res.status >= 400 && res.status < 500 && res.status !== 403 && res.status !== 429) return 'allowed';
    if (!res.ok) return 'unavailable';
    return robotsParser(robotsUrl, await res.text()).isAllowed(url, AGENT) === false ? 'disallowed' : 'allowed';
  } catch {
    return 'unavailable';
  }
}

/** Compare amounts without being fooled by "$10" inside "$109" or by "$ 10". */
export function hasAmount(text: string, amount: string): boolean {
  const compact = text.replace(/[\s  ]+/g, ' ').replace(/([$€]) /g, '$1');
  const symbol = amount[0];
  const value = amount.replace(/[$€]/g, '').replaceAll('.', '[.,]');
  if (symbol !== '$' && symbol !== '€') return compact.includes(amount);
  const s = symbol === '$' ? '(?:US)?\\$' : '(?:€|EUR)';
  const v = `${value}(?:[.,]00)?`; // "$9" also matches "$9.00"
  return new RegExp(`${s}${v}(?![.,]?\\d)|(?<![\\d.,])${v} ?${s}`).test(compact);
}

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
      r.challenge = CHALLENGE.test(r.title) || (text.length < 1_500 && CHALLENGE.test(text));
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
