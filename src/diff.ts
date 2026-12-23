import type { Reading } from './verify.ts';

export type Found = Extract<Reading, { status: 'found' }>;

/** Everything about a price that matters to a reader, as one comparable string. */
export function describe(r: Reading): string {
  if (r.status !== 'found') return r.status === 'not_found' ? 'not on the page' : `unreliable: ${r.reason}`;
  const renewal = r.renewalAmount === null ? '' : `, renews at ${r.renewalAmount.toFixed(2)}`;
  return `${r.currency} ${r.amount.toFixed(2)}${r.isPromo ? ' (promo)' : ''}${renewal}`;
}

export type Difference = null | { oldValue: string; newValue: string; review: string | null };

/**
 * review = why a person must look at it before anything is proposed; null = an ordinary price change.
 * An offer label that comes or goes over the same price is not a change: no article has anything to correct.
 * anyCurrency: see Source.anyCurrency.
 */
export function diff(approved: Found, now: Reading, anyCurrency = false): Difference {
  const price = (r: Found) => describe({ ...r, isPromo: false, currency: anyCurrency ? '' : r.currency });
  if (now.status === 'found' && price(now) === price(approved)) return null;
  const [oldValue, newValue] = [describe(approved), describe(now)];
  let review: string | null = null;
  if (now.status === 'not_found') review = 'price disappeared from the page';
  else if (now.status === 'rejected') review = now.reason;
  else if (now.currency !== approved.currency) review = 'different currency';
  else if (Math.abs(now.amount - approved.amount) > approved.amount / 2) review = 'changed by more than 50%';
  return { oldValue, newValue, review };
}
