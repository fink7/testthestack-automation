// Reads a pricing page the polite way: robots.txt respected, no attempt to get around bot protection.
import { createHash } from 'node:crypto';
import type { Browser, Page } from 'playwright';
import robotsParser from 'robots-parser';
import type { Section, Source, View } from './sources.ts';

const AGENT = 'TestTheStackPriceMonitor';
const CHALLENGE = /just a moment|verify you are human|access denied|are you a robot|captcha|unusual traffic|attention required/i;
const MAX_LENGTH = 120_000;
/** Shown while the real price is still on its way, e.g. "Starts at -- / Month" on ActiveCampaign. */
const NOT_LOADED = /^--+$/m;

export const isChallenge = (title: string, text: string) =>
  CHALLENGE.test(title) || (text.length < 1_500 && CHALLENGE.test(text));

export type Robots = 'allowed' | 'disallowed' | 'unavailable';

/** robots.txt missing (4xx) means crawling is allowed; a server or network error means we do not know. */
export async function robotsStatus(url: string): Promise<Robots> {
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

const clean = (text: string) => text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);

/** Keeps the lines from `start` (its last line, if it is a path) up to `end`. Returns null if the page no longer has these lines. */
export function cutSection(text: string, section?: Section): string | null {
  const lines = clean(text);
  if (!section) return lines.join('\n');
  let from = -1;
  for (const line of [section.start].flat()) {
    from = lines.indexOf(line, from + 1);
    if (from < 0) return null;
  }
  const to = lines.indexOf(section.end, from + 1);
  return to < 0 ? null : lines.slice(from, to).join('\n');
}

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** The page could not be read reliably. This is never the same as "no change". */
export class UnreadablePage extends Error {}

/** Brings the page into the state a view describes. Returns false if there was nothing to do. */
async function act(page: Page, view: View): Promise<boolean> {
  const timeout = 10_000;
  try {
    if (view.click) await page.getByText(view.click, { exact: true }).filter({ visible: true }).first().click({ timeout });
    if (view.select) {
      const option = page.locator('option', { hasText: view.select });
      await page.locator('select').filter({ has: option, visible: true }).first().selectOption({ label: view.select }, { timeout });
    }
    if (view.clickSelector) await page.locator(view.clickSelector).filter({ visible: true }).first().click({ timeout });
    if (view.fill) {
      const field = page.getByLabel(view.fill.label, { exact: true }).filter({ visible: true }).first();
      await field.fill(view.fill.value, { timeout });
      await field.press('Enter', { timeout });
    }
  } catch (e) {
    throw new UnreadablePage(`could not open view "${view.name}": ${(e as Error).message.split('\n')[0]}`);
  }
  return Boolean(view.click || view.clickSelector || view.select || view.fill);
}

export async function readPage(browser: Browser, source: Source): Promise<string> {
  const robots = await robotsStatus(source.url);
  if (robots !== 'allowed') throw new UnreadablePage(`robots.txt: ${robots}`);

  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 1000 } });
  try {
    const page = await context.newPage();
    const res = await page.goto(source.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    if (!res?.ok()) throw new UnreadablePage(`HTTP ${res?.status() ?? 'no response'}`);
    const waitMs = source.waitMs ?? 6_000;
    await page.waitForTimeout(waitMs);

    const parts: string[] = [];
    let previous = '';
    for (const view of source.views ?? [{ name: 'default' } as View]) {
      const section = view.section ?? source.section;
      const acted = await act(page, view);
      if (acted) await page.waitForTimeout(Math.min(source.waitMs ?? 1_500, 1_500));
      let body = await page.locator('body').innerText();
      const deadline = Date.now() + 3 * waitMs;
      while (NOT_LOADED.test(cutSection(body, section) ?? '') && Date.now() < deadline) {
        await page.waitForTimeout(500);
        body = await page.locator('body').innerText();
      }
      if (isChallenge(await page.title(), body)) throw new UnreadablePage('bot check instead of the page');
      const text = cutSection(body, section);
      if (text === null) throw new UnreadablePage(`pricing section not found in view "${view.name}"; the page layout changed`);
      // Read as it is, the page would look as if the price had been removed.
      if (NOT_LOADED.test(text)) throw new UnreadablePage(`prices did not load in view "${view.name}"`);
      if (!/\d/.test(text)) throw new UnreadablePage(`no numbers in view "${view.name}"`);
      // A switch that changes nothing would put the wrong prices under this view's name.
      if (acted && text === previous) throw new UnreadablePage(`opening view "${view.name}" changed nothing`);
      previous = text;
      parts.push(`=== VIEW: ${view.name} ===\n${text}`);
    }
    const text = parts.join('\n\n');
    if (text.length > MAX_LENGTH) throw new UnreadablePage(`text too long (${text.length}); set a section`);
    return text;
  } finally {
    await context.close();
  }
}
