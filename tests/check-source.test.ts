// The whole path over a local page and a real Postgres, with a stand-in for Claude, so it costs nothing.
// Needs the database from docker-compose.yml; uses its own database, monitor_test.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import pg from 'pg';
import { chromium, type Browser } from 'playwright';
import { approveLatest } from '../src/approve-latest.ts';
import { checkSource, type Deps } from '../src/check-source.ts';
import { openDb } from '../src/db.ts';
import type { Extractor } from '../src/extract.ts';
import { readPage } from '../src/page.ts';
import type { Source } from '../src/sources.ts';

const pricing = (price: string, extra = '') =>
  `<title>Pricing</title><p>Banner ${Math.random()}</p><h1>Plans</h1><p>Starter</p><p>${price}/mo</p>${extra}<p>Questions</p>`;

let html = '';
let status = 200;
let robots = '';
let calls = 0;
let db: pg.Pool;
let browser: Browser;
let source: Source;
const server = createServer((req, res) => {
  if (req.url === '/robots.txt') return void res.writeHead(robots ? 200 : 404).end(robots);
  res.writeHead(status, { 'content-type': 'text/html' }).end(html);
});

/** Reads the first dollar amount after the plan name, as Claude would. */
const fakeClaude: Extractor = async (_source, text) => {
  calls++;
  const m = text.match(/Starter\n\$(\d+)\/mo/);
  return {
    prices: [{
      key: 'starter', status: m ? 'found' : 'not_found', amount: m ? Number(m[1]) : null, currency: m ? 'USD' : null,
      quote: m ? m[0] : null, is_promo: false, renewal_amount: null, renewal_quote: null,
    }],
    call: { model: 'fake', inputTokens: 1, outputTokens: 1, costUsd: 0, durationMs: 1, stopReason: 'end_turn' },
  };
};

const check = (today: string, over: Partial<Deps> = {}) =>
  checkSource(source, { db, read: (s) => readPage(browser, s), extract: fakeClaude, today, ...over });
const switchable = (onclick: string) =>
  `<h1>Plans</h1><button onclick="${onclick}">Monthly</button><p>Starter</p><p id="p">$20/mo</p><p>Questions</p>`;

test('a billing switch that changes nothing is an error, not a price', async () => {
  const s: Source = { ...source, views: [{ name: 'yearly' }, { name: 'monthly', click: 'Monthly' }] };
  html = switchable("p.textContent='$25/mo'");
  assert.match(await readPage(browser, s), /VIEW: yearly[\s\S]*\$20\/mo[\s\S]*VIEW: monthly[\s\S]*\$25\/mo/);
  html = switchable('');
  await assert.rejects(readPage(browser, s), /changed nothing/);
});

test('a view can read another part of the page than the rest', async () => {
  html = '<h1>Plans</h1><p>Starter</p><p>$20/mo</p><p>Questions</p><h2>USD</h2><h3>Extra emails</h3><p>$8</p><h3>Logo</h3><p>$12</p>';
  const text = await readPage(browser, { ...source, views: [{ name: 'plans' }, { name: 'extra', section: { start: ['USD', 'Extra emails'], end: 'Logo' } }] });
  assert.equal(text, '=== VIEW: plans ===\nPlans\nStarter\n$20/mo\n\n=== VIEW: extra ===\nExtra emails\n$8');
});

test('a price that loads late is waited for; one that never loads is not reported as gone', async () => {
  const loading = '<h1>Plans</h1><p>Starter</p><p id="p">--</p><p>2 seats</p><p>Questions</p>';
  html = `${loading}<script>setTimeout(() => { p.textContent = '$20/mo'; }, 600)</script>`;
  assert.match(await readPage(browser, { ...source, waitMs: 300 }), /\$20\/mo/);
  html = loading;
  await assert.rejects(readPage(browser, source), /prices did not load/);
});

const count = async (table: string) => Number((await db.query(`SELECT count(*) FROM ${table}`)).rows[0].count);

before(async () => {
  const url = new URL(process.env.DATABASE_URL ?? '');
  const admin = new pg.Client({ connectionString: url.href });
  await admin.connect();
  const exists = await admin.query(`SELECT 1 FROM pg_database WHERE datname = 'monitor_test'`);
  if (!exists.rowCount) await admin.query('CREATE DATABASE monitor_test');
  await admin.end();
  url.pathname = '/monitor_test';
  db = await openDb(url.href);
  browser = await chromium.launch();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  source = {
    tool: 'fake', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/pricing`, known: [], mode: 'auto', currency: 'USD',
    section: { start: 'Plans', end: 'Questions' }, waitMs: 0,
    watch: [{ key: 'starter', plan: 'Starter', tier: 'any', billing: 'monthly', unit: 'per month' }],
  };
});

beforeEach(async () => {
  await db.query('TRUNCATE runs, snapshots, extractions, approved_prices, changes, llm_calls');
  html = pricing('$20');
  status = 200;
  robots = '';
  calls = 0;
});

after(async () => {
  await browser.close();
  await db.end();
  server.close();
});

test('a second run asks Claude nothing and duplicates nothing', async () => {
  const first = await check('2026-01-01');
  assert.equal(first.outcome, 'ok');
  assert.deepEqual(first.unapproved, ['starter']);
  html = pricing('$20'); // the banner outside the pricing section differs
  const second = await check('2026-01-01');
  assert.equal(second.outcome, 'ok');
  assert.equal(second.call, null);
  assert.equal(calls, 1);
  assert.deepEqual([await count('snapshots'), await count('extractions'), await count('changes')], [1, 1, 0]);
});

test('a changed price is noticed, and confirmed only on another day', async () => {
  await check('2026-01-01');
  await approveLatest(db, 'fake');
  html = pricing('$25');
  const seen = await check('2026-01-02');
  assert.equal(seen.changes[0]?.oldValue, 'USD 20.00');
  assert.equal(seen.changes[0]?.newValue, 'USD 25.00');
  assert.equal(seen.changes[0]?.state, 'seen_once');
  assert.equal((await check('2026-01-02')).changes[0]?.state, 'seen_once');
  assert.equal((await check('2026-01-03')).changes[0]?.state, 'confirmed');
  assert.equal(await count('changes'), 1);
  assert.equal(calls, 2);

  await approveLatest(db, 'fake');
  assert.deepEqual((await check('2026-01-04')).changes, []);
  assert.equal((await db.query('SELECT state FROM changes')).rows[0].state, 'approved');
});

test('a price that goes back is dismissed', async () => {
  await check('2026-01-01');
  await approveLatest(db, 'fake');
  html = pricing('$25');
  await check('2026-01-02');
  html = pricing('$20');
  assert.deepEqual((await check('2026-01-03')).changes, []);
  assert.equal((await db.query('SELECT state FROM changes')).rows[0].state, 'dismissed');
});

test('a page that switches currency raises no change, and settles the one already open', async () => {
  await check('2026-01-01');
  await approveLatest(db, 'fake');
  html = pricing('&euro;20'); // the test page declares no charset, so a raw € would be misread
  const euros: Extractor = async (s, t) => {
    const e = await fakeClaude(s, t.replace('€', '$'));
    return { ...e, prices: e.prices!.map((p) => ({ ...p, currency: 'EUR' as const, quote: p.quote!.replace('$', '€') })) };
  };
  assert.equal((await check('2026-01-02', { extract: euros })).changes[0]?.reason, 'different currency');
  source.anyCurrency = true;
  try {
    const r = await check('2026-01-03', { extract: euros });
    assert.deepEqual([r.outcome, r.changes], ['ok', []]);
  } finally {
    delete source.anyCurrency;
  }
  assert.equal((await db.query('SELECT state FROM changes')).rows[0].state, 'dismissed');
});

test('a price that disappears needs a person', async () => {
  await check('2026-01-01');
  await approveLatest(db, 'fake');
  html = '<h1>Plans</h1><p>Contact us, we have 2 offices</p><p>Questions</p>';
  const r = await check('2026-01-02');
  assert.equal(r.outcome, 'needs_review');
  assert.equal(r.changes[0]?.reason, 'price disappeared from the page');
});

test('a page that cannot be read is never reported as unchanged', async () => {
  for (const [name, setup] of Object.entries({
    'bot check': () => { html = '<title>Just a moment...</title>'; },
    'layout changed': () => { html = '<p>Starter</p><p>$20/mo</p>'; },
    'HTTP error': () => { status = 503; },
    'robots.txt': () => { status = 200; html = pricing('$20'); robots = 'User-agent: *\nDisallow: /'; },
  })) {
    setup();
    const r = await check('2026-01-01');
    assert.equal(r.outcome, 'needs_review', name);
    assert.notEqual(r.detail, '', name);
  }
  assert.equal(calls, 0);
});

test('an invented price is not stored', async () => {
  const liar: Extractor = async (s, t) => {
    const e = await fakeClaude(s, t);
    return { ...e, prices: e.prices!.map((p) => ({ ...p, amount: 5 })) };
  };
  const r = await check('2026-01-01', { extract: liar });
  assert.equal(r.outcome, 'needs_review');
  assert.equal(await count('extractions'), 0);
  assert.equal((await approveLatest(db, 'fake')).length, 0);
});

test('a change a person rejected is not raised again, a different one is', async () => {
  await check('2026-01-01');
  await approveLatest(db, 'fake');
  html = pricing('$25');
  await check('2026-01-02');
  await db.query(`UPDATE changes SET state = 'rejected'`);
  assert.deepEqual((await check('2026-01-03')).changes, []);
  assert.equal(await count('changes'), 1);
  html = pricing('$30');
  assert.equal((await check('2026-01-04')).changes[0]?.newValue, 'USD 30.00');
});
