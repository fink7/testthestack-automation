// Once a week: one pull request that moves pricingCheckedOn for tools whose prices were read and unchanged,
// and a reminder of the sources a person still checks by hand.
import type { Pool } from 'pg';
import type { SiteRepo } from './github.ts';
import { TOOLS_DIR } from './site-text.ts';
import { loadSources } from './sources.ts';

export interface WeeklyResult {
  updated: { tool: string; from: string; to: string }[];
  proposalId?: string;
  prUrl?: string;
  headSha?: string;
  /** Sources no machine reads: the person checks them and updates the date by hand. */
  manual: { tool: string; url: string; checkedOn: string; note?: string }[];
}

const TOOL = '_dates';

export async function weeklyDates(db: Pool, repo: SiteRepo): Promise<WeeklyResult> {
  const sources = await loadSources();
  const base = await repo.mainSha();
  const files = new Map((await repo.files(base)).filter((f) => f.path.startsWith(`${TOOLS_DIR}/`)).map((f) => [f.path, f.content]));
  const checkedOn = (tool: string) => files.get(`${TOOLS_DIR}/${tool}.json`)?.match(/"pricingCheckedOn":\s*"([^"]*)"/)?.[1] ?? '';

  // The last day each tool was read without trouble, as long as none of its prices is waiting for a decision.
  const ok = await db.query<{ tool: string; day: string }>(
    `SELECT r.tool, to_char(max(r.started_at AT TIME ZONE 'Europe/Ljubljana'), 'YYYY-MM-DD') AS day
     FROM runs r WHERE r.outcome = 'ok' AND r.started_at > now() - interval '7 days'
     AND NOT EXISTS (SELECT 1 FROM changes c WHERE c.tool = r.tool AND c.state IN ('seen_once', 'confirmed', 'needs_review', 'pr_open'))
     GROUP BY r.tool`);
  const result: WeeklyResult = {
    updated: [],
    manual: sources.filter((s) => s.mode === 'manual').map((s) => ({ tool: s.tool, url: s.url, checkedOn: checkedOn(s.tool), note: s.note })),
  };
  const changed: { path: string; content: string }[] = [];
  for (const { tool, day } of ok.rows) {
    const path = `${TOOLS_DIR}/${tool}.json`;
    const content = files.get(path);
    const from = checkedOn(tool);
    if (!content || !from || from >= day) continue;
    changed.push({ path, content: content.replace(/("pricingCheckedOn":\s*")[^"]*(")/, `$1${day}$2`) });
    result.updated.push({ tool, from, to: day });
  }
  if (!changed.length) return result;

  const claim = await db.query<{ id: string }>(
    `INSERT INTO proposals (tool, branch, state) VALUES ($1, 'pending-' || gen_random_uuid(), 'creating') ON CONFLICT DO NOTHING RETURNING id`, [TOOL]);
  const id = claim.rows[0]?.id;
  if (!id) {
    const open = await db.query<{ id: string; pr_url: string; head_sha: string }>(`SELECT id, pr_url, head_sha FROM proposals WHERE tool = $1 AND state = 'open'`, [TOOL]);
    return { ...result, updated: [], proposalId: open.rows[0]?.id, prUrl: open.rows[0]?.pr_url, headSha: open.rows[0]?.head_sha };
  }
  try {
    const date = result.updated.map((u) => u.to).sort().at(-1)!;
    const branch = `price/check-dates-${date}-${id}`;
    const sha = await repo.commit(branch, base, changed, `Pricing checked: update dates for ${changed.length} tools`);
    const body = [
      'The price monitor read these pricing pages and found the same prices as the articles quote. Only `pricingCheckedOn` changes.',
      '',
      '| Tool | Before | Now |',
      '|---|---|---|',
      ...result.updated.map((u) => `| ${u.tool} | ${u.from} | ${u.to} |`),
      '',
      'Not updated here, a person checks them: ' + (result.manual.map((m) => m.tool).join(', ') || 'none') + '.',
    ].join('\n');
    const pr = await repo.openPr(branch, `Pricing checked: ${changed.length} tools up to ${date}`, body);
    await db.query(`UPDATE proposals SET state = 'open', branch = $2, pr_number = $3, pr_url = $4, head_sha = $5 WHERE id = $1`, [id, branch, pr.number, pr.url, sha]);
    return { ...result, proposalId: id, prUrl: pr.url, headSha: sha };
  } catch (e) {
    await db.query(`UPDATE proposals SET state = 'failed', decided_at = now() WHERE id = $1`, [id]);
    throw e;
  }
}
