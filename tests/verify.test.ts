import assert from 'node:assert/strict';
import { test } from 'node:test';
import { containsAmount, hasAmount } from '../src/amount.ts';
import { diff, type Found } from '../src/diff.ts';
import type { RawPrice } from '../src/extract.ts';
import { cutSection, isChallenge } from '../src/page.ts';
import type { Watch } from '../src/sources.ts';
import { verify } from '../src/verify.ts';

// An invented vendor: real pricing pages are not ours to publish.
const PAGE = `=== VIEW: yearly ===
Starter
For small lists
$20/mo
$240 billed annually
Growth
$50/mo
$600 billed annually

=== VIEW: monthly ===
Starter
For small lists
$25/mo
Growth
$60/mo`;

const monthly: Watch = { key: 'starter-monthly', plan: 'Starter', tier: 'any', billing: 'monthly', unit: 'per month', view: 'monthly' };
const yearly: Watch = { key: 'starter-yearly', plan: 'Starter', tier: 'any', billing: 'yearly', unit: 'total per year', view: 'yearly', mustSay: 'billed annually' };
const answer = (over: Partial<RawPrice>): RawPrice => ({
  key: 'starter-monthly', status: 'found', amount: 25, currency: 'USD', quote: 'Starter For small lists $25/mo',
  is_promo: false, renewal_amount: null, renewal_quote: null, ...over,
});
const reason = (watch: Watch, over: Partial<RawPrice>) => {
  const [r] = verify([watch], [answer({ key: watch.key, ...over })], PAGE);
  return r?.status === 'rejected' ? r.reason : r?.status;
};

test('amounts are matched exactly', () => {
  assert.equal(containsAmount('$10/mo', 10, 'USD'), true);
  assert.equal(containsAmount('$109/mo', 10, 'USD'), false);
  assert.equal(containsAmount('$10.80/mo', 10, 'USD'), false);
  assert.equal(containsAmount('$9.00', 9, 'USD'), true);
  assert.equal(containsAmount('87,20 €', 87.2, 'EUR'), true);
  assert.equal(containsAmount('$1,200 a year', 1200, 'USD'), true);
  assert.equal(containsAmount('1200 subscribers', 1200, 'USD'), false);
  assert.equal(containsAmount('€25', 25, 'USD'), false);
  assert.equal(hasAmount('we keep 90% of it', '90%'), true);
  assert.equal(hasAmount('$5,389 a year', '$5,389'), true);
  assert.equal(hasAmount('$15,389 a year', '$5,389'), false);
});

test('a true price with evidence is accepted', () => {
  assert.equal(reason(monthly, {}), 'found');
  assert.equal(reason(yearly, { amount: 240, quote: 'Starter\nFor small lists\n$20/mo\n$240 billed annually' }), 'found');
});

test('an invented price or quote is rejected', () => {
  assert.equal(reason(monthly, { amount: 19 }), 'quote does not contain USD 19');
  assert.equal(reason(monthly, { amount: 19, quote: 'Starter $19/mo' }), 'quote is not in the "monthly" view');
  assert.equal(reason(monthly, { quote: '$25/mo' }), 'quote does not name the plan "Starter"');
  assert.equal(reason(monthly, { currency: 'EUR' }), 'quote does not contain EUR 25');
  assert.equal(reason(monthly, { quote: null }), 'incomplete answer');
});

test('the yearly price per month is not mistaken for the monthly price or the yearly total', () => {
  assert.equal(reason(monthly, { amount: 20, quote: 'Starter For small lists $20/mo' }), 'quote is not in the "monthly" view');
  assert.equal(reason(yearly, { amount: 20, quote: 'Starter For small lists $20/mo' }), 'quote does not say "billed annually"');
});

test('a missing or doubled answer is rejected, and "not found" is kept', () => {
  assert.equal(verify([monthly], [], PAGE)[0]?.status, 'rejected');
  assert.equal(verify([monthly], [answer({}), answer({})], PAGE)[0]?.status, 'rejected');
  assert.equal(reason(monthly, { status: 'not_found', amount: null, quote: null }), 'not_found');
});

test('a renewal price needs its own evidence', () => {
  assert.equal(reason(monthly, { renewal_amount: 60, renewal_quote: 'Growth $60/mo' }), 'found');
  assert.equal(reason(monthly, { renewal_amount: 70, renewal_quote: 'Growth $60/mo' }), 'renewal quote does not contain the renewal price');
  assert.equal(reason(monthly, { renewal_amount: 60, renewal_quote: null }), 'renewal quote is not on the page');
});

const old: Found = { key: 'k', status: 'found', amount: 20, currency: 'USD', isPromo: false, renewalAmount: null, quote: '' };

test('unusual changes go to a person', () => {
  assert.equal(diff(old, { ...old, quote: 'other words, same price' }), null);
  assert.deepEqual(diff(old, { ...old, amount: 25 }), { oldValue: 'USD 20.00', newValue: 'USD 25.00', review: null });
  assert.equal(diff(old, { ...old, amount: 31 })?.review, 'changed by more than 50%');
  assert.equal(diff(old, { ...old, currency: 'EUR' })?.review, 'different currency');
  assert.equal(diff(old, { key: 'k', status: 'not_found' })?.review, 'price disappeared from the page');
});

test('an offer label over the same price is not a change, a lower price or a new renewal price is', () => {
  assert.equal(diff(old, { ...old, isPromo: true }), null);
  assert.equal(diff({ ...old, isPromo: true }, old), null);
  assert.equal(diff(old, { ...old, isPromo: true, amount: 15 })?.newValue, 'USD 15.00 (promo)');
  assert.equal(diff(old, { ...old, isPromo: true, renewalAmount: 25 })?.newValue, 'USD 20.00 (promo), renews at 25.00');
});

test('the same number in the other currency is ignored only where the page switches between them', () => {
  assert.equal(diff(old, { ...old, currency: 'EUR' }, true), null);
  assert.equal(diff(old, { ...old, currency: 'EUR', amount: 22 }, true)?.review, 'different currency');
  assert.equal(diff(old, { ...old, amount: 25 }, true)?.newValue, 'USD 25.00');
});

test('only the pricing section is kept, and a changed layout is noticed', () => {
  assert.equal(cutSection('Menu\n Pricing \n\n$5\nFooter', { start: 'Pricing', end: 'Footer' }), 'Pricing\n$5');
  assert.equal(cutSection('Menu\n$5\nFooter', { start: 'Pricing', end: 'Footer' }), null);
});

test('a bot check is recognised', () => {
  assert.equal(isChallenge('Just a moment...', ''), true);
  assert.equal(isChallenge('Pricing', 'Verify you are human'), true);
  assert.equal(isChallenge('Pricing', 'Starter $25/mo'), false);
});

test('a view in the wrong state proves nothing, even if the quote is real', () => {
  const guarded = { ...monthly, viewMustNotSay: 'billed annually' };
  assert.equal(reason(guarded, {}), 'found');
  const switchFailed = PAGE.replace('$25/mo', '$20/mo\n$240 billed annually');
  const [r] = verify([guarded], [answer({ amount: 20, quote: 'Starter For small lists $20/mo' })], switchFailed);
  assert.match(r?.status === 'rejected' ? r.reason : '', /wrong state/);
});
