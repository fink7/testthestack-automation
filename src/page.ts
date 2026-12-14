// Reads a pricing page the polite way: robots.txt respected, no attempt to get around bot protection.
import { createHash } from 'node:crypto';
import type { Browser } from 'playwright';
import robotsParser from 'robots-parser';
import type { Source } from './sources.ts';

const AGENT = 'TestTheStackPriceMonitor';
const CHALLENGE = /just a moment|verify you are human|access denied|are you a robot|captcha|unusual traffic|attention required/i;
const MAX_LENGTH = 120_000;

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

/** Keeps the lines from `start` up to `end`. Returns null if the page no longer has these lines. */
export function cutSection(text: string, section?: { start: string; end: string }): string | null {
  const lines = clean(text);
  if (!section) return lines.join('\n');
  const from = lines.indexOf(section.start);
  const to = lines.indexOf(section.end, from + 1);
  return from < 0 || to < 0 ? null : lines.slice(from, to).join('\n');
}

export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** The page could not be read reliably. This is never the same as "no change". */
export class UnreadablePage extends Error {}

export async function readPage(browser: Browser, source: Source): Promise<string> {
  const robots = await robotsStatus(source.url);
  if (robots !== 'allowed') throw new UnreadablePage(`robots.txt: ${robots}`);

  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 1000 } });
  try {
    const page = await context.newPage();
    const res = await page.goto(source.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    if (!res?.ok()) throw new UnreadablePage(`HTTP ${res?.status() ?? 'no response'}`);
    await page.waitForTimeout(source.waitMs ?? 6_000);

    const parts: string[] = [];
    for (const view of source.views ?? [{ name: 'default' }]) {
      if (view.click) {
        await page.getByText(view.click, { exact: true }).first().click({ timeout: 10_000 });
        await page.waitForTimeout(Math.min(source.waitMs ?? 1_500, 1_500));
      }
      const body = await page.locator('body').innerText();
      if (isChallenge(await page.title(), body)) throw new UnreadablePage('bot check instead of the page');
      const text = cutSection(body, source.section);
      if (text === null) throw new UnreadablePage(`pricing section not found in view "${view.name}"; the page layout changed`);
      if (!/\d/.test(text)) throw new UnreadablePage(`no numbers in view "${view.name}"`);
      parts.push(`=== VIEW: ${view.name} ===\n${text}`);
    }
    const text = parts.join('\n\n');
    if (text.length > MAX_LENGTH) throw new UnreadablePage(`text too long (${text.length}); set a section`);
    return text;
  } finally {
    await context.close();
  }
}
