// Affiliate clicks on testthestack.com/go/<tool>/, counted by the website's Worker in Cloudflare D1.
// Read through the D1 REST API with a token that has D1 Read only. The SQL is fixed here; nothing from the
// model or the MCP client is put into it except a whole number of days, passed as a parameter.

/**
 * confirmed: 1 = a browser followed a link on one of the site's pages, 0 = the request doesn't look like that,
 * missing or null = counted before the website started checking (its migration 0002). placement: which link on the page.
 */
export interface Click { ts: string; tool: string; page: string | null; placement?: string | null; confirmed?: number | null }

export interface ClickSource {
  /** Clicks with ts >= since (ISO time), oldest first. */
  since(since: string): Promise<Click[]>;
}

export class D1Clicks implements ClickSource {
  private readonly url: string;
  private readonly token: string;
  constructor(accountId: string, databaseId: string, token: string) {
    this.url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
    this.token = token;
  }

  static fromEnv(): D1Clicks | null {
    const { CLOUDFLARE_ACCOUNT_ID, D1_DATABASE_ID, D1_READ_TOKEN } = process.env;
    return CLOUDFLARE_ACCOUNT_ID && D1_DATABASE_ID && D1_READ_TOKEN ? new D1Clicks(CLOUDFLARE_ACCOUNT_ID, D1_DATABASE_ID, D1_READ_TOKEN) : null;
  }

  async since(since: string): Promise<Click[]> {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      // * instead of names: placement and confirmed don't exist until the website's migration 0002 is applied.
      body: JSON.stringify({ sql: 'SELECT * FROM clicks WHERE ts >= ?1 ORDER BY ts', params: [since] }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json()) as { success: boolean; errors?: { message: string }[]; result?: { results?: Click[] }[] };
    if (!res.ok || !body.success) throw new Error(`D1 query failed: ${res.status} ${body.errors?.map((e) => e.message).join('; ') ?? ''}`);
    return body.result?.[0]?.results ?? [];
  }
}

/**
 * Bursts are 5+ clicks whose first and last are at most 60 s apart: usually a scanner with a browser user agent.
 * They are counted apart and left out of the real totals (same rule as deploy/weekly-report.mjs on the website).
 */
export function splitBursts(rows: Click[]): { real: Click[]; burst: Click[] } {
  const time = (r: Click) => Date.parse(r.ts);
  const inBurst = new Set<number>();
  for (let i = 0; i < rows.length; i++) {
    let j = i;
    while (j + 1 < rows.length && time(rows[j + 1]!) - time(rows[i]!) <= 60_000) j++;
    if (j - i + 1 >= 5) for (let k = i; k <= j; k++) inBurst.add(k);
  }
  return { real: rows.filter((_, i) => !inBurst.has(i)), burst: rows.filter((_, i) => inBurst.has(i)) };
}

export function countBy<T>(list: T[], key: (x: T) => string): { name: string; clicks: number }[] {
  const m = new Map<string, number>();
  for (const x of list) m.set(key(x), (m.get(key(x)) ?? 0) + 1);
  return [...m].map(([name, clicks]) => ({ name, clicks })).sort((a, b) => b.clicks - a.clicks || a.name.localeCompare(b.name));
}
