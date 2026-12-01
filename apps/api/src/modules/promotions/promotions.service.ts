import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { DB_POOL } from '../../database/database.module';
import { isUniqueViolation } from '../../common/utils/pg-errors';
import {
  availableOffers, bestOffer, couponProblem, discountFor, finalPrice,
  type CouponPurpose, type CouponRow, type Offer, type OfferSettings,
} from './pricing';

type Db = Pick<PoolClient, 'query'>;

export interface CouponQuote {
  code: string;
  description: string;
  baseMinor: number;
  discountMinor: number;
  finalMinor: number;
}

export interface CreateCouponInput {
  code: string;
  description?: string;
  percentOff?: number;
  amountOffMinor?: number;
  appliesTo: CouponPurpose[];
  firstPurchaseOnly?: boolean;
  maxRedemptions?: number;
  perUserLimit?: number;
  validFrom?: string;
  validUntil?: string;
}

/**
 * Coupons (FIRSTCERT90 on certificates, codes on credit packs) and the credit-pack offers
 * deeptech ran: first purchase, win-back after a quiet spell, and claimable campaigns.
 * Redeeming happens inside the caller's transaction so a refused payment never uses one.
 */
@Injectable()
export class PromotionsService {
  constructor(@Inject(DB_POOL) private readonly db: Pool) {}

  // ── Coupons ─────────────────────────────────────────────────────────────────

  private async hasPurchased(db: Db, userId: string, purpose: CouponPurpose): Promise<boolean> {
    const sql = purpose === 'certificate'
      ? `SELECT 1 FROM certificate_purchases WHERE user_id = $1 AND status = 'paid' LIMIT 1`
      : `SELECT 1 FROM credit_transactions WHERE user_id = $1 AND type = 'topup' AND status = 'completed' LIMIT 1`;
    return (await db.query(sql, [userId])).rows.length > 0;
  }

  /** The price after `code`, or 400 saying why the code cannot be used. */
  async quoteCoupon(code: string, purpose: CouponPurpose, userId: string, baseMinor: number, db: Db = this.db): Promise<CouponQuote> {
    const normalized = code.trim().toUpperCase();
    const { rows } = await db.query<CouponRow>(`SELECT * FROM coupons WHERE code = $1`, [normalized]);
    const coupon = rows[0];
    const usage = await db.query<{ total: string; by_user: string }>(
      `SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE user_id = $2) AS by_user
         FROM coupon_redemptions WHERE coupon_code = $1`,
      [normalized, userId],
    );
    const problem = couponProblem(coupon, purpose, {
      total: Number(usage.rows[0]?.total ?? 0),
      byUser: Number(usage.rows[0]?.by_user ?? 0),
      hasPurchased: coupon?.first_purchase_only ? await this.hasPurchased(db, userId, purpose) : false,
    });
    if (problem) throw new BadRequestException(problem);
    const { discountMinor, finalMinor } = finalPrice(baseMinor, discountFor(coupon, baseMinor));
    return { code: coupon.code, description: coupon.description, baseMinor, discountMinor, finalMinor };
  }

  /**
   * Records the use of a coupon for one purchase (inside the purchase's transaction).
   * Checks the coupon again, so two purchases racing for a single-use code cannot both win.
   */
  async redeem(db: Db, code: string, userId: string, purpose: CouponPurpose, refId: string, baseMinor: number): Promise<CouponQuote> {
    await db.query(`SELECT 1 FROM coupons WHERE code = $1 FOR UPDATE`, [code.trim().toUpperCase()]);
    const quote = await this.quoteCoupon(code, purpose, userId, baseMinor, db);
    await db.query(
      `INSERT INTO coupon_redemptions (coupon_code, user_id, purpose, ref_id, discount_minor)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (purpose, ref_id) DO NOTHING`,
      [quote.code, userId, purpose, refId, quote.discountMinor],
    );
    return quote;
  }

  /** Records a coupon already paid for (no re-check: the money has been taken). */
  async recordRedemption(db: Db, code: string, userId: string, purpose: CouponPurpose, refId: string, discountMinor: number) {
    await db.query(
      `INSERT INTO coupon_redemptions (coupon_code, user_id, purpose, ref_id, discount_minor)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (purpose, ref_id) DO NOTHING`,
      [code.trim().toUpperCase(), userId, purpose, refId, discountMinor],
    );
  }

  async listCoupons() {
    const { rows } = await this.db.query(
      `SELECT c.*, (SELECT COUNT(*) FROM coupon_redemptions r WHERE r.coupon_code = c.code)::int AS redemptions
         FROM coupons c ORDER BY c.created_at DESC`,
    );
    return rows;
  }

  async createCoupon(input: CreateCouponInput) {
    const code = input.code.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{3,40}$/.test(code)) throw new BadRequestException('Codes are 3–40 letters, digits, _ or -');
    if ((input.percentOff === undefined) === (input.amountOffMinor === undefined)) {
      throw new BadRequestException('Give either percentOff or amountOffMinor');
    }
    try {
      const { rows } = await this.db.query(
        `INSERT INTO coupons (code, description, percent_off, amount_off_minor, applies_to, first_purchase_only,
                              max_redemptions, per_user_limit, valid_from, valid_until)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [code, input.description ?? '', input.percentOff ?? null, input.amountOffMinor ?? null, input.appliesTo,
          input.firstPurchaseOnly ?? false, input.maxRedemptions ?? null, input.perUserLimit ?? 1,
          input.validFrom ?? null, input.validUntil ?? null],
      );
      return rows[0];
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('A coupon with this code exists');
      throw err;
    }
  }

  async setCouponActive(code: string, active: boolean) {
    const { rows } = await this.db.query(
      `UPDATE coupons SET active = $2 WHERE code = $1 RETURNING *`, [code.trim().toUpperCase(), active],
    );
    if (!rows.length) throw new NotFoundException('Coupon not found');
    return rows[0];
  }

  // ── Credit-pack offers ──────────────────────────────────────────────────────

  private async offerSettings(): Promise<OfferSettings> {
    const { rows } = await this.db.query<{ value: OfferSettings }>(
      `SELECT value FROM platform_settings WHERE key = 'credit_offers'`,
    );
    return rows[0]?.value ?? {};
  }

  async offersFor(userId: string, db: Db = this.db): Promise<Offer[]> {
    const [settings, last, claims] = await Promise.all([
      this.offerSettings(),
      db.query<{ at: Date | null }>(
        `SELECT MAX(created_at) AS at FROM credit_transactions
          WHERE user_id = $1 AND type = 'topup' AND status = 'completed'`,
        [userId],
      ),
      db.query<{ offer_id: string; used_at: Date | null }>(
        `SELECT offer_id, used_at FROM offer_claims WHERE user_id = $1`, [userId],
      ),
    ]);
    return availableOffers(settings, {
      lastPurchaseAt: last.rows[0]?.at ?? null,
      claims: claims.rows.filter((c) => !c.used_at).map((c) => c.offer_id),
      usedClaims: claims.rows.filter((c) => c.used_at).map((c) => c.offer_id),
    });
  }

  async claimOffer(userId: string, offerId: string) {
    const offer = (await this.offersFor(userId)).find((o) => o.id === offerId && o.kind === 'campaign');
    if (!offer) throw new NotFoundException('This offer is not available');
    await this.db.query(
      `INSERT INTO offer_claims (user_id, offer_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [userId, offerId],
    );
    return { ...offer, claimed: true };
  }

  /** The best offer applying to a credit-pack purchase now, priced. */
  async bestPackOffer(userId: string, baseMinor: number): Promise<{ offer: Offer; discountMinor: number; finalMinor: number } | null> {
    const offer = bestOffer(await this.offersFor(userId));
    if (!offer) return null;
    const { discountMinor, finalMinor } = finalPrice(baseMinor, discountFor({ percent_off: offer.percentOff, amount_off_minor: null }, baseMinor));
    return { offer, discountMinor, finalMinor };
  }

  /** A campaign claim is spent by the purchase that used it. */
  async markOfferUsed(db: Db, userId: string, offer: Pick<Offer, 'id' | 'kind'>, ref: string) {
    if (offer.kind !== 'campaign') return;
    await db.query(
      `UPDATE offer_claims SET used_at = NOW(), used_ref = $3 WHERE user_id = $1 AND offer_id = $2 AND used_at IS NULL`,
      [userId, offer.id, ref],
    );
  }
}
