// Monday's report: run the agent, store the result, save the Markdown in the website repository under
// reports/analitika/ (not part of the site build, so nothing is deployed) and return the summary for Telegram.
import type { Pool } from 'pg';
import { loadSources } from '../sources.ts';
import { summaryOf, writeReport, type CreateMessage } from './agent.ts';
import { D1Clicks } from './clicks.ts';
import { openReadOnlyDb } from './readonly-db.ts';
import { SearchConsole } from './search-console.ts';
import { localDate, type ToolDeps } from './tools.ts';

export interface ReportSaver { putFile(path: string, content: string, message: string): Promise<string> }

export interface WeeklyReport {
  date: string;
  summary: string;
  verified: boolean;
  unsupported: string[];
  costUsd: number;
  steps: number;
  url: string | null;
  /** True when today's report already existed and was returned without a new run. */
  reused: boolean;
}

export async function toolDeps(): Promise<ToolDeps & { close(): Promise<void> }> {
  const db = openReadOnlyDb();
  return { db, sources: await loadSources(), clicks: D1Clicks.fromEnv(), search: await SearchConsole.fromEnv(), close: () => db.end() };
}

export async function weeklyReport(
  db: Pool,
  saver: ReportSaver | null,
  opts: { force?: boolean; deps?: ToolDeps; create?: CreateMessage } = {},
): Promise<WeeklyReport> {
  const date = localDate(new Date());
  if (!opts.force) {
    const old = await db.query(`SELECT markdown, verified, unsupported, cost_usd, steps, saved_url FROM reports WHERE report_date = $1`, [date]);
    const r = old.rows[0];
    if (r) {
      return { date, summary: summaryOf(r.markdown), verified: r.verified, unsupported: r.unsupported, costUsd: Number(r.cost_usd), steps: r.steps, url: r.saved_url, reused: true };
    }
  }

  const own = opts.deps ? null : await toolDeps();
  try {
    const result = await writeReport(opts.deps ?? own!, {
      create: opts.create,
      log: async (c) => {
        await db.query(
          `INSERT INTO llm_calls (purpose, model, input_tokens, output_tokens, cost_usd, duration_ms, stop_reason) VALUES ('weekly-report', $1, $2, $3, $4, $5, $6)`,
          [c.model, c.inputTokens, c.outputTokens, c.costUsd, c.durationMs, c.stopReason]);
      },
    });
    const warning = result.verified ? '' : `> **Opozorilo:** teh številk koda ni našla v podatkih orodij: ${result.unsupported.join(', ')}. Preveri jih ročno.\n\n`;
    const footer = `\n\n---\n\n_Samodejno poročilo. Klici modela: ${result.steps}, strošek: $${result.costUsd.toFixed(2)}. Orodja: ${[...new Set(result.toolCalls.map((t) => t.name))].join(', ')}._\n`;
    const file = warning + result.markdown + footer;
    const url = saver ? await saver.putFile(`reports/analitika/${date}-tedensko.md`, file, `Weekly report ${date}`) : null;
    await db.query(
      `INSERT INTO reports (report_date, markdown, verified, unsupported, tool_calls, steps, cost_usd, saved_url) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (report_date) DO UPDATE SET markdown = $2, verified = $3, unsupported = $4, tool_calls = $5, steps = $6, cost_usd = $7, saved_url = $8, created_at = now()`,
      [date, file, result.verified, JSON.stringify(result.unsupported), JSON.stringify(result.toolCalls), result.steps, result.costUsd, url]);
    return { date, summary: result.summary, verified: result.verified, unsupported: result.unsupported, costUsd: result.costUsd, steps: result.steps, url, reused: false };
  } finally {
    await own?.close();
  }
}
