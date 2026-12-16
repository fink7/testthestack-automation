// Google Search Console, read with a service account that the property lists as a Restricted user.
// Only the read-only scope is requested. The key is in .env as base64 (GSC_KEY_JSON) or, on a laptop, a file
// outside Git (GSC_KEY_FILE). It never goes into the repository.
import { createSign } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export interface SearchRow { keys: string[]; clicks: number; impressions: number; ctr: number; position: number }
export type Dimension = 'page' | 'query' | 'date';

export interface SearchSource {
  /** Rows for the period (dates inclusive, YYYY-MM-DD). No dimension = one row of totals. */
  query(start: string, end: string, dimension: Dimension | null, rowLimit: number): Promise<SearchRow[]>;
}

const SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
const b64url = (x: string | Buffer) => Buffer.from(x).toString('base64url');

export class SearchConsole implements SearchSource {
  private readonly key: { client_email: string; private_key: string };
  private readonly site: string;
  private token: { value: string; expires: number } | null = null;
  constructor(key: { client_email: string; private_key: string }, site: string) {
    this.key = key;
    this.site = site;
  }

  static async fromEnv(): Promise<SearchConsole | null> {
    const { GSC_KEY_JSON, GSC_KEY_FILE, GSC_SITE = 'sc-domain:testthestack.com' } = process.env;
    if (!GSC_KEY_JSON && !GSC_KEY_FILE) return null;
    try {
      const raw = GSC_KEY_JSON ? Buffer.from(GSC_KEY_JSON, 'base64').toString('utf8') : await readFile(GSC_KEY_FILE!, 'utf8');
      return new SearchConsole(JSON.parse(raw), GSC_SITE);
    } catch (e) {
      // A broken key leaves the other tools working; the Search Console tools then say it is not configured.
      console.error(`Search Console key not readable: ${(e as Error).message}`);
      return null;
    }
  }

  /** OAuth 2.0 for service accounts: a signed JWT is exchanged for an access token valid for an hour. */
  private async accessToken(): Promise<string> {
    if (this.token && this.token.expires > Date.now() + 60_000) return this.token.value;
    const now = Math.floor(Date.now() / 1000);
    const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64url(JSON.stringify({ iss: this.key.client_email, scope: SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
    const signature = createSign('RSA-SHA256').update(`${head}.${claims}`).sign(this.key.private_key);
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claims}.${b64url(signature)}` }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await res.json()) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!res.ok || !body.access_token) throw new Error(`Google token: ${res.status} ${body.error_description ?? ''}`);
    this.token = { value: body.access_token, expires: Date.now() + (body.expires_in ?? 3600) * 1000 };
    return this.token.value;
  }

  async query(start: string, end: string, dimension: Dimension | null, rowLimit: number): Promise<SearchRow[]> {
    const res = await fetch(`https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(this.site)}/searchAnalytics/query`, {
      method: 'POST',
      headers: { authorization: `Bearer ${await this.accessToken()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ startDate: start, endDate: end, dimensions: dimension ? [dimension] : [], rowLimit, type: 'web' }),
      signal: AbortSignal.timeout(30_000),
    });
    const body = (await res.json()) as { rows?: SearchRow[]; error?: { message: string } };
    if (!res.ok) throw new Error(`Search Console: ${res.status} ${body.error?.message ?? ''}`);
    return body.rows ?? [];
  }
}
