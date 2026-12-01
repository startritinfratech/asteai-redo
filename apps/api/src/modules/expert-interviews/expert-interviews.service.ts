import {
  BadRequestException, ConflictException, ForbiddenException, HttpException, Inject, Injectable, Logger,
  NotFoundException, OnModuleInit, ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import type { User } from '@asteai/types';
import { DB_POOL, withTransaction } from '../../database/database.module';
import { isUniqueViolation } from '../../common/utils/pg-errors';
import { AiService } from '../ai/ai.service';
import { type CertificateContent, certificateContentFromAssessment } from '../certificates/certificate-content';
import { generateProfessionalCertificate, toRenderableText } from '../certificates/certificate-pdf';
import { CertificatesService } from '../certificates/certificates.service';
import { BillingService } from '../credits/billing.service';
import { CreditsService } from '../credits/credits.service';
import { InterviewsService, type AiResultPayload } from '../interviews/interviews.service';
import { PromotionsService } from '../promotions/promotions.service';

export const EVENT_EXPERT_INTERVIEW_COMPLETED = 'expert_interview.completed';
/** deeptech_ai's Part 1 interview_type for the expert interview (Agent_Pipeline.py). */
export const EXPERT_ASSESSMENT_TYPE = 'certification';
export const CERTIFICATE_ORDER_PURPOSE = 'certificate';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ABANDON_AFTER = '2 hours';
const MIN_SCOREABLE_TURNS = 3;
const LANGUAGES = ['en', 'hi', 'ta', 'te', 'kn', 'ml', 'mr', 'bn', 'gu', 'pa'];

type Actor = Pick<User, 'id' | 'email' | 'firstName' | 'lastName' | 'role'>;

const LIST_COLUMNS = `id, status, language, skills, domains, turn_count, ended_reason, started_at, completed_at,
  certificate_content IS NOT NULL AS has_certificate`;

interface InterviewRow {
  id: string;
  user_id: string;
  skills: string[];
  domains: string[];
  years_experience: number | null;
  experience_summary: string;
  language: string;
  status: string;
  turn_count: number;
  conversation: unknown[];
  ended_reason: string | null;
  face_verification: Record<string, unknown> | null;
  certificate_content: CertificateContent | null;
  started_at: string;
}

export interface CertificateStatus {
  interviewId: string;
  /** paid / waived / already generated: the certificate can be downloaded. */
  unlocked: boolean;
  reason: 'paid' | 'admin_free' | 'admin' | 'locked';
  priceMinor: number;
  creditsPrice: number;
  paymentsAvailable: boolean;
}

/**
 * Expert vetting interviews (deeptech's AIRecruitmentAgent voice interview) and the paid
 * certificate that comes out of one (₹99; FIRSTCERT90 takes 90% off the first).
 *
 * The browser talks to deeptech_ai's /api/voice/interview/ws with ?session_id=<our id>.
 * deeptech_ai reads the expert's profile from GET /internal/ai-context/expert/<id> and
 * posts expert_interview.completed back; both are wired through InterviewsService.
 */
@Injectable()
export class ExpertInterviewsService implements OnModuleInit {
  private readonly logger = new Logger(ExpertInterviewsService.name);

  constructor(
    @Inject(DB_POOL) private readonly db: Pool,
    private readonly ai: AiService,
    private readonly interviews: InterviewsService,
    private readonly credits: CreditsService,
    private readonly billing: BillingService,
    private readonly promotions: PromotionsService,
    private readonly certificates: CertificatesService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit() {
    this.certificates.registerVerifier((id) => this.verify(id));
    this.interviews.registerContextProvider('expert', (id) => this.aiContext(id));
    this.interviews.registerResultHandler(EVENT_EXPERT_INTERVIEW_COMPLETED, (d) => this.applyCompleted(d));
    this.interviews.registerAssessmentOwner(EXPERT_ASSESSMENT_TYPE, async (ref) => {
      if (!UUID.test(ref)) return null;
      const { rows } = await this.db.query(`SELECT user_id FROM expert_interviews WHERE id = $1`, [ref]);
      return rows[0]?.user_id ?? null;
    });
    this.billing.registerOrderHandler(CERTIFICATE_ORDER_PURPOSE, (o) => this.settleRazorpay(o.orderId, o.paymentId, o.paidMinor));
  }

  // ── Starting ──────────────────────────────────────────────────────────────

  /** Starts a vetting interview from the expert's profile. The first is free. */
  async start(user: Actor, language = 'en') {
    if (user.role !== 'Freelancer') throw new ForbiddenException('Vetting interviews are for experts');
    if (!LANGUAGES.includes(language)) throw new BadRequestException('Unsupported language');
    const { rows: profiles } = await this.db.query(
      `SELECT skills, domains, years_experience, summary, headline, status FROM expert_profiles WHERE user_id = $1`,
      [user.id],
    );
    const profile = profiles[0];
    if (!profile) throw new BadRequestException('Complete your expert profile before the interview');
    if (!profile.skills?.length) throw new BadRequestException('Add your skills to your profile before the interview');
    if (profile.status === 'rejected') throw new ForbiddenException('Your expert profile was not approved');

    await this.markAbandoned(user.id);
    const open = await this.db.query(
      `SELECT id FROM expert_interviews WHERE user_id = $1 AND status = 'in_progress' LIMIT 1`, [user.id],
    );
    if (open.rows.length) throw new ConflictException('You already have an interview in progress');

    const session = this.ai.session(user);
    const taken = await this.db.query(`SELECT 1 FROM expert_interviews WHERE user_id = $1 LIMIT 1`, [user.id]);
    const charge = taken.rows.length
      ? await this.credits.consumeCredits(user.id, await this.credits.costOf('expert_interview'), 'expert_interview')
      : null;
    try {
      const { rows } = await this.db.query(
        `INSERT INTO expert_interviews (user_id, skills, domains, years_experience, experience_summary, language)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${LIST_COLUMNS}`,
        [user.id, profile.skills, profile.domains ?? [], profile.years_experience,
          [profile.headline, profile.summary].filter(Boolean).join(' — ').slice(0, 4000), language],
      );
      return { interview: rows[0], connection: this.connection(rows[0].id, user.id, language, session), creditsCharged: charge?.cost ?? 0 };
    } catch (err) {
      if (charge) await this.credits.refundAfterFailure(charge, err);
      throw err;
    }
  }

  /** A fresh token to reconnect to an interview that has not finished. Owner only. */
  async session(user: Actor, id: string) {
    const row = await this.owned(user, id);
    if (row.user_id !== user.id) throw new ForbiddenException();
    if (row.status !== 'in_progress') throw new BadRequestException('This interview has finished');
    return this.connection(row.id, user.id, row.language, this.ai.session(user));
  }

  private connection(id: string, userId: string, language: string, session: ReturnType<AiService['session']>) {
    const ws = new URL(`${session.baseUrl}/api/voice/interview/ws`);
    ws.protocol = ws.protocol === 'https:' ? 'wss:' : 'ws:';
    ws.searchParams.set('session_id', id);
    ws.searchParams.set('expert_profile_id', userId);
    ws.searchParams.set('language', language);
    return {
      wsUrl: ws.toString(),
      faceCheckUrl: `${session.baseUrl}/api/voice/interview/face-check`,
      token: session.token,
      expiresInSeconds: session.expiresInSeconds,
    };
  }

  /** What deeptech_ai needs to run the interview (it checks user_id against the token). */
  private async aiContext(id: string): Promise<Record<string, unknown> | null> {
    if (!UUID.test(id)) return null;
    const { rows } = await this.db.query<InterviewRow>(`SELECT * FROM expert_interviews WHERE id = $1`, [id]);
    const r = rows[0];
    if (!r) return null;
    return {
      session_id: r.id,
      user_id: r.user_id,
      expert_profile_id: r.user_id,
      status: r.status,
      skills: r.skills,
      domains: r.domains,
      years_experience: r.years_experience ?? 0,
      experience_summary: r.experience_summary,
      language: r.language,
    };
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  private async markAbandoned(userId?: string) {
    await this.db.query(
      `UPDATE expert_interviews SET status = 'abandoned', updated_at = NOW()
        WHERE status = 'in_progress' AND started_at < NOW() - INTERVAL '${ABANDON_AFTER}'
          ${userId ? 'AND user_id = $1' : ''}`,
      userId ? [userId] : [],
    );
  }

  async listMine(userId: string) {
    await this.markAbandoned(userId);
    const { rows } = await this.db.query(
      `SELECT ${LIST_COLUMNS},
              EXISTS (SELECT 1 FROM certificate_purchases p WHERE p.interview_id = e.id
                         AND p.status IN ('paid', 'admin_free')) AS certificate_unlocked
         FROM expert_interviews e WHERE user_id = $1 ORDER BY started_at DESC LIMIT 100`,
      [userId],
    );
    return rows;
  }

  async owned(user: Pick<User, 'id' | 'role'>, id: string): Promise<InterviewRow> {
    if (!UUID.test(id)) throw new NotFoundException('Interview not found');
    const { rows } = await this.db.query<InterviewRow>(`SELECT * FROM expert_interviews WHERE id = $1`, [id]);
    const row = rows[0];
    if (!row) throw new NotFoundException('Interview not found');
    if (row.user_id !== user.id && user.role !== 'Admin') throw new ForbiddenException();
    return row;
  }

  async detail(user: Pick<User, 'id' | 'role'>, id: string) {
    const row = await this.owned(user, id);
    const { certificate_content, ...rest } = row;
    const assessment = await this.db.query(
      `SELECT status, eq_score, resilience_score, grit_score, scored_at FROM candidate_assessments
        WHERE interview_type = $1 AND interview_ref_id = $2`,
      [EXPERT_ASSESSMENT_TYPE, id],
    );
    return {
      ...rest,
      has_certificate: certificate_content !== null,
      part_one: assessment.rows[0] ?? { status: 'pending' },
      certificate: await this.certificateStatus(user, id),
    };
  }

  async adminList(opts: { status?: string; limit: number; offset: number }) {
    await this.markAbandoned();
    const params: unknown[] = [];
    let where = '';
    if (opts.status) {
      params.push(opts.status);
      where = `WHERE e.status = $${params.length}`;
    }
    params.push(opts.limit, opts.offset);
    const { rows } = await this.db.query(
      `SELECT e.id, e.user_id, u.email, CONCAT_WS(' ', u.first_name, u.last_name) AS expert_name,
              e.status, e.skills, e.turn_count, e.started_at, e.completed_at,
              e.certificate_content IS NOT NULL AS has_certificate,
              (SELECT p.status FROM certificate_purchases p WHERE p.interview_id = e.id
                  AND p.status IN ('paid', 'admin_free') LIMIT 1) AS certificate_purchase,
              a.eq_score, a.resilience_score, a.grit_score
         FROM expert_interviews e
         JOIN user_accounts u ON u.id = e.user_id
         LEFT JOIN candidate_assessments a ON a.interview_type = '${EXPERT_ASSESSMENT_TYPE}' AND a.interview_ref_id = e.id::text
         ${where}
        ORDER BY e.started_at DESC
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return rows;
  }

  // ── Results from deeptech_ai ──────────────────────────────────────────────

  private async applyCompleted(d: AiResultPayload): Promise<string | null> {
    const id = String(d.session_id ?? '');
    if (!UUID.test(id)) return 'session_id is not a uuid';
    const { rows } = await this.db.query(`SELECT user_id FROM expert_interviews WHERE id = $1`, [id]);
    if (!rows.length) return 'no expert interview with this id';
    if (String(d.expert_profile_id ?? '') !== rows[0].user_id) return 'expert_profile_id does not match the interview';
    const turns = Number.isFinite(Number(d.turn_count)) ? Math.max(0, Math.min(Number(d.turn_count), 1000)) : 0;
    await this.db.query(
      `UPDATE expert_interviews
          SET status = 'completed', ai_interview_id = $2, conversation = $3::jsonb, turn_count = $4,
              face_metrics = $5::jsonb, face_verification = $6::jsonb, ended_reason = $7,
              ai_audio_url = $8, user_audio_url = $9,
              completed_at = COALESCE(completed_at, NOW()), updated_at = NOW()
        WHERE id = $1`,
      [
        id,
        typeof d.interview_id === 'string' ? d.interview_id.slice(0, 64) : null,
        JSON.stringify(Array.isArray(d.conversation) ? d.conversation : []),
        turns,
        JSON.stringify(isObject(d.face_metrics) ? d.face_metrics : {}),
        isObject(d.face_verification) ? JSON.stringify(d.face_verification) : null,
        typeof d.ended_reason === 'string' ? d.ended_reason.slice(0, 40) : null,
        typeof d.ai_audio_url === 'string' ? d.ai_audio_url : null,
        typeof d.user_audio_url === 'string' ? d.user_audio_url : null,
      ],
    );
    return null;
  }

  // ── Certificate paywall ───────────────────────────────────────────────────

  private async priceMinor(): Promise<number> {
    const { rows } = await this.db.query(`SELECT value FROM platform_settings WHERE key = 'certificate_price_minor'`);
    const v = Number(rows[0]?.value);
    return Number.isInteger(v) && v >= 0 ? v : 9900;
  }

  async certificateStatus(user: Pick<User, 'id' | 'role'>, id: string): Promise<CertificateStatus> {
    const row = await this.owned(user, id);
    const { rows } = await this.db.query(
      `SELECT status FROM certificate_purchases WHERE interview_id = $1 AND status IN ('paid', 'admin_free') LIMIT 1`,
      [row.id],
    );
    const settled = rows[0]?.status as 'paid' | 'admin_free' | undefined;
    const reason = settled ?? (user.role === 'Admin' ? 'admin' : 'locked');
    return {
      interviewId: row.id,
      unlocked: reason !== 'locked',
      reason,
      priceMinor: await this.priceMinor(),
      creditsPrice: await this.credits.costOf('expert_certificate'),
      paymentsAvailable: this.billing.configured,
    };
  }

  private async purchasable(user: Actor, id: string) {
    const row = await this.owned(user, id);
    if (row.user_id !== user.id) throw new ForbiddenException();
    if (row.status !== 'completed') throw new BadRequestException('The certificate is available once the interview is complete');
    if (row.turn_count < MIN_SCOREABLE_TURNS) {
      throw new BadRequestException(`This interview has too few answers (${row.turn_count}) for a certificate`);
    }
    const status = await this.certificateStatus(user, id);
    if (status.unlocked) throw new ConflictException('This certificate is already unlocked');
    return { row, status };
  }

  /** The price with an optional coupon, without reserving anything. */
  async preview(user: Actor, id: string, couponCode?: string) {
    const { status } = await this.purchasable(user, id);
    if (!couponCode) return { baseMinor: status.priceMinor, discountMinor: 0, finalMinor: status.priceMinor, couponCode: null };
    const q = await this.promotions.quoteCoupon(couponCode, 'certificate', user.id, status.priceMinor);
    return { baseMinor: q.baseMinor, discountMinor: q.discountMinor, finalMinor: q.finalMinor, couponCode: q.code };
  }

  /**
   * A Razorpay order for the certificate. A coupon that makes it free settles at once.
   * The coupon is recorded only when the payment is settled.
   */
  async createOrder(user: Actor, id: string, couponCode?: string) {
    const price = await this.preview(user, id, couponCode);
    if (price.finalMinor === 0) {
      await this.settle(id, user.id, { method: 'coupon', status: 'paid', price, providerOrderId: null, providerPaymentId: null, creditsSpent: null });
      return { status: 'paid' as const };
    }
    if (!this.billing.configured) throw new ServiceUnavailableException('Payments are not configured');
    const order = await this.billing.createOneOffOrder(CERTIFICATE_ORDER_PURPOSE, price.finalMinor, {
      user_id: user.id, interview_id: id,
    });
    await this.db.query(
      `INSERT INTO certificate_purchases
         (interview_id, user_id, method, status, base_price_minor, discount_minor, final_price_minor, coupon_code, provider_order_id)
       VALUES ($1, $2, 'razorpay', 'pending', $3, $4, $5, $6, $7)`,
      [id, user.id, price.baseMinor, price.discountMinor, price.finalMinor, price.couponCode, order.orderId],
    );
    return { status: 'pending' as const, ...order, ...price };
  }

  /** The browser's Checkout callback (signature-checked); the webhook settles it too. */
  async verifyOrder(user: Actor, id: string, orderId: string, paymentId: string, signature: string) {
    this.billing.assertCheckoutSignature(orderId, paymentId, signature);
    const { rows } = await this.db.query(
      `SELECT interview_id, user_id FROM certificate_purchases WHERE provider_order_id = $1`, [orderId],
    );
    if (!rows[0] || rows[0].user_id !== user.id || rows[0].interview_id !== id) throw new NotFoundException('Unknown order');
    const outcome = await this.settleRazorpay(orderId, paymentId);
    if (outcome === 'refused') throw new BadRequestException('The payment does not match this order');
    return this.certificateStatus(user, id);
  }

  /** Idempotent: settles a pending Razorpay certificate order once. */
  private async settleRazorpay(orderId: string, paymentId: string, paidMinor?: number) {
    return withTransaction(this.db, async (c) => {
      const { rows } = await c.query(
        `SELECT * FROM certificate_purchases WHERE provider_order_id = $1 FOR UPDATE`, [orderId],
      );
      const p = rows[0];
      if (!p) return 'ignored' as const;
      if (p.status !== 'pending') return 'duplicate' as const;
      if (paidMinor !== undefined && paidMinor !== Number(p.final_price_minor)) {
        this.logger.error(`Certificate order ${orderId} paid ${paidMinor}, expected ${p.final_price_minor}`);
        return 'refused' as const;
      }
      try {
        await c.query(
          `UPDATE certificate_purchases SET status = 'paid', provider_payment_id = $2, paid_at = NOW(), updated_at = NOW()
            WHERE id = $1`,
          [p.id, paymentId],
        );
      } catch (err) {
        // Already unlocked another way (e.g. waived) while this payment was open.
        if (!isUniqueViolation(err)) throw err;
        this.logger.warn(`Certificate ${p.interview_id} was already unlocked; order ${orderId} paid twice and needs a refund`);
        return 'duplicate' as const;
      }
      if (p.coupon_code) {
        await this.promotions.recordRedemption(c, p.coupon_code, p.user_id, 'certificate', p.id, Number(p.discount_minor));
      }
      return 'processed' as const;
    });
  }

  /** Pays with AI credits (credit_costs 'expert_certificate'). */
  async payWithCredits(user: Actor, id: string) {
    await this.purchasable(user, id);
    const charge = await this.credits.consumeCredits(user.id, await this.credits.costOf('expert_certificate'), 'expert_certificate');
    try {
      const base = await this.priceMinor();
      await this.settle(id, user.id, {
        method: 'credits', status: 'paid', price: { baseMinor: base, discountMinor: base, finalMinor: 0, couponCode: null },
        providerOrderId: null, providerPaymentId: null, creditsSpent: charge.cost,
      });
    } catch (err) {
      await this.credits.refundAfterFailure(charge, err);
      throw err;
    }
    return this.certificateStatus(user, id);
  }

  /** Admin: unlock without payment (deeptech "admin waive"). */
  async waive(admin: Actor, id: string) {
    const row = await this.owned(admin, id);
    const base = await this.priceMinor();
    await this.settle(row.id, row.user_id, {
      method: 'admin', status: 'admin_free', price: { baseMinor: base, discountMinor: base, finalMinor: 0, couponCode: null },
      providerOrderId: null, providerPaymentId: null, creditsSpent: null, waivedBy: admin.id,
    });
    return { interviewId: row.id, unlocked: true };
  }

  private async settle(
    interviewId: string, userId: string,
    s: {
      method: 'credits' | 'coupon' | 'admin'; status: 'paid' | 'admin_free';
      price: { baseMinor: number; discountMinor: number; finalMinor: number; couponCode: string | null };
      providerOrderId: string | null; providerPaymentId: string | null; creditsSpent: number | null; waivedBy?: string;
    },
  ) {
    try {
      await withTransaction(this.db, async (c) => {
        const { rows } = await c.query(
          `INSERT INTO certificate_purchases
             (interview_id, user_id, method, status, base_price_minor, discount_minor, final_price_minor,
              coupon_code, credits_spent, waived_by, paid_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW()) RETURNING id`,
          [interviewId, userId, s.method, s.status, s.price.baseMinor, s.price.discountMinor, s.price.finalMinor,
            s.price.couponCode, s.creditsSpent, s.waivedBy ?? null],
        );
        if (s.price.couponCode) {
          await this.promotions.redeem(c, s.price.couponCode, userId, 'certificate', rows[0].id, s.price.baseMinor);
        }
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('This certificate is already unlocked');
      throw err;
    }
  }

  // ── Certificate content and PDF ───────────────────────────────────────────

  private async content(row: InterviewRow, regenerate = false): Promise<CertificateContent> {
    if (row.certificate_content && !regenerate) return row.certificate_content;
    const name = await this.expertName(row.user_id);
    let content: CertificateContent | null = null;
    if (row.turn_count >= MIN_SCOREABLE_TURNS) {
      try {
        const res = await this.ai.post<{ success: boolean; certificate_content?: CertificateContent }>(
          '/api/voice/certificate/generate-content-inline',
          {
            record_id: row.id, conversation: row.conversation ?? [], turn_count: row.turn_count,
            ended_reason: row.ended_reason, language: row.language, candidate_name: name,
            skills: row.skills, domains: row.domains, years_experience: row.years_experience ?? 0,
            experience_summary: row.experience_summary,
          },
          undefined, 60_000,
        );
        if (res?.success && res.certificate_content) content = res.certificate_content;
      } catch (err) {
        if (err instanceof HttpException && err.getStatus() < 500) throw err;
        this.logger.warn(`Certificate content service unavailable for expert interview ${row.id}`);
      }
    }
    content ??= certificateContentFromAssessment({ id: row.id, skill: row.skills[0], domain: row.domains[0], candidate_name: name });
    await this.db.query(
      `UPDATE expert_interviews SET certificate_content = $2::jsonb, certificate_generated_at = NOW(), updated_at = NOW()
        WHERE id = $1`,
      [row.id, JSON.stringify(content)],
    );
    return content;
  }

  private async expertName(userId: string): Promise<string | null> {
    const { rows } = await this.db.query(
      `SELECT NULLIF(TRIM(CONCAT_WS(' ', first_name, last_name)), '') AS name FROM user_accounts WHERE id = $1`, [userId],
    );
    return rows[0]?.name ?? null;
  }

  /** The PDF, only once the certificate is paid, waived, or for an admin. */
  async certificatePdf(user: Actor, id: string): Promise<Buffer> {
    const row = await this.owned(user, id);
    if (row.status !== 'completed') throw new BadRequestException('The certificate is available once the interview is complete');
    const status = await this.certificateStatus(user, id);
    if (!status.unlocked) {
      throw new HttpException({ message: 'Certificate purchase required', errors: { code: 'CERTIFICATE_PAYMENT_REQUIRED' } }, 402);
    }
    const content = await this.content(row);
    const name = [await this.expertName(row.user_id), content.candidate_name]
      .find((n): n is string => typeof n === 'string' && Boolean(toRenderableText(n.trim())));
    return generateProfessionalCertificate({
      ...content,
      candidate_name: name || 'Expert',
      record_id: row.id,
      interview_date: new Date(row.started_at).toLocaleDateString('en-US', { day: 'numeric', month: 'long', year: 'numeric' }),
    });
  }

  async regenerate(admin: Actor, id: string) {
    const row = await this.owned(admin, id);
    return { certificateContent: await this.content(row, true) };
  }

  /** Public verification of an expert certificate: only issued (paid or waived) ones. */
  async verify(id: string) {
    if (!UUID.test(id)) return null;
    const { rows } = await this.db.query(
      `SELECT e.id, e.started_at, e.certificate_content,
              NULLIF(TRIM(CONCAT_WS(' ', u.first_name, u.last_name)), '') AS name
         FROM expert_interviews e JOIN user_accounts u ON u.id = e.user_id
        WHERE e.id = $1 AND e.status = 'completed' AND e.certificate_content IS NOT NULL
          AND EXISTS (SELECT 1 FROM certificate_purchases p WHERE p.interview_id = e.id AND p.status IN ('paid', 'admin_free'))`,
      [id],
    );
    const r = rows[0];
    if (!r) return null;
    const cc = r.certificate_content as CertificateContent;
    return {
      valid: true,
      certificateId: r.id,
      candidateName: r.name || cc.candidate_name || 'Expert',
      certificateTitle: cc.certificate_title || 'Expert Interview Certification',
      recommendation: cc.recommendation || null,
      domainsDemonstrated: Array.isArray(cc.domains_demonstrated) ? cc.domains_demonstrated : [],
      interviewDate: r.started_at,
      verifiedAt: new Date().toISOString(),
    };
  }

  /** deeptech "/certificates": the expert's unlocked certificates. */
  async myCertificates(userId: string) {
    const { rows } = await this.db.query(
      `SELECT e.id, e.started_at, e.completed_at, e.skills, p.status AS purchase_status, p.paid_at,
              e.certificate_content->>'certificate_title' AS title
         FROM expert_interviews e
         JOIN certificate_purchases p ON p.interview_id = e.id AND p.status IN ('paid', 'admin_free')
        WHERE e.user_id = $1 ORDER BY e.started_at DESC`,
      [userId],
    );
    return rows.map((r) => ({ ...r, verifyUrl: `${this.webUrl()}/verify/certificate/${r.id}` }));
  }

  private webUrl() {
    return (this.config.get<string>('PUBLIC_WEB_URL') ?? 'http://localhost:3000').replace(/\/$/, '');
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
