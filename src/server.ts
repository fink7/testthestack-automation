// npm run serve
// Small HTTP API for n8n. n8n decides when and in what order; the worker does the work that needs tests.
// Every request needs the shared WORKER_TOKEN, and every action is safe to repeat.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { runDaily } from './daily.ts';
import { openDb } from './db.ts';
import { extractWithClaude } from './extract.ts';
import { GitHub } from './github.ts';
import { proposeWithClaude } from './propose.ts';
import { approveProposal, rejectProposal } from './proposals.ts';
import { weeklyDates } from './weekly.ts';
import { weeklyReport } from './report/weekly-report.ts';

const { WORKER_TOKEN, WORKER_HOST = '127.0.0.1', WORKER_PORT = '8787', PAUSED } = process.env;
if (!WORKER_TOKEN || WORKER_TOKEN.length < 24) throw new Error('Set WORKER_TOKEN in .env to a random string of at least 24 characters.');

const db = await openDb();
const repo = process.env.GITHUB_TOKEN ? GitHub.fromEnv() : null;
let busy: string | null = null;

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw new Error('body too large');
  }
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

const send = (res: ServerResponse, status: number, data: unknown) =>
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(data));

/** Long jobs run one at a time; a second start while one runs is refused, not queued. */
async function exclusive<T>(name: string, fn: () => Promise<T>): Promise<T | { busy: string }> {
  if (busy) return { busy };
  busy = name;
  try {
    return await fn();
  } finally {
    busy = null;
  }
}

const routes: [string, RegExp, (m: RegExpMatchArray, b: Record<string, unknown>) => Promise<[number, unknown]>][] = [
  ['GET', /^\/health$/, async () => [200, { ok: true, busy, paused: PAUSED === '1', github: Boolean(repo) }]],
  ['POST', /^\/daily$/, async () => {
    if (PAUSED === '1') return [200, { paused: true }];
    const r = await exclusive('daily', () => runDaily(db, repo, extractWithClaude, proposeWithClaude));
    if (!('busy' in r)) await pingMonitor(r.errors.length ? 'fail' : 'ok', r.errors.map((e) => `${e.tool}: ${e.step}: ${e.error}`).join('\n'));
    return ['busy' in r ? 409 : 200, r];
  }],
  ['POST', /^\/proposals\/(\d+)\/approve$/, async (m, b) => {
    if (!repo) return [503, { error: 'GITHUB_TOKEN is not set' }];
    if (typeof b.sha !== 'string') return [400, { error: 'sha is required' }];
    const decision = await approveProposal(db, repo, m[1]!, b.sha);
    return [200, { decision, ...(await prOf(m[1]!)) }];
  }],
  ['POST', /^\/proposals\/(\d+)\/reject$/, async (m, b) => {
    if (!repo) return [503, { error: 'GITHUB_TOKEN is not set' }];
    const reason = typeof b.reason === 'string' && b.reason.trim() ? b.reason.trim().slice(0, 500) : null;
    const decision = await rejectProposal(db, repo, m[1]!, reason);
    return [200, { decision, ...(await prOf(m[1]!)) }];
  }],
  ['POST', /^\/weekly-dates$/, async () => {
    if (!repo) return [503, { error: 'GITHUB_TOKEN is not set' }];
    const r = await exclusive('weekly-dates', () => weeklyDates(db, repo));
    return ['busy' in r ? 409 : 200, r];
  }],
  ['POST', /^\/weekly-report$/, async (_m, b) => {
    const r = await exclusive('weekly-report', () => weeklyReport(db, repo, { force: b.force === true }));
    return ['busy' in r ? 409 : 200, r];
  }],
];

/**
 * Tells an outside monitor (healthchecks.io style: URL, URL/fail) that the daily run finished.
 * If the server is down, no ping arrives and the monitor raises the alarm: a dead server cannot send one itself.
 */
async function pingMonitor(status: 'ok' | 'fail', detail: string) {
  const url = process.env.MONITOR_PING_URL;
  if (!url) return;
  try {
    await fetch(status === 'ok' ? url : `${url}/fail`, { method: 'POST', body: detail.slice(0, 10_000), signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    console.error('monitor ping failed:', (e as Error).message);
  }
}

async function prOf(id: string) {
  const r = await db.query<{ tool: string; pr_url: string; state: string }>('SELECT tool, pr_url, state FROM proposals WHERE id = $1', [id]);
  return r.rows[0] ?? {};
}

const server = createServer(async (req, res) => {
  try {
    if (req.headers['x-worker-token'] !== WORKER_TOKEN) return send(res, 401, { error: 'unauthorized' });
    const path = new URL(req.url ?? '/', 'http://worker').pathname;
    for (const [method, pattern, handler] of routes) {
      const m = path.match(pattern);
      if (m && req.method === method) {
        const [status, data] = await handler(m, await body(req));
        return send(res, status, data);
      }
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    console.error(e);
    send(res, 500, { error: (e as Error).message });
  }
});
// A daily run takes minutes; n8n waits for the answer.
server.requestTimeout = 30 * 60_000;
server.listen(Number(WORKER_PORT), WORKER_HOST, () => console.log(`worker on http://${WORKER_HOST}:${WORKER_PORT}${repo ? '' : ' (no GITHUB_TOKEN: checks only)'}`));
