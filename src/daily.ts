// The daily run n8n starts: read every automatic source, close outdated pull requests, open new ones.
import type { Pool } from 'pg';
import { chromium } from 'playwright';
import { checkSource, type CheckResult } from './check-source.ts';
import type { Extractor } from './extract.ts';
import type { SiteRepo } from './github.ts';
import { UnreadablePage, readPage } from './page.ts';
import type { Proposer } from './propose.ts';
import { closeOutdated, openProposals, type OpenResult } from './proposals.ts';
import { loadSources, type Source } from './sources.ts';

export interface DailyResult {
  date: string;
  sources: Pick<CheckResult, 'tool' | 'outcome' | 'detail' | 'changes'>[];
  closed: string[];
  proposals: OpenResult[];
  /** Step that failed and why, one line each, for the error message in Telegram. */
  errors: { tool: string; step: string; error: string }[];
  costUsd: number;
}

/** Network trouble and server errors are worth another try; a bot check or a changed layout is not. */
export const isTransient = (e: unknown) =>
  !(e instanceof UnreadablePage) || /HTTP 5\d\d|no response|robots\.txt: unavailable|prices did not load/.test((e as Error).message);

export async function withRetries<T>(fn: () => Promise<T>, attempts = 3, delayMs = 5_000): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= attempts || !isTransient(e)) throw e;
      await new Promise((r) => setTimeout(r, delayMs * i));
    }
  }
}

export const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Ljubljana' }).format(new Date());

export async function runDaily(db: Pool, repo: SiteRepo | null, extract: Extractor, proposer: Proposer, date = today(), sources?: Source[]): Promise<DailyResult> {
  const all = sources ?? (await loadSources()).filter((s) => s.mode === 'auto' && s.watch?.length);
  const result: DailyResult = { date, sources: [], closed: [], proposals: [], errors: [], costUsd: 0 };
  const browser = await chromium.launch();
  try {
    // One source at a time: a page that cannot be read does not stop the others.
    for (const source of all) {
      const r = await checkSource(source, { db, read: (s) => withRetries(() => readPage(browser, s)), extract, today: date });
      result.sources.push({ tool: r.tool, outcome: r.outcome, detail: r.detail, changes: r.changes });
      result.costUsd += r.call?.costUsd ?? 0;
      if (r.outcome === 'failed') result.errors.push({ tool: r.tool, step: 'read prices', error: r.detail });
    }
  } finally {
    await browser.close();
  }
  if (!repo) return result;
  try {
    result.closed = await closeOutdated(db, repo);
  } catch (e) {
    result.errors.push({ tool: '-', step: 'close outdated pull requests', error: (e as Error).message });
  }
  try {
    result.proposals = await openProposals(db, repo, all, proposer, date);
  } catch (e) {
    result.errors.push({ tool: '-', step: 'open pull requests', error: (e as Error).message });
  }
  for (const p of result.proposals) {
    result.costUsd += p.costUsd;
    if (p.status === 'failed') result.errors.push({ tool: p.tool, step: 'open pull request', error: p.error ?? 'unknown' });
  }
  return result;
}
