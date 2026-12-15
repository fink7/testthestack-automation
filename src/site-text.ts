// Where the website quotes a tool's prices. Pure code over file contents, so it is tested without GitHub.
import { hasAmount } from './amount.ts';

export interface SiteFile {
  /** Path in the website repository, e.g. site/src/content/articles/kit-pricing.mdx */
  path: string;
  content: string;
}

export interface Block {
  /** Stable id Claude refers to, e.g. "kit-pricing.mdx#12" (file name and first line). */
  id: string;
  path: string;
  line: number;
  text: string;
  inFrontmatter: boolean;
}

export const TOOLS_DIR = 'site/src/content/tools';
export const ARTICLES_DIR = 'site/src/content/articles';

/** "$39", "$10.80", "$5,389", "€87.20", "90%": the way articles write an amount. */
export function money(amount: number, currency: string): string {
  const fixed = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  const [whole = '0', cents] = fixed.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (cents ? `.${cents}` : '');
  if (currency === '%') return `${grouped}%`;
  return `${currency === 'EUR' ? '€' : '$'}${grouped}`;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (s: string) => new RegExp(`(?<![\\p{L}\\d])${escape(s)}(?![\\p{L}\\d])`, 'iu');

/** The tool's own JSON file, and every article that names the tool or links to it. */
export function belongsTo(file: SiteFile, tool: string, toolName: string): boolean {
  if (file.path === `${TOOLS_DIR}/${tool}.json`) return true;
  if (!file.path.startsWith(`${ARTICLES_DIR}/`) || !file.path.endsWith('.mdx')) return false;
  return word(toolName).test(file.content) || file.content.includes(`tool="${tool}"`) || new RegExp(`^\\s+- ${escape(tool)}$`, 'm').test(file.content);
}

/**
 * Splits a file into the pieces a reader sees as one unit: a paragraph, a table row, a list item,
 * or one frontmatter field (folded YAML values span several lines).
 */
export function blocks(file: SiteFile): Block[] {
  const name = file.path.split('/').pop()!;
  const lines = file.content.split('\n');
  const out: Block[] = [];
  let current: { line: number; rows: string[]; fm: boolean } | null = null;
  const flush = () => {
    if (current && current.rows.join('').trim()) {
      out.push({ id: `${name}#${current.line}`, path: file.path, line: current.line, text: current.rows.join('\n'), inFrontmatter: current.fm });
    }
    current = null;
  };
  const isJson = file.path.endsWith('.json');
  let fence = 0; // 0 before frontmatter, 1 inside it, 2 after it
  lines.forEach((row, i) => {
    const line = i + 1;
    if (!isJson && row === '---' && fence < 2) { flush(); fence++; return; }
    const fm = !isJson && fence === 1;
    const starts = isJson ? true
      : fm ? /^\s*(- )?[A-Za-z]+:/.test(row)
      : /^\s*(\||[-*] |\d+\. |#|!\[|<)/.test(row) || !current;
    if (!row.trim()) return flush();
    if (starts || (current && current.fm !== fm)) flush();
    current ??= { line, rows: [], fm };
    current.rows.push(row);
  });
  flush();
  return out;
}

/** Blocks that quote one of these amounts and are about this tool (its name or one of its plans is in the block or the file is the tool's own). */
export function findMentions(files: SiteFile[], tool: string, toolName: string, amounts: string[], plans: string[]): Block[] {
  const own = `${TOOLS_DIR}/${tool}.json`;
  return files
    .filter((f) => belongsTo(f, tool, toolName))
    .flatMap(blocks)
    .filter((b) => amounts.some((a) => hasAmount(b.text, a)))
    .filter((b) => b.path === own || word(toolName).test(b.text) || plans.some((p) => word(p).test(b.text)) || b.text.includes(`tool="${tool}"`));
}
