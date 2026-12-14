import type { Pool } from 'pg';
import { describe, type Found } from './diff.ts';
import type { Reading } from './verify.ts';

/** Makes the latest verified reading the baseline and closes the changes it settles. */
export async function approveLatest(db: Pool, tool: string): Promise<Found[]> {
  const latest = await db.query<{ readings: Reading[] }>(
    `SELECT e.readings FROM extractions e JOIN snapshots s ON s.id = e.snapshot_id
     WHERE s.tool = $1 ORDER BY s.last_seen_at DESC, e.created_at DESC LIMIT 1`, [tool],
  );
  const found = (latest.rows[0]?.readings ?? []).filter((r): r is Found => r.status === 'found');
  for (const reading of found) {
    await db.query(
      `WITH closed AS (
         UPDATE changes SET state = 'approved'
         WHERE tool = $1 AND key = $2 AND state IN ('seen_once', 'confirmed', 'needs_review') AND new_value = $4)
       INSERT INTO approved_prices (tool, key, reading) VALUES ($1, $2, $3)
       ON CONFLICT (tool, key) DO UPDATE SET reading = EXCLUDED.reading, approved_at = now()`,
      [tool, reading.key, JSON.stringify(reading), describe(reading)],
    );
  }
  return found;
}
