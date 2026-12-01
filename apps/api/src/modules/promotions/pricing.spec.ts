import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { availableOffers, bestOffer, couponProblem, discountFor, finalPrice, type CouponRow } from './pricing';

const coupon = (over: Partial<CouponRow> = {}): CouponRow => ({
  code: 'FIRSTCERT90', description: '', percent_off: 90, amount_off_minor: null, applies_to: ['certificate'],
  first_purchase_only: true, max_redemptions: null, per_user_limit: 1, valid_from: null, valid_until: null, active: true, ...over,
});
const fresh = { total: 0, byUser: 0, hasPurchased: false };

describe('couponProblem', () => {
  it('accepts FIRSTCERT90 on a first certificate', () => {
    assert.equal(couponProblem(coupon(), 'certificate', fresh), null);
  });
  it('refuses it after a first purchase, a second use, or on credit packs', () => {
    assert.match(couponProblem(coupon(), 'certificate', { ...fresh, hasPurchased: true })!, /first purchase/);
    assert.match(couponProblem(coupon(), 'certificate', { ...fresh, byUser: 1 })!, /already used/);
    assert.match(couponProblem(coupon(), 'credit_pack', fresh)!, /cannot be used here/);
  });
  it('refuses unknown, inactive, expired, early and exhausted coupons', () => {
    assert.ok(couponProblem(undefined, 'certificate', fresh));
    assert.ok(couponProblem(coupon({ active: false }), 'certificate', fresh));
    const now = new Date('2026-12-01T00:00:00Z');
    assert.match(couponProblem(coupon({ valid_until: new Date('2026-11-30') }), 'certificate', fresh, now)!, /expired/);
    assert.match(couponProblem(coupon({ valid_from: new Date('2026-12-02') }), 'certificate', fresh, now)!, /not active yet/);
    assert.match(couponProblem(coupon({ max_redemptions: 5 }), 'certificate', { ...fresh, total: 5 })!, /fully used/);
  });
});

describe('discounts', () => {
  it('takes 90% off ₹99, leaving ₹9.90', () => {
    const d = discountFor(coupon(), 9900);
    assert.deepEqual(finalPrice(9900, d), { discountMinor: 8910, finalMinor: 990 });
  });
  it('never discounts below zero or more than the price', () => {
    assert.equal(discountFor({ percent_off: null, amount_off_minor: 50_000 }, 9900), 9900);
    assert.deepEqual(finalPrice(9900, 9900), { discountMinor: 9900, finalMinor: 0 });
  });
  it('keeps a non-zero price chargeable (at least ₹1)', () => {
    assert.deepEqual(finalPrice(9900, 9850), { discountMinor: 9800, finalMinor: 100 });
  });
});

describe('offers', () => {
  const settings = {
    firstPurchase: { percentOff: 20 },
    winback: { percentOff: 15, inactiveDays: 60 },
    campaigns: [{ id: 'diwali', percentOff: 25, endsAt: '2026-12-31T00:00:00Z' }],
  };
  const now = new Date('2026-12-01T00:00:00Z');

  it('gives a first-purchase offer to someone who never bought', () => {
    const offers = availableOffers(settings, { lastPurchaseAt: null, claims: [], usedClaims: [] }, now);
    assert.deepEqual(offers.map((o) => o.id), ['first_purchase', 'diwali']);
    // The campaign is not claimed, so the first-purchase offer applies.
    assert.equal(bestOffer(offers)?.id, 'first_purchase');
  });
  it('gives a win-back offer after the quiet spell, and a claimed campaign beats it', () => {
    const last = new Date('2026-09-01T00:00:00Z');
    const offers = availableOffers(settings, { lastPurchaseAt: last, claims: ['diwali'], usedClaims: [] }, now);
    assert.deepEqual(offers.map((o) => o.id), ['winback', 'diwali']);
    assert.equal(bestOffer(offers)?.id, 'diwali');
  });
  it('drops used and ended campaigns and ignores silly percentages', () => {
    const offers = availableOffers(
      { firstPurchase: { percentOff: 95 }, campaigns: [{ id: 'old', percentOff: 10, endsAt: '2026-01-01' }, { id: 'used', percentOff: 10 }] },
      { lastPurchaseAt: null, claims: [], usedClaims: ['used'] }, now,
    );
    assert.deepEqual(offers, []);
  });
});
