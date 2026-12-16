// The few GitHub REST calls the worker needs, with a token that can only touch the website repository.
import { ARTICLES_DIR, TOOLS_DIR, type SiteFile } from './site-text.ts';

export interface PullRequest { number: number; url: string; headSha: string; state: 'open' | 'closed'; merged: boolean }
export type Checks = 'success' | 'pending' | 'failure' | 'none';

/** What the proposal flow needs from GitHub. Tests use an in-memory stand-in. */
export interface SiteRepo {
  mainSha(): Promise<string>;
  files(sha: string): Promise<SiteFile[]>;
  /** Creates the branch with one commit on top of base. Returns the commit SHA. */
  commit(branch: string, base: string, files: SiteFile[], message: string): Promise<string>;
  openPr(branch: string, title: string, body: string): Promise<PullRequest>;
  pr(number: number): Promise<PullRequest>;
  checks(sha: string): Promise<Checks>;
  /** Merges only if the head is still exactly this SHA. */
  merge(number: number, sha: string): Promise<void>;
  close(number: number, comment: string): Promise<void>;
  deleteBranch(branch: string): Promise<void>;
}

export class GitHubError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export class GitHub implements SiteRepo {
  private readonly repo: string;
  private readonly token: string;
  constructor(repo: string, token: string) { this.repo = repo; this.token = token; }

  static fromEnv(): GitHub {
    const { SITE_REPO = 'fink7/testthestack', GITHUB_TOKEN } = process.env;
    if (!GITHUB_TOKEN) throw new Error('GITHUB_TOKEN is empty. Create a fine-grained token for the website repository and paste it into .env.');
    return new GitHub(SITE_REPO, GITHUB_TOKEN);
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`https://api.github.com/repos/${this.repo}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'testthestack-price-monitor',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new GitHubError(res.status, `GitHub ${method} ${path}: ${res.status} ${(await res.text()).slice(0, 300)}`);
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  async mainSha() {
    return (await this.call<{ object: { sha: string } }>('GET', '/git/ref/heads/main')).object.sha;
  }

  async files(sha: string) {
    const tree = await this.call<{ tree: { path: string; type: string; sha: string }[]; truncated: boolean }>('GET', `/git/trees/${sha}?recursive=1`);
    if (tree.truncated) throw new Error('Repository tree is too large to read in one call');
    const wanted = tree.tree.filter((t) => t.type === 'blob' && (
      (t.path.startsWith(`${TOOLS_DIR}/`) && t.path.endsWith('.json')) || (t.path.startsWith(`${ARTICLES_DIR}/`) && t.path.endsWith('.mdx'))));
    return Promise.all(wanted.map(async (t) => {
      const blob = await this.call<{ content: string }>('GET', `/git/blobs/${t.sha}`);
      return { path: t.path, content: Buffer.from(blob.content, 'base64').toString('utf8') };
    }));
  }

  async commit(branch: string, base: string, files: SiteFile[], message: string) {
    const baseCommit = await this.call<{ tree: { sha: string } }>('GET', `/git/commits/${base}`);
    const tree = await this.call<{ sha: string }>('POST', '/git/trees', {
      base_tree: baseCommit.tree.sha,
      tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })),
    });
    const commit = await this.call<{ sha: string }>('POST', '/git/commits', { message, tree: tree.sha, parents: [base] });
    await this.call('POST', '/git/refs', { ref: `refs/heads/${branch}`, sha: commit.sha });
    return commit.sha;
  }

  private toPr(p: { number: number; html_url: string; head: { sha: string }; state: 'open' | 'closed'; merged?: boolean; merged_at?: string | null }): PullRequest {
    return { number: p.number, url: p.html_url, headSha: p.head.sha, state: p.state, merged: Boolean(p.merged ?? p.merged_at) };
  }

  async openPr(branch: string, title: string, body: string) {
    try {
      return this.toPr(await this.call('POST', '/pulls', { title, body, head: branch, base: 'main' }));
    } catch (e) {
      // Already opened by an earlier attempt: use that one instead of a second.
      if (!(e instanceof GitHubError) || e.status !== 422) throw e;
      const owner = this.repo.split('/')[0];
      const [existing] = await this.call<Parameters<GitHub['toPr']>[0][]>('GET', `/pulls?head=${owner}:${encodeURIComponent(branch)}&state=open`);
      if (!existing) throw e;
      return this.toPr(existing);
    }
  }

  async pr(number: number) {
    return this.toPr(await this.call('GET', `/pulls/${number}`));
  }

  async checks(sha: string): Promise<Checks> {
    const { workflow_runs: runs } = await this.call<{ workflow_runs: { status: string; conclusion: string | null }[] }>('GET', `/actions/runs?head_sha=${sha}`);
    if (!runs.length) return 'none';
    if (runs.some((r) => r.status !== 'completed')) return 'pending';
    return runs.every((r) => r.conclusion === 'success' || r.conclusion === 'skipped') ? 'success' : 'failure';
  }

  async merge(number: number, sha: string) {
    await this.call('PUT', `/pulls/${number}/merge`, { sha, merge_method: 'squash' });
  }

  async close(number: number, comment: string) {
    await this.call('POST', `/issues/${number}/comments`, { body: comment });
    await this.call('PATCH', `/pulls/${number}`, { state: 'closed' });
  }

  /**
   * Writes one file straight to main. Only for files the website build ignores (the weekly report under
   * reports/): a push to main deploys the site only when site/ or deploy/ changes.
   */
  async putFile(path: string, content: string, message: string): Promise<string> {
    if (!path.startsWith('reports/')) throw new Error(`putFile writes only under reports/, not ${path}`);
    const url = `/contents/${path.split('/').map(encodeURIComponent).join('/')}`;
    let sha: string | undefined;
    try {
      sha = (await this.call<{ sha: string }>('GET', `${url}?ref=main`)).sha;
    } catch (e) {
      if (!(e instanceof GitHubError) || e.status !== 404) throw e;
    }
    const r = await this.call<{ content: { html_url: string } }>('PUT', url, { message, content: Buffer.from(content).toString('base64'), branch: 'main', ...(sha ? { sha } : {}) });
    return r.content.html_url;
  }

  async deleteBranch(branch: string) {
    try {
      await this.call('DELETE', `/git/refs/heads/${branch}`);
    } catch (e) {
      if (!(e instanceof GitHubError) || e.status !== 422) throw e; // already gone
    }
  }
}
