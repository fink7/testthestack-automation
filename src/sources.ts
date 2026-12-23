import { readFile } from 'node:fs/promises';

/** One price the website's articles quote and we therefore keep an eye on. */
export interface Watch {
  key: string;
  /** Plan name as written on the page. The evidence quote must contain it. */
  plan: string;
  tier: string;
  billing: string;
  /** What the amount means, e.g. "per month" or "total per year". */
  unit: string;
  /** View the evidence must come from. Kit shows "$33/mo" under yearly billing, which is not the monthly price. */
  view?: string;
  /** Words the evidence quote must contain, e.g. "billed annually" for a yearly total. */
  mustSay?: string;
  /** Words that prove the view is in the wrong state, e.g. "billed annually" in the monthly view. Checked by code, not sent to Claude. */
  viewMustNotSay?: string;
}

/** One state of the page. The actions are done in this order, on top of the state the previous view left. */
export interface View {
  name: string;
  /** Exact text of a control to press. */
  click?: string;
  /** Exact text of an option to choose in a drop-down list. */
  select?: string;
  /** CSS selector of a control that has no text of its own, such as a switch. */
  clickSelector?: string;
  /** A labelled field to type into. */
  fill?: { label: string; value: string };
}

export interface Source {
  tool: string;
  /** Tool name as articles write it; only needed when the website has no tools/<tool>.json (the test tool). */
  name?: string;
  url: string;
  /** Amounts the website currently publishes for this tool, used as a sanity check. */
  known: string[];
  /** manual = the site does not let us read it automatically; a person checks it. */
  mode: 'auto' | 'manual';
  /** Currency the page shows to us in Europe. Never converted. */
  currency: string | null;
  /** The page shows the same number in dollars on one visit and in euros on the next (Framer: $10, €10). Only the number counts. */
  anyCurrency?: boolean;
  views?: View[];
  /** Lines between which the prices are. Everything else (banners, menus, testimonials) is ignored. */
  section?: { start: string; end: string };
  watch?: Watch[];
  /** Time for client-side prices to load. A page that still shows "--" for a price then gets up to three times as long again. */
  waitMs?: number;
}

/** EXTRA_SOURCES adds sources from another file, used for the end-to-end test with an invented tool. */
export async function loadSources(file = 'config/sources.json'): Promise<Source[]> {
  const sources = JSON.parse(await readFile(file, 'utf8')) as Source[];
  const extra = process.env.EXTRA_SOURCES;
  return extra ? [...sources, ...(JSON.parse(await readFile(extra, 'utf8')) as Source[])] : sources;
}
