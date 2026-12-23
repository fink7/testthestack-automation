// One source from page to result: read → (only if new text) ask Claude → verify → compare with approved prices.
import type { Pool } from 'pg';
import { diff, type Found } from './diff.ts';
import { configHash, type Extractor, type LlmCall } from './extract.ts';
import { sha256, UnreadablePage } from './page.ts';
import type { Source } from './sources.ts';
import { verify, type Reading } from './verify.ts';

export interface Deps {
  db: Pool;
  read: (source: Source) => Promise<string>;
  extract: Extractor;
  /** YYYY-MM-DD. A change is confirmed only when it is seen again on another day. */
  today: string;
}

export interface CheckResult {
  tool: string;
  outcome: 'ok' | 'needs_review' | 'failed';
  detail: string;
  readings: Reading[];
  changes: { key: string; oldValue: string; newValue: string; state: string; reason: string | null }[];
  /** Prices read for the first time; a person has to approve them. */
  unapproved: string[];
  call: LlmCall | null;
}

// Must match the predicate of the one_open_change index, or ON CONFLICT cannot use it.
const OPEN = `state IN ('seen_once', 'confirmed', 'needs_review', 'pr_open')`;

export async function checkSource(source: Source, deps: Deps): Promise<CheckResult> {
  const { db } = deps;
  const run = await db.query<{ id: string }>('INSERT INTO runs (tool) VALUES ($1) RETURNING id', [source.tool]);
  const runId = run.rows[0]!.id;
  const result: CheckResult = { tool: source.tool, outcome: 'ok', detail: '', readings: [], changes: [], unapproved: [], call: null };
  try {
    const text = await deps.read(source);
    result.readings = await readPrices(source, text, runId, result, deps);
    await compare(source, result, deps);
    const bad = result.readings.filter((r) => r.status !== 'found').length;
    const review = result.changes.some((c) => c.state === 'needs_review');
    if (bad || review) {
      result.outcome = 'needs_review';
      result.detail = bad ? `${bad} of ${result.readings.length} prices not read reliably` : 'unusual change';
    }
  } catch (e) {
    result.outcome = e instanceof UnreadablePage ? 'needs_review' : 'failed';
    result.detail = (e as Error).message.split('\n')[0] ?? 'unknown error';
  }
  await db.query('UPDATE runs SET finished_at = now(), outcome = $2, detail = $3 WHERE id = $1', [runId, result.outcome, result.detail]);
  return result;
}

async function readPrices(source: Source, text: string, runId: string, result: CheckResult, { db, extract }: Deps): Promise<Reading[]> {
  const snapshot = await db.query<{ id: string }>(
    `INSERT INTO snapshots (tool, content_hash, content) VALUES ($1, $2, $3)
     ON CONFLICT (tool, content_hash) DO UPDATE SET last_seen_at = now() RETURNING id`,
    [source.tool, sha256(text), text],
  );
  const snapshotId = snapshot.rows[0]!.id;
  const config = configHash(source);
  const known = await db.query<{ readings: Reading[] }>(
    'SELECT readings FROM extractions WHERE snapshot_id = $1 AND config_hash = $2', [snapshotId, config],
  );
  if (known.rows[0]) return known.rows[0].readings;

  const { prices, call } = await extract(source, text);
  result.call = call;
  await db.query(
    `INSERT INTO llm_calls (run_id, purpose, model, input_tokens, output_tokens, cost_usd, duration_ms, stop_reason)
     VALUES ($1, 'extract', $2, $3, $4, $5, $6, $7)`,
    [runId, call.model, call.inputTokens, call.outputTokens, call.costUsd, call.durationMs, call.stopReason],
  );
  if (!prices) throw new UnreadablePage(`no answer from Claude (${call.stopReason})`);
  const readings = verify(source.watch ?? [], prices, text);
  // A rejected answer is not remembered, so the next run asks again.
  if (readings.every((r) => r.status !== 'rejected')) {
    await db.query(
      'INSERT INTO extractions (snapshot_id, config_hash, readings) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [snapshotId, config, JSON.stringify(readings)],
    );
  }
  return readings;
}

async function compare(source: Source, result: CheckResult, { db, today }: Deps): Promise<void> {
  const rows = await db.query<{ key: string; reading: Found }>('SELECT key, reading FROM approved_prices WHERE tool = $1', [source.tool]);
  const approved = new Map(rows.rows.map((r) => [r.key, r.reading]));
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    for (const reading of result.readings) {
      const old = approved.get(reading.key);
      if (!old) {
        if (reading.status === 'found') result.unapproved.push(reading.key);
        continue;
      }
      const d = diff(old, reading, source.anyCurrency);
      // An open change that the page no longer shows was a short test or a misreading.
      // If it already has a pull request, that request is now out of date: the daily run closes it.
      await client.query(
        `UPDATE changes SET state = 'dismissed',
           reason = CASE WHEN state = 'pr_open' THEN 'page changed again while the pull request was open' ELSE reason END
         WHERE tool = $1 AND key = $2 AND ${OPEN} AND new_value IS DISTINCT FROM $3`,
        [source.tool, reading.key, d?.newValue ?? null],
      );
      if (!d) continue;
      // A person already said no to exactly this change: do not ask again every day.
      const refused = await client.query(
        `SELECT 1 FROM changes WHERE tool = $1 AND key = $2 AND state = 'rejected' AND old_value = $3 AND new_value = $4`,
        [source.tool, reading.key, d.oldValue, d.newValue],
      );
      if (refused.rowCount) continue;
      const saved = await client.query<{ state: string; reason: string | null }>(
        `INSERT INTO changes (tool, key, old_value, new_value, state, reason, first_seen_on, last_seen_on)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $7)
         ON CONFLICT (tool, key) WHERE ${OPEN} DO UPDATE SET
           last_seen_on = EXCLUDED.last_seen_on,
           state = CASE WHEN changes.state = 'seen_once' AND changes.first_seen_on < EXCLUDED.last_seen_on
                        THEN 'confirmed' ELSE changes.state END
         RETURNING state, reason`,
        [source.tool, reading.key, d.oldValue, d.newValue, d.review ? 'needs_review' : 'seen_once', d.review, today],
      );
      result.changes.push({ key: reading.key, oldValue: d.oldValue, newValue: d.newValue, ...saved.rows[0]! });
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}
