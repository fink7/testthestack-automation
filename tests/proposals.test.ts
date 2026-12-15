// Pull request flow over a real Postgres and an in-memory GitHub. Needs the database from docker-compose.yml.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import pg from 'pg';
import { openDb } from '../src/db.ts';
import type { Found } from '../src/diff.ts';
import type { Checks, PullRequest, SiteRepo } from '../src/github.ts';
import type { Proposer } from '../src/propose.ts';
import { approveProposal, closeOutdated, openProposals, rejectProposal } from '../src/proposals.ts';
import type { SiteFile } from '../src/site-text.ts';
import type { Source } from '../src/sources.ts';

class FakeRepo implements SiteRepo {
  branches = new Map<string, SiteFile[]>();
  prs: (PullRequest & { branch: string; body: string; comments: string[] })[] = [];
  checkState: Checks = 'success';
  merges = 0;
  files_: SiteFile[] = [
    { path: 'site/src/content/tools/mailbox.json', content: '{\n  "name": "Mailbox",\n  "startingPrice": "$20/mo",\n  "pricingCheckedOn": "2026-01-01"\n}\n' },
    { path: 'site/src/content/articles/mailbox-pricing.mdx', content: '---\ntitle: Mailbox\npublishDate: 2026-01-01\n---\n\nMailbox Starter costs $20/month.\n' },
  ];
  async mainSha() { return 'main000'; }
  async files() { return this.files_; }
  async commit(branch: string, _base: string, files: SiteFile[]) { this.branches.set(branch, files); return `sha${branch.length}abcdef`; }
  async openPr(branch: string, _title: string, body: string) {
    const pr = { number: this.prs.length + 1, url: `https://github.example/pr/${this.prs.length + 1}`, headSha: `sha${branch.length}abcdef`, state: 'open' as const, merged: false, branch, body, comments: [] };
    this.prs.push(pr);
    return pr;
  }
  async pr(n: number) { return this.prs[n - 1]!; }
  async checks() { return this.checkState; }
  async merge(n: number, sha: string) {
    const pr = this.prs[n - 1]!;
    if (pr.headSha !== sha) throw new Error('head moved');
    this.merges++;
    Object.assign(pr, { merged: true, state: 'closed' });
  }
  async close(n: number, comment: string) { Object.assign(this.prs[n - 1]!, { state: 'closed' }); this.prs[n - 1]!.comments.push(comment); }
  async deleteBranch(b: string) { this.branches.delete(b); }
}

const source: Source = {
  tool: 'mailbox', url: 'https://mailbox.example/pricing', known: [], mode: 'auto', currency: 'USD',
  watch: [{ key: 'starter-monthly', plan: 'Starter', tier: 'any', billing: 'monthly', unit: 'per month' }],
};
const reading = (amount: number): Found => ({ key: 'starter-monthly', status: 'found', amount, currency: 'USD', isPromo: false, renewalAmount: null, quote: `Starter $${amount}/month` });
let proposerCalls = 0;
const proposer: Proposer = async () => {
  proposerCalls++;
  return {
    answer: { edits: [{ block_id: 'mailbox-pricing.mdx#6', old_text: '$20/month', new_text: '$25/month' }], manual: [] },
    call: { model: 'fake', inputTokens: 1, outputTokens: 1, costUsd: 0.01, durationMs: 1, stopReason: 'end_turn' },
  };
};

let db: pg.Pool;
let repo: FakeRepo;

before(async () => {
  const url = new URL(process.env.DATABASE_URL ?? '');
  const admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  if (!(await admin.query(`SELECT 1 FROM pg_database WHERE datname = 'monitor_test_proposals'`)).rowCount) await admin.query('CREATE DATABASE monitor_test_proposals');
  await admin.end();
  url.pathname = '/monitor_test_proposals'; // its own database, so it can run beside the other test files
  db = await openDb(url.href);
});

beforeEach(async () => {
  await db.query('TRUNCATE runs, snapshots, extractions, approved_prices, changes, llm_calls, proposals');
  repo = new FakeRepo();
  proposerCalls = 0;
  // Approved at $20, the page has shown $25 on two days.
  await db.query(`INSERT INTO approved_prices (tool, key, reading) VALUES ('mailbox', 'starter-monthly', $1)`, [JSON.stringify(reading(20))]);
  const snap = await db.query<{ id: string }>(`INSERT INTO snapshots (tool, content_hash, content) VALUES ('mailbox', 'h', 'Starter $25/month') RETURNING id`);
  await db.query(`INSERT INTO extractions (snapshot_id, config_hash, readings) VALUES ($1, 'c', $2)`, [snap.rows[0]!.id, JSON.stringify([reading(25)])]);
  await db.query(`INSERT INTO changes (tool, key, old_value, new_value, state, first_seen_on, last_seen_on)
                  VALUES ('mailbox', 'starter-monthly', 'USD 20.00', 'USD 25.00', 'confirmed', '2026-02-01', '2026-02-02')`);
});

after(async () => { await db.end(); });

const open = () => openProposals(db, repo, [source], proposer, '2026-02-02');
const state = async () => (await db.query('SELECT state FROM changes')).rows.map((r) => r.state);

test('a confirmed change opens one pull request, however often the run repeats', async () => {
  const [r] = await open();
  assert.equal(r?.status, 'opened');
  assert.equal(repo.prs.length, 1);
  assert.match(repo.prs[0]!.body, /USD 20\.00 \| USD 25\.00/);
  assert.match(repo.prs[0]!.body, /private window/);
  const files = [...repo.branches.values()][0]!;
  assert.match(files.find((f) => f.path.endsWith('.mdx'))!.content, /costs \$25\/month/);
  assert.deepEqual(await state(), ['pr_open']);
  assert.deepEqual(await open(), []);
  assert.equal(repo.prs.length, 1);
  assert.equal(proposerCalls, 1);
});

test('approve merges exactly the version shown, once, and only with green checks', async () => {
  const [r] = await open();
  const id = r!.proposalId!;
  const sha = r!.headSha!.slice(0, 7);
  assert.equal(await approveProposal(db, repo, id, 'deadbee'), 'outdated');
  repo.checkState = 'pending';
  assert.equal(await approveProposal(db, repo, id, sha), 'checks_pending');
  repo.checkState = 'failure';
  assert.equal(await approveProposal(db, repo, id, sha), 'checks_failed');
  repo.checkState = 'success';
  const [a, b] = await Promise.all([approveProposal(db, repo, id, sha), approveProposal(db, repo, id, sha)]);
  assert.deepEqual([a, b].sort(), ['already_merged', 'merged'], 'a double click merges once');
  assert.equal(repo.merges, 1);
  assert.deepEqual(await state(), ['approved']);
  const base = await db.query(`SELECT reading FROM approved_prices WHERE key = 'starter-monthly'`);
  assert.equal(base.rows[0].reading.amount, 25);
  assert.equal(await rejectProposal(db, repo, id, null), 'already_merged');
});

test('reject closes the pull request, keeps the baseline and records the reason', async () => {
  const [r] = await open();
  const id = r!.proposalId!;
  assert.equal(await rejectProposal(db, repo, id, null), 'rejected');
  assert.equal(await rejectProposal(db, repo, id, 'the page showed a partner price'), 'already_rejected');
  assert.equal(repo.prs[0]!.state, 'closed');
  assert.equal(repo.merges, 0);
  assert.deepEqual(await state(), ['rejected']);
  assert.equal((await db.query(`SELECT reading FROM approved_prices`)).rows[0].reading.amount, 20);
  assert.equal((await db.query(`SELECT reject_reason FROM proposals`)).rows[0].reject_reason, 'the page showed a partner price');
  assert.equal(await approveProposal(db, repo, id, r!.headSha!.slice(0, 7)), 'already_rejected');
});

test('a pull request whose price changed again is closed and cannot be approved', async () => {
  const [r] = await open();
  await db.query(`UPDATE changes SET state = 'dismissed'`);
  assert.equal(await approveProposal(db, repo, r!.proposalId!, r!.headSha!.slice(0, 7)), 'outdated');
  assert.deepEqual(await closeOutdated(db, repo), ['mailbox']);
  assert.equal(repo.prs[0]!.state, 'closed');
  assert.equal(repo.merges, 0);
});

test('a change with nothing to edit goes to a person instead of an empty pull request', async () => {
  repo.files_ = repo.files_.map((f) => ({ ...f, content: f.content.replace(/\$20/g, '$19') }));
  const [r] = await open();
  assert.equal(r?.status, 'manual');
  assert.equal(repo.prs.length, 0);
  assert.deepEqual(await state(), ['needs_review']);
});
