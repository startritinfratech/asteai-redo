import {
  BadGatewayException, BadRequestException, Inject, Injectable, InternalServerErrorException, Logger, NotFoundException,
  Optional, ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { DB_POOL } from '../../database/database.module';
import { PaymentProviderError } from '../payments/payment-provider';
import { verifyCheckoutSignature, verifyWebhookSignature } from '../payments/signatures';
import {
  MAX_PACK_DISCOUNT, type CreditPack, type SubscriptionCheckout, type TopupCheckout, type TopupVerifyResult,
} from './credits.contracts';
import { MIN_CHARGE_MINOR } from '../promotions/pricing';
import { PromotionsService } from '../promotions/promotions.service';
import { CreditsService } from './credits.service';
import { BILLING_CONFIG, BILLING_PROVIDER, type BillingConfig, type BillingProvider } from './razorpay-billing';

export type WebhookOutcome = 'processed' | 'duplicate' | 'ignored' | 'refused';

/** Ten years of monthly charges; the user cancels whenever they like. */
const SUBSCRIPTION_TOTAL_COUNT = 120;

interface RazorpayEntity<T> { entity?: T }
const UUID_RE = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

interface PaymentEntity { id?: string; order_id?: string; amount?: number; status?: string; notes?: Record<string, unknown> | unknown[] }
interface SubscriptionEntity { id?: string; plan_id?: string; status?: string; current_end?: number | null; notes?: Record<string, unknown> | unknown[] }
interface WebhookBody {
  event?: string;
  payload?: {
    order?: RazorpayEntity<{ id?: string; amount_paid?: number; notes?: Record<string, unknown> | unknown[] }>;
    payment?: RazorpayEntity<PaymentEntity>;
    subscription?: RazorpayEntity<SubscriptionEntity>;
  };
}

const SUBSCRIPTION_STATUSES = new Set(['created', 'authenticated', 'active', 'pending', 'halted', 'cancelled', 'completed']);
const ENDED = new Set(['halted', 'cancelled', 'completed']);

/**
 * Money in: Razorpay top-up orders, the Pro subscription, and the webhook that credits
 * them. The webhook is the source of truth; the checkout callback is only a fast path.
 * Every credit is idempotent (pending → completed flip, or a unique payment reference),
 * so retries and the callback/webhook race are harmless.
 */
/**
 * Another module's one-off Razorpay order (e.g. a certificate), settled by this webhook.
 * Must be idempotent: the browser callback and the webhook both call it.
 */
export type PaidOrderHandler = (order: { orderId: string; paymentId: string; paidMinor: number }) =>
  Promise<'processed' | 'duplicate' | 'ignored' | 'refused'>;

export interface OneOffOrder { orderId: string; keyId: string; amountMinor: number; currency: 'INR' }

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);
  private readonly orderHandlers = new Map<string, PaidOrderHandler>();

  constructor(
    @Inject(DB_POOL) private readonly db: Pool,
    private readonly credits: CreditsService,
    @Inject(BILLING_CONFIG) private readonly config: BillingConfig,
    @Optional() @Inject(BILLING_PROVIDER) private readonly provider: BillingProvider | null,
    @Optional() private readonly promotions?: PromotionsService,
  ) {}

  private ready(): { provider: BillingProvider; keyId: string } {
    if (!this.provider || !this.config.keyId) throw new ServiceUnavailableException('Payments are not configured');
    return { provider: this.provider, keyId: this.config.keyId };
  }

  /**
   * Packs from platform_settings.credit_packs. A malformed pack, or one discounted by more
   * than MAX_PACK_DISCOUNT against its list price, is left off sale rather than sold.
   */
  async listPacks(): Promise<CreditPack[]> {
    const { rows } = await this.db.query<{ value: unknown }>(`SELECT value FROM platform_settings WHERE key = 'credit_packs'`);
    const list = Array.isArray(rows[0]?.value) ? (rows[0].value as unknown[]) : [];
    return list.flatMap((raw): CreditPack[] => {
      const x = raw as Partial<CreditPack> | null;
      if (!x || typeof x.id !== 'string' || !Number.isInteger(x.credits) || (x.credits ?? 0) <= 0) return [];
      if (!Number.isInteger(x.priceMinor) || (x.priceMinor ?? 0) < 100) return [];
      const price = x.priceMinor as number;
      const list = Number.isInteger(x.listPriceMinor) ? (x.listPriceMinor as number) : price;
      if (list < price || price < Math.ceil(list * (1 - MAX_PACK_DISCOUNT))) {
        this.logger.warn(`Credit pack ${x.id} is mispriced (price ${price}, list ${list}); not offered`);
        return [];
      }
      const discountPercent = Math.round((1 - price / list) * 100);
      return [{ id: x.id, credits: x.credits as number, priceMinor: price, listPriceMinor: list, discountPercent }];
    });
  }

  // ── One-off orders for other modules ────────────────────────────────────────

  /** Orders whose notes.purpose is `purpose` are settled by `handler` from the webhook. */
  registerOrderHandler(purpose: string, handler: PaidOrderHandler) {
    this.orderHandlers.set(purpose, handler);
  }

  get configured(): boolean {
    return Boolean(this.provider && this.config.keyId && this.config.keySecret);
  }

  /** A Razorpay order (INR) tagged with `purpose`; the caller records it before checkout. */
  async createOneOffOrder(purpose: string, amountMinor: number, notes: Record<string, string>): Promise<OneOffOrder> {
    const { provider, keyId } = this.ready();
    const order = await this.call(() => provider.createOrder({
      amountMinor,
      receipt: `${purpose.slice(0, 6)}_${randomUUID().replace(/-/g, '').slice(0, 30)}`,
      notes: { ...notes, purpose },
    }));
    return { orderId: order.id, keyId, amountMinor, currency: 'INR' };
  }

  /** Checks a Checkout callback's signature (the order then has to be settled by its owner). */
  assertCheckoutSignature(orderId: string, paymentId: string, signature: string): void {
    if (!this.config.keySecret) throw new ServiceUnavailableException('Payments are not configured');
    if (!verifyCheckoutSignature(orderId, paymentId, signature, this.config.keySecret)) {
      throw new BadRequestException('Invalid payment signature');
    }
  }

  // ── Top-ups ─────────────────────────────────────────────────────────────────

  async createTopup(userId: string, packId: string, couponCode?: string): Promise<TopupCheckout> {
    const { provider, keyId } = this.ready();
    const pack = (await this.listPacks()).find((p) => p.id === packId);
    if (!pack) throw new NotFoundException('Unknown credit pack');

    const { priceMinor, applied } = await this.packPrice(userId, pack.priceMinor, couponCode);
    const order = await this.call(() => provider.createOrder({
      amountMinor: priceMinor,
      receipt: `cr_${randomUUID().replace(/-/g, '').slice(0, 30)}`,
      notes: { purpose: 'credit_topup', user_id: userId, pack_id: pack.id, credits: String(pack.credits) },
    }));
    await this.credits.createPendingTopup(userId, order.id, pack.credits, {
      packId: pack.id, priceMinor, listPriceMinor: pack.priceMinor, ...applied,
    });
    return {
      orderId: order.id, keyId, amountMinor: priceMinor, currency: 'INR', credits: pack.credits,
      listAmountMinor: pack.priceMinor, ...applied,
    };
  }

  /** A pack's price after the better of the buyer's coupon and their best offer (never both). */
  async packPrice(userId: string, listMinor: number, couponCode?: string) {
    let priceMinor = listMinor;
    let applied: { couponCode: string | null; offerId: string | null; discountMinor: number } = {
      couponCode: null, offerId: null, discountMinor: 0,
    };
    if (!this.promotions) return { priceMinor, applied };
    const coupon = couponCode?.trim()
      ? await this.promotions.quoteCoupon(couponCode, 'credit_pack', userId, listMinor)
      : null;
    const offer = await this.promotions.bestPackOffer(userId, listMinor);
    if (coupon && coupon.discountMinor >= (offer?.discountMinor ?? 0)) {
      priceMinor = coupon.finalMinor;
      applied = { couponCode: coupon.code, offerId: null, discountMinor: coupon.discountMinor };
    } else if (offer && offer.discountMinor > 0) {
      priceMinor = offer.finalMinor;
      applied = { couponCode: null, offerId: offer.offer.id, discountMinor: offer.discountMinor };
    }
    // The provider refuses an order for nothing, so a 100% discount still costs its minimum.
    if (priceMinor < MIN_CHARGE_MINOR) {
      priceMinor = Math.min(listMinor, MIN_CHARGE_MINOR);
      applied.discountMinor = listMinor - priceMinor;
    }
    return { priceMinor, applied };
  }

  /** After a top-up is credited: the coupon or campaign offer it used is spent. */
  async recordPromotionUse(orderId: string) {
    if (!this.promotions) return;
    const { rows } = await this.db.query<{ user_id: string; metadata: Record<string, unknown> }>(
      `SELECT user_id, metadata FROM credit_transactions WHERE type = 'topup' AND reference = $1`, [orderId],
    );
    const row = rows[0];
    if (!row) return;
    const m = row.metadata ?? {};
    try {
      if (typeof m.couponCode === 'string' && m.couponCode) {
        await this.promotions.recordRedemption(this.db, m.couponCode, row.user_id, 'credit_pack', orderId, Number(m.discountMinor) || 0);
      }
      if (typeof m.offerId === 'string' && m.offerId) {
        await this.promotions.markOfferUsed(this.db, row.user_id, { id: m.offerId, kind: 'campaign' }, orderId);
      }
    } catch (err) {
      // The credits are in; a bookkeeping failure must not undo that.
      this.logger.error(`Could not record the promotion used by top-up ${orderId}: ${err instanceof Error ? err.message : err}`);
    }
  }

  /** Browser fast path after Checkout succeeds. */
  async verifyTopup(userId: string, orderId: string, paymentId: string, signature: string): Promise<TopupVerifyResult> {
    if (!this.config.keySecret) throw new ServiceUnavailableException('Payments are not configured');
    if (!verifyCheckoutSignature(orderId, paymentId, signature, this.config.keySecret)) {
      throw new BadRequestException('Invalid payment signature');
    }
    const outcome = await this.credits.completeTopup(orderId, paymentId, { userId });
    if (outcome === 'credited') await this.recordPromotionUse(orderId);
    if (outcome === 'unknown') throw new NotFoundException('Unknown order');
    // 'duplicate': the webhook got there first, so the credits are already in.
    const status = outcome === 'amount_mismatch' ? 'amount_mismatch' : 'credited';
    return { status, wallet: await this.credits.getWallet(userId) };
  }

  // ── Subscriptions ───────────────────────────────────────────────────────────

  async createProSubscription(userId: string): Promise<SubscriptionCheckout> {
    const { provider, keyId } = this.ready();
    const { rows } = await this.db.query<{ price_minor: number | null; razorpay_plan_id: string | null }>(
      `SELECT price_minor, razorpay_plan_id FROM plans WHERE id = 'pro' AND is_active`,
    );
    const planId = rows[0]?.razorpay_plan_id || this.config.proPlanId;
    if (!rows.length || !planId || !rows[0].price_minor) throw new ServiceUnavailableException('The Pro plan is not available');

    const wallet = await this.credits.getWallet(userId);
    if (wallet.subscriptionTier !== 'free' && wallet.subscriptionStatus === 'active') {
      throw new BadRequestException('You already have an active subscription');
    }

    const sub = await this.call(() => provider.createSubscription({
      planId, totalCount: SUBSCRIPTION_TOTAL_COUNT, notes: { purpose: 'subscription', user_id: userId, tier: 'pro' },
    }));
    await this.db.query(
      `UPDATE wallets SET razorpay_subscription_id = $2, subscription_status = 'created', updated_at = NOW()
        WHERE user_id = $1`,
      [userId, sub.id],
    );
    return { subscriptionId: sub.id, keyId, tier: 'pro', priceMinor: Number(rows[0].price_minor) };
  }

  // ── Webhook ─────────────────────────────────────────────────────────────────

  /**
   * POST /credits/razorpay/webhook. 400 for a missing or wrong signature (HMAC-SHA256 of
   * the raw body with the webhook secret); 200 for everything signed, including events
   * that are ignored or refused for a business reason; 500 on an unexpected failure, so
   * Razorpay retries.
   */
  async handleWebhook(rawBody: Buffer | undefined, signature: string | undefined): Promise<{ outcome: WebhookOutcome }> {
    if (!this.config.webhookSecret) throw new ServiceUnavailableException('Payments are not configured');
    if (!rawBody) throw new InternalServerErrorException('Webhook body unavailable');
    if (!verifyWebhookSignature(rawBody, signature, this.config.webhookSecret)) {
      this.logger.warn('Rejected a credits webhook with a missing or invalid signature');
      throw new BadRequestException('Invalid webhook signature');
    }
    let body: WebhookBody;
    try {
      body = JSON.parse(rawBody.toString('utf8')) as WebhookBody;
    } catch {
      throw new BadRequestException('Webhook body is not valid JSON');
    }
    const type = typeof body?.event === 'string' ? body.event : '';
    const outcome = await this.dispatch(type, body);
    this.logger.log(`Razorpay ${type || '(no event)'}: ${outcome}`);
    return { outcome };
  }

  private async dispatch(type: string, body: WebhookBody): Promise<WebhookOutcome> {
    const payment = body.payload?.payment?.entity;
    const sub = body.payload?.subscription?.entity;

    switch (type) {
      case 'order.paid':
      case 'payment.captured': {
        const orderId = body.payload?.order?.entity?.id ?? payment?.order_id;
        if (!orderId || !payment?.id) return 'ignored';
        const paid = Number(body.payload?.order?.entity?.amount_paid ?? payment.amount);
        const purpose = notePurpose(body.payload?.order?.entity?.notes) ?? notePurpose(payment.notes);
        const handler = purpose ? this.orderHandlers.get(purpose) : undefined;
        if (handler) return handler({ orderId, paymentId: payment.id, paidMinor: paid });
        const r = await this.credits.completeTopup(orderId, payment.id, { paidMinor: paid });
        if (r === 'credited') await this.recordPromotionUse(orderId);
        if (r === 'amount_mismatch') this.logger.error(`Top-up order ${orderId} paid ${paid}, which is not its price`);
        return r === 'credited' ? 'processed' : r === 'duplicate' ? 'duplicate' : r === 'unknown' ? 'ignored' : 'refused';
      }
      case 'subscription.charged':
        return sub?.id && payment?.id ? this.subscriptionCharged(sub, payment) : 'ignored';
      default:
        if (type.startsWith('subscription.') && sub?.id) return this.subscriptionStatus(sub);
        return 'ignored';
    }
  }

  /**
   * The account a subscription belongs to: the wallet that has it, else the user_id we put in
   * its notes. The second covers someone who opened checkout twice and paid the first one,
   * which the later checkout had replaced on the wallet.
   */
  private async adoptSubscription(sub: SubscriptionEntity): Promise<void> {
    const userId = (sub.notes as { user_id?: unknown } | null | undefined)?.user_id;
    if (typeof userId !== 'string' || !UUID_RE.test(userId)) return;
    await this.db.query(
      `UPDATE wallets SET razorpay_subscription_id = $2, updated_at = NOW()
        WHERE user_id = $1 AND razorpay_subscription_id IS DISTINCT FROM $2
          AND NOT (subscription_tier <> 'free' AND subscription_status = 'active')`,
      [userId, sub.id],
    );
  }

  /** A monthly Pro payment: tier pro, and that month's credits, expiring with the period. */
  private async subscriptionCharged(sub: SubscriptionEntity, payment: PaymentEntity): Promise<WebhookOutcome> {
    await this.adoptSubscription(sub);
    const { rows } = await this.db.query<{ user_id: string; price_minor: number | null; monthly_credits: number }>(
      `SELECT w.user_id, p.price_minor, p.monthly_credits
         FROM wallets w CROSS JOIN plans p
        WHERE w.razorpay_subscription_id = $1 AND p.id = 'pro'`,
      [sub.id],
    );
    if (!rows.length) {
      this.logger.error(`Subscription ${sub.id} was charged (payment ${payment.id}) but matches no wallet; refund or apply it by hand`);
      return 'ignored';
    }
    const { user_id: userId, price_minor: price, monthly_credits: credits } = rows[0];
    if (Number(payment.amount) !== Number(price)) {
      this.logger.error(`Subscription ${sub.id} charged ${payment.amount}, expected ${price}`);
      return 'refused';
    }
    const periodEnd = sub.current_end ? new Date(sub.current_end * 1000) : new Date(Date.now() + 31 * 86_400_000);
    await this.db.query(
      `UPDATE wallets SET subscription_tier = 'pro', subscription_status = 'active', current_period_end = $2, updated_at = NOW()
        WHERE user_id = $1`,
      [userId, periodEnd],
    );
    if (Number(credits) <= 0) return 'processed';
    const granted = await this.credits.grantCredits(userId, {
      type: 'grant', amount: Number(credits), expiresAt: periodEnd, reference: payment.id,
      metadata: { source: 'subscription', subscriptionId: sub.id, tier: 'pro' },
    });
    return granted ? 'processed' : 'duplicate';
  }

  private async subscriptionStatus(sub: SubscriptionEntity): Promise<WebhookOutcome> {
    const status = sub.status && SUBSCRIPTION_STATUSES.has(sub.status) ? sub.status : null;
    if (!status) return 'ignored';
    const { rowCount } = await this.db.query(
      `UPDATE wallets
          SET subscription_status = $2,
              subscription_tier = CASE WHEN $3 THEN 'free' ELSE subscription_tier END,
              updated_at = NOW()
        WHERE razorpay_subscription_id = $1`,
      [sub.id, status, ENDED.has(status)],
    );
    return rowCount ? 'processed' : 'ignored';
  }

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof PaymentProviderError) {
        this.logger.warn(`Razorpay call failed: ${err.message}`);
        throw new BadGatewayException('The payment provider is unavailable. Please try again.');
      }
      throw err;
    }
  }
}

/** Razorpay sends notes as an object, or as [] when there are none. */
function notePurpose(notes: Record<string, unknown> | unknown[] | undefined): string | undefined {
  if (!notes || Array.isArray(notes)) return undefined;
  return typeof notes.purpose === 'string' ? notes.purpose : undefined;
}
