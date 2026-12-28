import {
  BadGatewayException, BadRequestException, ForbiddenException, Inject, Injectable, Logger, NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { User } from '@asteai/types';
import { Pool } from 'pg';
import { DB_POOL } from '../../database/database.module';
import { BillingService } from '../credits/billing.service';
import { CreditsService } from '../credits/credits.service';
import { ExpertInterviewsService } from '../expert-interviews/expert-interviews.service';

type Actor = Pick<User, 'id' | 'email' | 'firstName' | 'lastName' | 'role'>;

/** INR paise → US cents at `inrPerUsd`, rounded up to the cent. Pure. */
export function toUsdCents(amountMinorInr: number, inrPerUsd: number): number {
  if (!(inrPerUsd > 0)) throw new RangeError('inrPerUsd must be positive');
  return Math.max(1, Math.ceil(amountMinorInr / inrPerUsd));
}

/**
 * PayPal checkout for buyers outside India (deeptech /subscription/paypal/order and
 * /capture). Prices stay in INR on the platform and are converted to USD for PayPal at
 * PAYPAL_INR_TO_USD_RATE (or the paypal_inr_per_usd setting). The browser approves the
 * order with PayPal's JS SDK; capture happens here, server to server, so the amount is
 * checked before anything is credited.
 */
@Injectable()
export class PaypalService {
  private readonly logger = new Logger(PaypalService.name);
  private token: { value: string; until: number } | null = null;

  constructor(
    @Inject(DB_POOL) private readonly db: Pool,
    private readonly config: ConfigService,
    private readonly billing: BillingService,
    private readonly credits: CreditsService,
    private readonly experts: ExpertInterviewsService,
  ) {}

  private creds() {
    const id = this.config.get<string>('PAYPAL_CLIENT_ID');
    const secret = this.config.get<string>('PAYPAL_CLIENT_SECRET');
    if (!id || !secret) throw new ServiceUnavailableException('PayPal is not configured');
    const live = (this.config.get<string>('PAYPAL_MODE') ?? 'sandbox') === 'live';
    return { id, secret, base: live ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com' };
  }

  get clientConfig() {
    const id = this.config.get<string>('PAYPAL_CLIENT_ID');
    return { available: Boolean(id && this.config.get<string>('PAYPAL_CLIENT_SECRET')), clientId: id ?? null, currency: 'USD' };
  }

  private async rate(): Promise<number> {
    const env = Number(this.config.get<string>('PAYPAL_INR_TO_USD_RATE'));
    if (env > 0) return env;
    const { rows } = await this.db.query(`SELECT value FROM platform_settings WHERE key = 'paypal_inr_per_usd'`);
    const v = Number(rows[0]?.value);
    return v > 0 ? v : 84;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.until > Date.now() + 60_000) return this.token.value;
    const { id, secret, base } = this.creds();
    const res = await this.call(`${base}/v1/oauth2/token`, {
      method: 'POST',
      headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    });
    this.token = { value: res.access_token, until: Date.now() + Number(res.expires_in ?? 300) * 1000 };
    return this.token.value;
  }

  // PayPal JSON, read field by field below.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async call(url: string, init: RequestInit): Promise<any> {
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new BadGatewayException('PayPal could not be reached. Please try again.');
    }
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      this.logger.warn(`PayPal ${new URL(url).pathname} answered ${res.status}: ${String(body?.message ?? body?.error_description ?? '').slice(0, 200)}`);
      throw new BadGatewayException('PayPal refused the request. Please try again.');
    }
    return body;
  }

  private async createPaypalOrder(usdCents: number, description: string, customId: string) {
    const { base } = this.creds();
    return this.call(`${base}/v2/checkout/orders`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await this.accessToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: 'CAPTURE',
        purchase_units: [{
          amount: { currency_code: 'USD', value: (usdCents / 100).toFixed(2) },
          description: description.slice(0, 127), custom_id: customId.slice(0, 127),
        }],
      }),
    });
  }

  async createOrder(user: Actor, input: { purpose: 'credit_topup' | 'certificate'; packId?: string; interviewId?: string; couponCode?: string }) {
    const rate = await this.rate();
    if (input.purpose === 'credit_topup') {
      const pack = (await this.billing.listPacks()).find((p) => p.id === input.packId);
      if (!pack) throw new NotFoundException('Unknown credit pack');
      const { priceMinor, applied } = await this.billing.packPrice(user.id, pack.priceMinor, input.couponCode);
      const usd = toUsdCents(priceMinor, rate);
      const order = await this.createPaypalOrder(usd, `AsteAI credits: ${pack.credits}`, `topup:${user.id}`);
      await this.db.query(
        `INSERT INTO paypal_orders (user_id, purpose, ref_id, amount_minor_inr, amount_usd_cents, paypal_order_id)
         VALUES ($1, 'credit_topup', $2, $3, $4, $5)`,
        [user.id, pack.id, priceMinor, usd, order.id],
      );
      await this.credits.createPendingTopup(user.id, order.id, pack.credits, {
        packId: pack.id, priceMinor, listPriceMinor: pack.priceMinor, provider: 'paypal', ...applied,
      });
      return { orderId: order.id, amountUsdCents: usd, amountMinorInr: priceMinor };
    }

    if (!input.interviewId) throw new BadRequestException('interviewId is required');
    const price = await this.experts.preview(user, input.interviewId, input.couponCode);
    if (price.finalMinor === 0) return { orderId: null, ...(await this.experts.createOrder(user, input.interviewId, input.couponCode)) };
    const usd = toUsdCents(price.finalMinor, rate);
    const order = await this.createPaypalOrder(usd, 'AsteAI expert certificate', `cert:${input.interviewId}`);
    await this.db.query(
      `INSERT INTO paypal_orders (user_id, purpose, ref_id, amount_minor_inr, amount_usd_cents, paypal_order_id)
       VALUES ($1, 'certificate', $2, $3, $4, $5)`,
      [user.id, input.interviewId, price.finalMinor, usd, order.id],
    );
    await this.db.query(
      `INSERT INTO certificate_purchases
         (interview_id, user_id, method, status, base_price_minor, discount_minor, final_price_minor, coupon_code, provider_order_id)
       VALUES ($1, $2, 'paypal', 'pending', $3, $4, $5, $6, $7)`,
      [input.interviewId, user.id, price.baseMinor, price.discountMinor, price.finalMinor, price.couponCode, order.id],
    );
    return { orderId: order.id, amountUsdCents: usd, amountMinorInr: price.finalMinor };
  }

  /** Captures an approved order and settles what it paid for. Idempotent. */
  async capture(user: Actor, paypalOrderId: string) {
    const { rows } = await this.db.query(`SELECT * FROM paypal_orders WHERE paypal_order_id = $1`, [paypalOrderId]);
    const order = rows[0];
    if (!order) throw new NotFoundException('Unknown order');
    if (order.user_id !== user.id) throw new ForbiddenException();
    if (order.status === 'captured') {
      // Settling is idempotent. Doing it again finishes a payment whose first request stopped
      // between taking the money and adding the credits or certificate.
      return { ...(await this.settle(user, order, paypalOrderId, order.capture_id)), alreadyCaptured: true };
    }

    const { base } = this.creds();
    const res = await this.call(`${base}/v2/checkout/orders/${encodeURIComponent(paypalOrderId)}/capture`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await this.accessToken()}`, 'Content-Type': 'application/json', 'PayPal-Request-Id': `cap-${order.id}` },
    });
    const capture = res?.purchase_units?.[0]?.payments?.captures?.[0];
    const paidCents = Math.round(Number(capture?.amount?.value) * 100);
    if (res?.status !== 'COMPLETED' || capture?.status !== 'COMPLETED' || capture?.amount?.currency_code !== 'USD'
        || paidCents !== Number(order.amount_usd_cents)) {
      await this.db.query(`UPDATE paypal_orders SET status = 'failed' WHERE id = $1 AND status = 'created'`, [order.id]);
      this.logger.error(`PayPal order ${paypalOrderId} did not complete as expected (status ${res?.status}, ${paidCents} cents)`);
      throw new BadRequestException('The PayPal payment did not complete');
    }
    await this.db.query(
      `UPDATE paypal_orders SET status = 'captured', capture_id = $2, captured_at = NOW() WHERE id = $1`, [order.id, capture.id],
    );
    return this.settle(user, order, paypalOrderId, capture.id);
  }

  /** Delivers what a captured order paid for. Safe to repeat. */
  private async settle(user: Actor, order: { purpose: string; ref_id: string }, paypalOrderId: string, captureId: string) {
    if (order.purpose === 'credit_topup') {
      const outcome = await this.credits.completeTopup(paypalOrderId, captureId, { userId: user.id });
      if (outcome === 'credited') await this.billing.recordPromotionUse(paypalOrderId);
      return { status: 'captured', purpose: order.purpose, wallet: await this.credits.getWallet(user.id) };
    }
    await this.experts.settleOrder(paypalOrderId, captureId);
    return { status: 'captured', purpose: order.purpose, certificate: await this.experts.certificateStatus(user, order.ref_id) };
  }
}
