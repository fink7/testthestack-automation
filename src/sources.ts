import { readFile } from 'node:fs/promises';

/** One price the website's articles quote and we therefore keep an eye on. */
export interface Watch {
  key: string;
  /** Plan name as written on the page. The evidence quote must contain it. */
  plan: string;
  tier: string;
  billing: 'monthly' | 'yearly' | 'one-time';
  /** What the amount means, e.g. "per month" or "total per year". */
  unit: string;
  /** View the evidence must come from. Kit shows "$33/mo" under yearly billing, which is not the monthly price. */
  view?: string;
  /** Words the evidence quote must contain, e.g. "billed annually" for a yearly total. */
  mustSay?: string;
}

export interface Source {
  tool: string;
  url: string;
  /** Amounts the website currently publishes for this tool, used as a sanity check. */
  known: string[];
  /** manual = the site does not let us read it automatically; a person checks it. */
  mode: 'auto' | 'manual';
  /** Currency the page shows to us in Europe. Never converted. */
  currency: string | null;
  /** Clicks needed to reach every price the articles quote. */
  interactions: string[];
  /** States of the page to read, in order. `click` is the exact text of the control to press first. */
  views?: { name: string; click?: string }[];
  /** Lines between which the prices are. Everything else (banners, menus, testimonials) is ignored. */
  section?: { start: string; end: string };
  watch?: Watch[];
  /** Time for client-side prices to load. */
  waitMs?: number;
}

export async function loadSources(file = 'config/sources.json'): Promise<Source[]> {
  return JSON.parse(await readFile(file, 'utf8')) as Source[];
}
