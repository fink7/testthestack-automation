// Read-only tools over the monitor's data, shared by the MCP server (src/mcp.ts) and the weekly report agent.
// Every number a tool returns is computed here, in SQL or code, and already rounded: the model only picks
// which tools to call and puts the numbers into words. Inputs are bounded by the schemas, and no input is
// ever put into SQL text.
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Source } from '../sources.ts';
import { countBy, splitBursts, type Click, type ClickSource } from './clicks.ts';
import type { SearchRow, SearchSource } from './search-console.ts';

export interface ToolDeps {
  db: Pool;
  sources: Source[];
  clicks: ClickSource | null;
  search: SearchSource | null;
  now?: () => Date;
}

export interface ReportTool<S extends z.ZodObject = z.ZodObject> {
  name: string;
  description: string;
  input: S;
  run(deps: ToolDeps, input: z.infer<S>): Promise<unknown>;
}

/** Claude API spend the plan aims for and the hard monthly limit set in the Claude Console (USD). */
export const LLM_BUDGET = { targetPerMonth: 5, limitPerMonth: 10 };
/** The invented tool of the end-to-end tests: its changes are not real price changes. */
export const TEST_TOOLS = new Set(['monitor-test']);
const OPEN_STATES = ['seen_once', 'confirmed', 'needs_review', 'pr_open'];

const days = (max: number, dflt: number) => z.number().int().min(1).max(max).default(dflt).describe(`Length of the period in days, 1-${max}. Default ${dflt}.`);
const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;
const pctChange = (now: number, before: number) => (before ? r1(((now - before) / before) * 100) : null);
/** Calendar date in Slovenia, YYYY-MM-DD. */
export const localDate = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Ljubljana' });
const addDays = (date: string, n: number) => localDate(new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000));

const tool = <S extends z.ZodObject>(t: ReportTool<S>) => t;

export const reportTools = [
  tool({
    name: 'price_changes',
    description: 'Price changes the monitor found on official pricing pages: new ones in the period and every one still open, with state (seen_once = seen on one day only, confirmed = seen two days running, needs_review = unusual, pr_open = pull request waiting for approval, approved, rejected, dismissed) and pull request link. Changes of the invented test tool are flagged is_test and are not real price changes.',
    input: z.object({ days: days(366, 7) }),
    async run({ db }, { days }) {
      const r = await db.query(
        `SELECT c.tool, c.key, c.old_value, c.new_value, c.state, c.reason,
                to_char(c.first_seen_on, 'YYYY-MM-DD') AS first_seen_on, to_char(c.last_seen_on, 'YYYY-MM-DD') AS last_seen_on,
                p.pr_url, p.state AS pr_state
         FROM changes c LEFT JOIN proposals p ON p.id = c.proposal_id
         WHERE c.last_seen_on >= current_date - $1::int OR c.state = ANY($2)
         ORDER BY c.last_seen_on DESC, c.tool, c.key LIMIT 100`, [days, OPEN_STATES]);
      const changes = r.rows.map((c) => ({ ...c, is_test: TEST_TOOLS.has(c.tool) }));
      const real = changes.filter((c) => !c.is_test);
      return {
        period_days: days,
        real_changes: real.length,
        open_real_changes: real.filter((c) => OPEN_STATES.includes(c.state)).length,
        by_state: countBy(real, (c) => c.state).map((s) => ({ state: s.name, count: s.clicks })),
        changes,
      };
    },
  }),
  tool({
    name: 'watched_prices',
    description: 'The approved prices the monitor compares every pricing page against (the current baseline): tool, price key, amount, currency, renewal amount and the date it was approved. Optionally for one tool.',
    input: z.object({ tool: z.string().regex(/^[a-z0-9-]{2,40}$/).optional().describe('Tool id such as kit or se-ranking. Omit for all tools.') }),
    async run({ db }, { tool }) {
      const r = await db.query(
        `SELECT tool, key, (reading->>'amount')::numeric AS amount, reading->>'currency' AS currency,
                (reading->>'renewal_amount')::numeric AS renewal_amount, to_char(approved_at, 'YYYY-MM-DD') AS approved_on
         FROM approved_prices WHERE ($1::text IS NULL OR tool = $1) AND NOT (tool = ANY($2)) ORDER BY tool, key LIMIT 300`,
        [tool ?? null, [...TEST_TOOLS]]);
      return { prices: r.rows.map((p) => ({ ...p, amount: p.amount === null ? null : Number(p.amount), renewal_amount: p.renewal_amount === null ? null : Number(p.renewal_amount) })) };
    },
  }),
  tool({
    name: 'monitor_health',
    description: 'Health of the price monitor in the period: on how many days it ran, and per pricing page the number of ok / needs_review / failed readings, the last outcome and the last problem. Also lists the manual pages a person has to check by hand, and pull requests still waiting.',
    input: z.object({ days: days(90, 7) }),
    async run({ db, sources }, { days }) {
      const runs = await db.query(
        `SELECT tool, count(*) FILTER (WHERE outcome = 'ok')::int AS ok, count(*) FILTER (WHERE outcome = 'needs_review')::int AS needs_review,
                count(*) FILTER (WHERE outcome = 'failed')::int AS failed,
                to_char(max(started_at) AT TIME ZONE 'Europe/Ljubljana', 'YYYY-MM-DD HH24:MI') AS last_run,
                (array_agg(outcome ORDER BY started_at DESC))[1] AS last_outcome,
                (array_agg(detail ORDER BY started_at DESC) FILTER (WHERE outcome <> 'ok'))[1] AS last_problem
         FROM runs WHERE started_at > now() - make_interval(days => $1) AND NOT (tool = ANY($2)) GROUP BY tool ORDER BY tool`, [days, [...TEST_TOOLS]]);
      const daysRun = await db.query<{ n: number }>(
        `SELECT count(DISTINCT (started_at AT TIME ZONE 'Europe/Ljubljana')::date)::int AS n FROM runs WHERE started_at > now() - make_interval(days => $1)`, [days]);
      const open = await db.query(
        `SELECT tool, pr_url, to_char(created_at AT TIME ZONE 'Europe/Ljubljana', 'YYYY-MM-DD') AS opened_on FROM proposals WHERE state = 'open' ORDER BY created_at`);
      const read = new Set(runs.rows.map((r) => r.tool));
      const auto = sources.filter((s) => s.mode === 'auto' && !TEST_TOOLS.has(s.tool));
      return {
        period_days: days,
        days_with_runs: daysRun.rows[0]?.n ?? 0,
        auto_pages: auto.length,
        manual_pages: sources.filter((s) => s.mode === 'manual').map((s) => ({ tool: s.tool, url: s.url })),
        auto_pages_never_read: auto.filter((s) => !read.has(s.tool)).map((s) => s.tool),
        per_page: runs.rows,
        pages_with_problems: runs.rows.filter((r) => r.needs_review + r.failed > 0).length,
        open_pull_requests: open.rows,
      };
    },
  }),
  tool({
    name: 'llm_costs',
    description: 'Claude API spend of the monitor and this report in USD: in the period by purpose and model, month to date, and the monthly target and hard limit.',
    input: z.object({ days: days(366, 7) }),
    async run({ db }, { days }) {
      const r = await db.query(
        `SELECT purpose, model, count(*)::int AS calls, sum(cost_usd)::float AS cost_usd, sum(input_tokens)::int AS input_tokens, sum(output_tokens)::int AS output_tokens
         FROM llm_calls WHERE created_at > now() - make_interval(days => $1) GROUP BY purpose, model ORDER BY 4 DESC`, [days]);
      const month = await db.query<{ cost: number | null; calls: number }>(
        `SELECT sum(cost_usd)::float AS cost, count(*)::int AS calls FROM llm_calls
         WHERE created_at >= date_trunc('month', now() AT TIME ZONE 'Europe/Ljubljana') AT TIME ZONE 'Europe/Ljubljana'`);
      const total = r.rows.reduce((s, x) => s + x.cost_usd, 0);
      const mtd = month.rows[0]?.cost ?? 0;
      return {
        period_days: days,
        period_cost_usd: r2(total),
        period_calls: r.rows.reduce((s, x) => s + x.calls, 0),
        by_purpose: r.rows.map((x) => ({ ...x, cost_usd: r2(x.cost_usd) })),
        month_to_date_usd: r2(mtd),
        month_to_date_calls: month.rows[0]?.calls ?? 0,
        monthly_target_usd: LLM_BUDGET.targetPerMonth,
        monthly_limit_usd: LLM_BUDGET.limitPerMonth,
        month_to_date_pct_of_target: r1((mtd / LLM_BUDGET.targetPerMonth) * 100),
      };
    },
  }),
  tool({
    name: 'affiliate_clicks',
    description: 'Outbound affiliate clicks on testthestack.com/go/<tool>/ in the period and the period before it. Bursts (5+ clicks within 60 s, almost always bots) are counted apart. confirmed = a browser followed a link on one of our pages; only these are reliable, and the tables by tool, page and placement on the page contain only these. unconfirmed = mostly bots, a few visitors who hide where they came from. before_check = clicks from before the website started checking (December 2026), quality unknown: never present them as real clicks, and do not read a rise in confirmed clicks as growth while the previous period still contains them.',
    input: z.object({ days: days(90, 7), limit: z.number().int().min(1).max(30).default(15).describe('Rows per table. Default 15.') }),
    async run({ clicks, now = () => new Date() }, { days, limit }) {
      if (!clicks) throw new Error('Click data is not configured (D1_READ_TOKEN, CLOUDFLARE_ACCOUNT_ID, D1_DATABASE_ID).');
      const end = now();
      const start = new Date(end.getTime() - days * 86_400_000);
      const before = new Date(end.getTime() - 2 * days * 86_400_000);
      const iso = (d: Date) => d.toISOString().slice(0, 19) + 'Z';
      const { real, burst } = splitBursts(await clicks.since(iso(before)));
      const inPeriod = real.filter((c) => c.ts >= iso(start));
      const beforePeriod = real.filter((c) => c.ts < iso(start));
      const isConfirmed = (c: Click) => c.confirmed === 1;
      const cur = inPeriod.filter(isConfirmed);
      const prev = beforePeriod.filter(isConfirmed);
      const unchecked = (list: Click[]) => list.filter((c) => c.confirmed == null).length;
      const prevByTool = new Map(countBy(prev, (c) => c.tool).map((x) => [x.name, x.clicks]));
      return {
        period: { from: iso(start), to: iso(end), days },
        confirmed_clicks: cur.length,
        confirmed_clicks_previous_period: prev.length,
        // No percentage while either period still has unchecked clicks: it would compare different things.
        change_pct: unchecked(inPeriod) || unchecked(beforePeriod) ? null : pctChange(cur.length, prev.length),
        unconfirmed_clicks: inPeriod.filter((c) => c.confirmed === 0).length,
        before_check_clicks: unchecked(inPeriod),
        before_check_clicks_previous_period: unchecked(beforePeriod),
        bot_burst_clicks: burst.filter((c) => c.ts >= iso(start)).length,
        by_tool: countBy(cur, (c) => c.tool).slice(0, limit).map((x) => ({ tool: x.name, clicks: x.clicks, previous_period: prevByTool.get(x.name) ?? 0 })),
        by_page: countBy(cur, (c) => c.page || '(unknown)').slice(0, limit).map((x) => ({ page: x.name, clicks: x.clicks })),
        by_placement: countBy(cur, (c) => c.placement || '(unknown)').map((x) => ({ placement: x.name, clicks: x.clicks })),
      };
    },
  }),
  tool({
    name: 'search_performance',
    description: 'Google Search Console for testthestack.com: clicks, impressions, CTR (%) and average position in the period and the period before it, with the top pages or queries by impressions. Google data lags, so the period ends 3 days ago.',
    input: z.object({
      days: days(90, 7),
      dimension: z.enum(['page', 'query', 'none']).default('page').describe('Rows by page or by query, or totals only.'),
      limit: z.number().int().min(1).max(25).default(10).describe('Rows. Default 10.'),
    }),
    async run({ search, now = () => new Date() }, { days, dimension, limit }) {
      if (!search) throw new Error('Search Console is not configured (GSC_KEY_JSON).');
      const end = addDays(localDate(now()), -3);
      const start = addDays(end, -(days - 1));
      const prevEnd = addDays(start, -1);
      const prevStart = addDays(prevEnd, -(days - 1));
      const [cur] = await search.query(start, end, null, 1);
      const [prev] = await search.query(prevStart, prevEnd, null, 1);
      const rows = dimension === 'none' ? [] : await search.query(start, end, dimension, 1000);
      return {
        period: { from: start, to: end, days },
        previous_period: { from: prevStart, to: prevEnd },
        totals: totals(cur),
        totals_previous_period: totals(prev),
        impressions_change_pct: pctChange(cur?.impressions ?? 0, prev?.impressions ?? 0),
        clicks_change_pct: pctChange(cur?.clicks ?? 0, prev?.clicks ?? 0),
        rows: [...rows].sort((a, b) => b.impressions - a.impressions).slice(0, limit).map((r) => row(r, dimension)),
      };
    },
  }),
  tool({
    name: 'search_near_first_page',
    description: 'Search Console queries or pages with an average position between 8 and 20 (bottom of page 1 or page 2) and at least 5 impressions in the period, most impressions first: the cheapest ranking gains. Period ends 3 days ago.',
    input: z.object({
      days: days(90, 28),
      dimension: z.enum(['page', 'query']).default('query'),
      limit: z.number().int().min(1).max(25).default(10),
    }),
    async run({ search, now = () => new Date() }, { days, dimension, limit }) {
      if (!search) throw new Error('Search Console is not configured (GSC_KEY_JSON).');
      const end = addDays(localDate(now()), -3);
      const start = addDays(end, -(days - 1));
      const rows = (await search.query(start, end, dimension, 1000)).filter((r) => r.position >= 8 && r.position <= 20 && r.impressions >= 5);
      return {
        period: { from: start, to: end, days },
        matching: rows.length,
        rows: rows.sort((a, b) => b.impressions - a.impressions).slice(0, limit).map((r) => row(r, dimension)),
      };
    },
  }),
] as const;

function totals(r: SearchRow | undefined) {
  return r ? { clicks: r.clicks, impressions: r.impressions, ctr_pct: r2(r.ctr * 100), position: r1(r.position) } : { clicks: 0, impressions: 0, ctr_pct: 0, position: null };
}

function row(r: SearchRow, dimension: string) {
  const key = r.keys[0] ?? '';
  return { [dimension]: dimension === 'page' ? key.replace(/^https?:\/\/[^/]+/, '') || '/' : key, ...totals(r) };
}

export const toolByName = (name: string) => reportTools.find((t) => t.name === name);

/** Validates the input and runs the tool. Errors come back as text so the caller can show or pass them on. */
export async function runTool(deps: ToolDeps, name: string, input: unknown): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
  const t = toolByName(name);
  if (!t) return { ok: false, error: `Unknown tool ${name}` };
  const parsed = t.input.safeParse(input ?? {});
  if (!parsed.success) return { ok: false, error: `Invalid input: ${parsed.error.message}` };
  try {
    return { ok: true, result: await (t.run as (d: ToolDeps, i: unknown) => Promise<unknown>)(deps, parsed.data) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
