// Confirmed change → pull request → a person approves or rejects it. Every step is safe to run twice.
import type { Pool, PoolClient } from 'pg';
import { describe, type Found } from './diff.ts';
import type { SiteRepo } from './github.ts';
import type { PriceChange } from './guard.ts';
import { propose, type ManualItem, type Proposal, type Proposer } from './propose.ts';
import { TOOLS_DIR } from './site-text.ts';
import type { Source } from './sources.ts';
import type { Reading } from './verify.ts';

export interface OpenResult {
  tool: string;
  /** opened = new pull request; manual = nothing code may edit, a person updates the article. */
  status: 'opened' | 'manual' | 'failed';
  proposalId?: string;
  prUrl?: string;
  headSha?: string;
  changes: { key: string; oldValue: string; newValue: string; quote: string }[];
  edits: number;
  manual: ManualItem[];
  error?: string;
  costUsd: number;
}

interface ChangeRow { id: string; key: string; old_value: string; new_value: string }

/** The verified reading behind a change, from the newest extraction that shows it. */
async function readingsFor(db: Pool, tool: string): Promise<Map<string, Found>> {
  const rows = await db.query<{ readings: Reading[] }>(
    `SELECT e.readings FROM extractions e JOIN snapshots s ON s.id = e.snapshot_id
     WHERE s.tool = $1 ORDER BY s.last_seen_at DESC, e.created_at DESC LIMIT 1`, [tool]);
  return new Map((rows.rows[0]?.readings ?? []).filter((r): r is Found => r.status === 'found').map((r) => [r.key, r]));
}

const branchName = (tool: string, date: string, id: string) => `price/${tool}-${date}-${id}`;

/** GitHub refuses titles over 256 characters, and one new base price can move every tier of a plan at once. */
export const prTitle = (toolName: string, changes: string[]) => {
  const title = `${toolName} price change: ${changes.join('; ')}`;
  return title.length <= 200 ? title : `${toolName} price change: ${changes.length} prices`;
};

export function prBody(source: Source, changes: OpenResult['changes'], proposal: Proposal): string {
  const lines = [
    `Price change on the official pricing page: ${source.url}`,
    '',
    '| Price | Before | Now | Quote from the page |',
    '|---|---|---|---|',
    ...changes.map((c) => `| \`${c.key}\` | ${c.oldValue} | ${c.newValue} | “${c.quote.replace(/\|/g, '\\|')}” |`),
    '',
    'Seen on two days in a row by the price monitor. **Before approving, open the pricing page yourself in a private window**: logins and partner cookies change prices.',
    '',
    `### Edited by code (${proposal.edits.length})`,
    '',
    ...proposal.edits.map((e) => `- \`${e.path.split('/').pop()}\`: “${e.oldText.replace(/\n/g, ' ')}” → “${e.newText.replace(/\n/g, ' ')}”`),
    '',
    `Changed files: ${proposal.files.map((f) => `\`${f.path.split('/').pop()}\``).join(', ') || 'none'}. Dates (\`pricingCheckedOn\`, \`updatedDate\`) were set by code.`,
    '',
    `### For a person (${proposal.manual.length})`,
    '',
    ...(proposal.manual.length
      ? proposal.manual.map((m) => `- [ ] ${m.path ? `\`${m.path.split('/').pop()}\` line ${m.line}: ` : ''}${m.note}`)
      : ['Nothing.']),
    '',
    'Screenshots, test results and dated sentences are never edited by code.',
  ];
  return lines.join('\n');
}

/** Opens one pull request per tool that has confirmed changes and no open request. */
export async function openProposals(db: Pool, repo: SiteRepo, sources: Source[], proposer: Proposer, today: string): Promise<OpenResult[]> {
  // A run that died half way leaves 'creating'; after an hour it may be tried again.
  await db.query(`UPDATE proposals SET state = 'failed' WHERE state = 'creating' AND created_at < now() - interval '1 hour'`);
  const tools = await db.query<{ tool: string }>(
    `SELECT DISTINCT tool FROM changes c WHERE state = 'confirmed'
     AND NOT EXISTS (SELECT 1 FROM proposals p WHERE p.tool = c.tool AND p.state IN ('creating', 'open')) ORDER BY tool`);
  const results: OpenResult[] = [];
  for (const { tool } of tools.rows) {
    const source = sources.find((s) => s.tool === tool);
    if (!source?.watch) continue;
    results.push(await openOne(db, repo, source, proposer, today));
  }
  return results;
}

async function openOne(db: Pool, repo: SiteRepo, source: Source, proposer: Proposer, today: string): Promise<OpenResult> {
  const { tool } = source;
  const result: OpenResult = { tool, status: 'failed', changes: [], edits: 0, manual: [], costUsd: 0 };
  const claim = await db.query<{ id: string }>(
    `INSERT INTO proposals (tool, branch, state) VALUES ($1, 'pending-' || gen_random_uuid(), 'creating')
     ON CONFLICT DO NOTHING RETURNING id`, [tool]);
  const id = claim.rows[0]?.id;
  if (!id) return { ...result, error: 'another run is already working on this tool' };
  result.proposalId = id;
  try {
    const rows = (await db.query<ChangeRow>(`SELECT id, key, old_value, new_value FROM changes WHERE tool = $1 AND state = 'confirmed' ORDER BY key`, [tool])).rows;
    const approved = new Map((await db.query<{ key: string; reading: Found }>('SELECT key, reading FROM approved_prices WHERE tool = $1', [tool])).rows.map((r) => [r.key, r.reading]));
    const latest = await readingsFor(db, tool);
    const changes: PriceChange[] = [];
    for (const row of rows) {
      const old = approved.get(row.key);
      const now = latest.get(row.key);
      const watch = source.watch!.find((w) => w.key === row.key);
      if (!old || !now || !watch || describe(now) !== row.new_value) throw new Error(`reading for ${row.key} no longer matches the change`);
      changes.push({ key: row.key, plan: watch.plan, old, now });
      result.changes.push({ key: row.key, oldValue: row.old_value, newValue: row.new_value, quote: now.quote });
    }
    const current = [...latest.values()];

    const base = await repo.mainSha();
    const files = await repo.files(base);
    const toolFile = files.find((f) => f.path === `${TOOLS_DIR}/${tool}.json`);
    const toolName = toolFile ? (JSON.parse(toolFile.content) as { name: string }).name : (source.name ?? tool);
    const proposal = await propose(tool, toolName, changes, current, files, proposer, today);
    result.costUsd = proposal.call?.costUsd ?? 0;
    result.manual = proposal.manual;
    result.edits = proposal.edits.length;
    if (proposal.call) {
      await db.query(
        `INSERT INTO llm_calls (purpose, model, input_tokens, output_tokens, cost_usd, duration_ms, stop_reason) VALUES ('propose', $1, $2, $3, $4, $5, $6)`,
        [proposal.call.model, proposal.call.inputTokens, proposal.call.outputTokens, proposal.call.costUsd, proposal.call.durationMs, proposal.call.stopReason]);
    }
    const ids = rows.map((r) => r.id);

    if (!proposal.files.length) {
      // Nothing code may change: the person updates the article by hand, then runs npm run approve.
      await db.query(`UPDATE changes SET state = 'needs_review', reason = 'no automatic edit; update by hand' WHERE id = ANY($1)`, [ids]);
      await db.query(`UPDATE proposals SET state = 'failed', manual = $2, decided_at = now() WHERE id = $1`, [id, JSON.stringify(proposal.manual)]);
      return { ...result, status: 'manual' };
    }

    const branch = branchName(tool, today, id);
    const summary = result.changes.map((c) => `${c.key} ${c.oldValue} → ${c.newValue}`);
    const sha = await repo.commit(branch, base, proposal.files, `Update ${toolName} prices: ${summary.join('; ')}`);
    const pr = await repo.openPr(branch, prTitle(toolName, summary), prBody(source, result.changes, proposal));
    await db.query(
      `UPDATE proposals SET state = 'open', branch = $2, pr_number = $3, pr_url = $4, head_sha = $5, edits = $6, manual = $7 WHERE id = $1`,
      [id, branch, pr.number, pr.url, sha, JSON.stringify(proposal.edits), JSON.stringify(proposal.manual)]);
    await db.query(`UPDATE changes SET state = 'pr_open', proposal_id = $2 WHERE id = ANY($1)`, [ids, id]);
    return { ...result, status: 'opened', prUrl: pr.url, headSha: sha };
  } catch (e) {
    await db.query(`UPDATE proposals SET state = 'failed', decided_at = now() WHERE id = $1`, [id]);
    return { ...result, error: (e as Error).message };
  }
}

export type Decision =
  | 'merged' | 'already_merged' | 'rejected' | 'already_rejected'
  | 'checks_pending' | 'checks_failed' | 'outdated' | 'not_found';

async function lockProposal(client: PoolClient, id: string) {
  const r = await client.query<{ tool: string; state: string; pr_number: number; head_sha: string; branch: string }>(
    'SELECT tool, state, pr_number, head_sha, branch FROM proposals WHERE id = $1 FOR UPDATE', [id]);
  return r.rows[0];
}

/**
 * Merges exactly the version the person saw. A second click, or a click after the page changed again,
 * merges nothing. The row lock makes two clicks at the same moment wait for each other.
 */
export async function approveProposal(db: Pool, repo: SiteRepo, id: string, shaSeen: string): Promise<Decision> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const p = await lockProposal(client, id);
    if (!p) return 'not_found';
    if (p.state === 'merged') return 'already_merged';
    if (p.state !== 'open') return 'already_rejected';
    if (!p.head_sha.startsWith(shaSeen) || shaSeen.length < 7) return 'outdated';
    const stale = await client.query(`SELECT 1 FROM changes WHERE proposal_id = $1 AND state <> 'pr_open'`, [id]);
    if (stale.rowCount) return 'outdated';
    const pr = await repo.pr(p.pr_number);
    if (pr.merged) {
      await finishMerge(client, id, p.tool);
      await client.query('COMMIT');
      return 'already_merged';
    }
    if (pr.state !== 'open' || pr.headSha !== p.head_sha) return 'outdated';
    const checks = await repo.checks(p.head_sha);
    if (checks === 'pending' || checks === 'none') return 'checks_pending';
    if (checks === 'failure') return 'checks_failed';
    await repo.merge(p.pr_number, p.head_sha);
    await finishMerge(client, id, p.tool);
    await client.query('COMMIT');
    await repo.deleteBranch(p.branch).catch(() => {});
    return 'merged';
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

/** The new prices become the baseline the next comparisons start from. */
async function finishMerge(client: PoolClient, id: string, tool: string) {
  const latest = await client.query<{ readings: Reading[] }>(
    `SELECT e.readings FROM extractions e JOIN snapshots s ON s.id = e.snapshot_id
     WHERE s.tool = $1 ORDER BY s.last_seen_at DESC, e.created_at DESC LIMIT 1`, [tool]);
  const byKey = new Map((latest.rows[0]?.readings ?? []).filter((r): r is Found => r.status === 'found').map((r) => [r.key, r]));
  const changes = await client.query<{ key: string; new_value: string }>(`SELECT key, new_value FROM changes WHERE proposal_id = $1 AND state = 'pr_open'`, [id]);
  for (const c of changes.rows) {
    const reading = byKey.get(c.key);
    if (!reading || describe(reading) !== c.new_value) throw new Error(`latest reading of ${c.key} is not ${c.new_value}`);
    await client.query(
      `INSERT INTO approved_prices (tool, key, reading) VALUES ($1, $2, $3)
       ON CONFLICT (tool, key) DO UPDATE SET reading = EXCLUDED.reading, approved_at = now()`, [tool, c.key, JSON.stringify(reading)]);
  }
  await client.query(`UPDATE changes SET state = 'approved' WHERE proposal_id = $1 AND state = 'pr_open'`, [id]);
  await client.query(`UPDATE proposals SET state = 'merged', decided_at = now() WHERE id = $1`, [id]);
}

/** Closes the pull request and remembers the change as rejected, so it is not proposed again. */
export async function rejectProposal(db: Pool, repo: SiteRepo, id: string, reason: string | null): Promise<Decision> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const p = await lockProposal(client, id);
    if (!p) return 'not_found';
    if (p.state === 'merged') return 'already_merged';
    if (p.state === 'rejected') {
      if (reason) await saveReason(client, id, reason);
      await client.query('COMMIT');
      return 'already_rejected';
    }
    if (p.state !== 'open') return 'already_rejected';
    const pr = await repo.pr(p.pr_number);
    if (pr.merged) return 'already_merged';
    if (pr.state === 'open') await repo.close(p.pr_number, `Rejected in Telegram.${reason ? ` Reason: ${reason}` : ''}`);
    await client.query(`UPDATE changes SET state = 'rejected' WHERE proposal_id = $1 AND state = 'pr_open'`, [id]);
    await client.query(`UPDATE proposals SET state = 'rejected', decided_at = now() WHERE id = $1`, [id]);
    if (reason) await saveReason(client, id, reason);
    await client.query('COMMIT');
    await repo.deleteBranch(p.branch).catch(() => {});
    return 'rejected';
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
}

async function saveReason(client: PoolClient, id: string, reason: string) {
  await client.query('UPDATE proposals SET reject_reason = $2 WHERE id = $1', [id, reason]);
  await client.query('UPDATE changes SET reason = $2 WHERE proposal_id = $1', [id, reason]);
}

/** Pull requests whose prices changed again on the page are closed, so an old proposal cannot be approved. */
export async function closeOutdated(db: Pool, repo: SiteRepo): Promise<string[]> {
  const stale = await db.query<{ id: string; tool: string; pr_number: number; branch: string }>(
    `SELECT p.id, p.tool, p.pr_number, p.branch FROM proposals p WHERE p.state = 'open'
     AND EXISTS (SELECT 1 FROM changes c WHERE c.proposal_id = p.id AND c.state <> 'pr_open')`);
  for (const p of stale.rows) {
    await repo.close(p.pr_number, 'The pricing page changed again, so this proposal is out of date. A new one follows once the new price is confirmed.');
    await db.query(`UPDATE changes SET state = 'dismissed' WHERE proposal_id = $1 AND state = 'pr_open'`, [p.id]);
    await db.query(`UPDATE proposals SET state = 'failed', decided_at = now() WHERE id = $1`, [p.id]);
    await repo.deleteBranch(p.branch).catch(() => {});
  }
  return stale.rows.map((p) => p.tool);
}
