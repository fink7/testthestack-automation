import type { Found } from './diff.ts';
import type { Watch } from './sources.ts';

export type Expected = Omit<Found, 'quote'> | { key: string; status: 'not_found' };

export interface EvalCase {
  id: string;
  /** What is being tested: real, changed, removed, wrong-view, attack, currency, empty or synthetic. */
  kind: string;
  tool: string;
  watch: Watch[];
  text: string;
  /** The right answer. */
  expected: Record<string, Expected>;
  /** The baseline the reading is compared with, as in production. Empty for invented pages. */
  approved: Record<string, Found>;
}
