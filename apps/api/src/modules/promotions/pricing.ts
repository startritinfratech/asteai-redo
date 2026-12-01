/**
 * Discount arithmetic for coupons and offers. Pure, so it is tested without a database.
 * Amounts are in minor units (paise).
 */

export type CouponPurpose = 'certificate' | 'credit_pack';
export const COUPON_PURPOSES: readonly CouponPurpose[] = ['certificate', 'credit_pack'];

export interface CouponRow {
  code: string;
  description: string;
  percent_off: number | null;
  amount_off_minor: number | null;
  applies_to: string[];
  first_purchase_only: boolean;
  max_redemptions: number | null;
  per_user_limit: number;
  valid_from: Date | null;
  valid_until: Date | null;
  active: boolean;
}

export interface CouponUsage {
  /** Redemptions by everyone. */
  total: number;
  /** Redemptions by this user. */
  byUser: number;
  /** The user has bought this kind of thing before. */
  hasPurchased: boolean;
}

/** Why a coupon cannot be used, in words the buyer can act on; null when it can. */
export function couponProblem(c: CouponRow | undefined, purpose: CouponPurpose, usage: CouponUsage, now = new Date()): string | null {
  if (!c || !c.active) return 'This coupon code is not valid';
  if (!c.applies_to.includes(purpose)) return 'This coupon cannot be used here';
  if (c.valid_from && now < new Date(c.valid_from)) return 'This coupon is not active yet';
  if (c.valid_until && now > new Date(c.valid_until)) return 'This coupon has expired';
  if (c.max_redemptions !== null && usage.total >= c.max_redemptions) return 'This coupon has been fully used';
  if (usage.byUser >= c.per_user_limit) return 'You have already used this coupon';
  if (c.first_purchase_only && usage.hasPurchased) return 'This coupon is only for your first purchase';
  return null;
}

/** The discount off `baseMinor`, never more than the price and never negative. */
export function discountFor(c: Pick<CouponRow, 'percent_off' | 'amount_off_minor'>, baseMinor: number): number {
  const raw = c.percent_off !== null && c.percent_off !== undefined
    ? Math.round((baseMinor * c.percent_off) / 100)
    : Number(c.amount_off_minor ?? 0);
  return Math.max(0, Math.min(baseMinor, raw));
}

/** Razorpay will not take an order under ₹1. */
export const MIN_CHARGE_MINOR = 100;

/**
 * The amount to charge after a discount. A discount that leaves a sliver under the
 * provider minimum is capped so the price stays chargeable; 0 stays 0 (free).
 */
export function finalPrice(baseMinor: number, discountMinor: number): { discountMinor: number; finalMinor: number } {
  let final = Math.max(0, baseMinor - discountMinor);
  if (final > 0 && final < MIN_CHARGE_MINOR) final = Math.min(baseMinor, MIN_CHARGE_MINOR);
  return { discountMinor: baseMinor - final, finalMinor: final };
}

// ── Credit-pack offers (deeptech first-purchase / win-back / campaign offers) ──────

export interface OfferSettings {
  firstPurchase?: { percentOff: number; label?: string } | null;
  winback?: { percentOff: number; inactiveDays: number; label?: string } | null;
  campaigns?: { id: string; percentOff: number; label?: string; startsAt?: string; endsAt?: string }[];
}

export interface Offer {
  id: string;
  kind: 'first_purchase' | 'winback' | 'campaign';
  percentOff: number;
  label: string;
  /** Campaign offers must be claimed before they apply. */
  claimed: boolean;
}

const pct = (v: unknown) => (Number.isInteger(v) && (v as number) > 0 && (v as number) <= 90 ? (v as number) : null);

/**
 * The offers a buyer qualifies for right now. `lastPurchaseAt` is their last paid credit
 * purchase (null: never bought); `claims` are campaign ids they claimed and have not used.
 */
export function availableOffers(
  settings: OfferSettings | null | undefined,
  history: { lastPurchaseAt: Date | null; claims: string[]; usedClaims: string[] },
  now = new Date(),
): Offer[] {
  const out: Offer[] = [];
  const s = settings ?? {};
  const first = pct(s.firstPurchase?.percentOff);
  if (first && !history.lastPurchaseAt) {
    out.push({ id: 'first_purchase', kind: 'first_purchase', percentOff: first, label: s.firstPurchase?.label || `${first}% off your first pack`, claimed: true });
  }
  const back = pct(s.winback?.percentOff);
  const days = Number(s.winback?.inactiveDays);
  if (back && history.lastPurchaseAt && Number.isFinite(days) && days > 0
      && now.getTime() - new Date(history.lastPurchaseAt).getTime() >= days * 86_400_000) {
    out.push({ id: 'winback', kind: 'winback', percentOff: back, label: s.winback?.label || `Welcome back: ${back}% off`, claimed: true });
  }
  for (const c of s.campaigns ?? []) {
    const p = pct(c?.percentOff);
    if (!p || typeof c.id !== 'string' || history.usedClaims.includes(c.id)) continue;
    if (c.startsAt && now < new Date(c.startsAt)) continue;
    if (c.endsAt && now > new Date(c.endsAt)) continue;
    out.push({ id: c.id, kind: 'campaign', percentOff: p, label: c.label || `${p}% off`, claimed: history.claims.includes(c.id) });
  }
  return out;
}

/** The best offer that applies without a further step (campaigns only once claimed). */
export function bestOffer(offers: Offer[]): Offer | null {
  return offers.filter((o) => o.claimed).sort((a, b) => b.percentOff - a.percentOff)[0] ?? null;
}
