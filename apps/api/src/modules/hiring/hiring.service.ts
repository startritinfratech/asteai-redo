import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException,
  Optional, ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'crypto';
import { Pool } from 'pg';
import type { User } from '@asteai/types';
import { DB_POOL, withTransaction } from '../../database/database.module';
import { assertTenantAccess } from '../../common/utils/access';
import { deriveKey, seal, unseal } from '../auth/totp';
import { CreditsService } from '../credits/credits.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ResumesService } from '../resumes/resumes.service';
import {
  cleanAnswers, csvCell, evaluateKnockouts, type KnockoutRule, type ScreeningAnswer, type ScreeningQuestion,
} from './knockout';
import { SCREENING_MODEL, type ScreeningModel } from './screening-model';
import * as social from './social-providers';

type Actor = Pick<User, 'id' | 'email' | 'firstName' | 'lastName' | 'role' | 'tenantId'>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BATCH = 50;

const fullName = (u: Pick<Actor, 'firstName' | 'lastName' | 'email'>) => [u.firstName, u.lastName].filter(Boolean).join(' ') || u.email;

/**
 * The deeptech hiring features the rewrite lacked: job reviewers and their reviews of
 * applicants, the candidate's answer to an offer, candidate export, AI résumé screening
 * with knockout rules and a suggested decision, and posting jobs to social accounts.
 */
@Injectable()
export class HiringService {
  private readonly logger = new Logger(HiringService.name);
  private readonly tokenKey: Buffer;

  constructor(
    @Inject(DB_POOL) private readonly db: Pool,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly credits: CreditsService,
    private readonly notifications: NotificationsService,
    private readonly resumes: ResumesService,
    @Optional() @Inject(SCREENING_MODEL) private readonly screener: ScreeningModel | null,
  ) {
    const secret = config.get<string>('SOCIAL_TOKEN_ENCRYPTION_KEY') || config.getOrThrow<string>('JWT_SECRET');
    this.tokenKey = deriveKey(secret, 'social-tokens');
  }

  // ── Access helpers ────────────────────────────────────────────────────────

  private async requisition(user: Actor, reqId: string) {
    const { rows } = await this.db.query(`SELECT * FROM requisitions WHERE id = $1`, [reqId]);
    if (!rows[0]) throw new NotFoundException('Requisition not found');
    assertTenantAccess(user, rows[0].tenant_id);
    return rows[0];
  }

  private async application(user: Actor, appId: string) {
    const { rows } = await this.db.query(
      `SELECT a.*, r.title, r.brief, r.requirements, r.stack, r.screening_questions, r.evaluation_rubric, r.knockout_rules,
              r.owner_id
         FROM applications a JOIN requisitions r ON r.id = a.requisition_id WHERE a.id = $1`,
      [appId],
    );
    if (!rows[0]) throw new NotFoundException('Application not found');
    assertTenantAccess(user, rows[0].tenant_id);
    return rows[0];
  }

  // ── Reviewers ─────────────────────────────────────────────────────────────

  async reviewers(user: Actor, reqId: string) {
    await this.requisition(user, reqId);
    const { rows } = await this.db.query(
      `SELECT u.id, u.email, CONCAT_WS(' ', u.first_name, u.last_name) AS name, rr.created_at
         FROM requisition_reviewers rr JOIN user_accounts u ON u.id = rr.user_id
        WHERE rr.requisition_id = $1 ORDER BY rr.created_at`,
      [reqId],
    );
    return rows;
  }

  async addReviewer(user: Actor, reqId: string, userId: string) {
    const req = await this.requisition(user, reqId);
    if (!UUID.test(userId)) throw new BadRequestException('Unknown team member');
    const { rows } = await this.db.query(`SELECT tenant_id FROM user_accounts WHERE id = $1`, [userId]);
    if (!rows[0] || rows[0].tenant_id !== req.tenant_id) throw new BadRequestException('Reviewers must be on your team');
    await this.db.query(
      `INSERT INTO requisition_reviewers (requisition_id, user_id, added_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [reqId, userId, user.id],
    );
    await this.notifications.send(userId, `You were added as a reviewer for ${req.title}`, `/platform/pipeline?req=${reqId}`);
    return this.reviewers(user, reqId);
  }

  async removeReviewer(user: Actor, reqId: string, userId: string) {
    await this.requisition(user, reqId);
    await this.db.query(`DELETE FROM requisition_reviewers WHERE requisition_id = $1 AND user_id = $2`, [reqId, userId]);
    return this.reviewers(user, reqId);
  }

  // ── Reviews of applicants ─────────────────────────────────────────────────

  async reviews(user: Actor, appId: string) {
    await this.application(user, appId);
    const { rows } = await this.db.query(
      `SELECT ar.id, ar.rating, ar.recommendation, ar.comment, ar.created_at, ar.updated_at,
              ar.reviewer_id, CONCAT_WS(' ', u.first_name, u.last_name) AS reviewer_name
         FROM application_reviews ar JOIN user_accounts u ON u.id = ar.reviewer_id
        WHERE ar.application_id = $1 ORDER BY ar.created_at`,
      [appId],
    );
    const avg = rows.length ? rows.reduce((s, r) => s + Number(r.rating), 0) / rows.length : null;
    return { averageRating: avg === null ? null : Math.round(avg * 10) / 10, reviews: rows };
  }

  /** A reviewer's rating; a job with named reviewers takes reviews from them (and its owner) only. */
  async review(user: Actor, appId: string, input: { rating: number; recommendation: string; comment?: string }) {
    const app = await this.application(user, appId);
    if (user.role !== 'Admin' && app.owner_id !== user.id) {
      const { rows } = await this.db.query(`SELECT user_id FROM requisition_reviewers WHERE requisition_id = $1`, [app.requisition_id]);
      if (rows.length && !rows.some((r) => r.user_id === user.id)) throw new ForbiddenException('You are not a reviewer for this job');
    }
    await this.db.query(
      `INSERT INTO application_reviews (application_id, reviewer_id, rating, recommendation, comment)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (application_id, reviewer_id) DO UPDATE
         SET rating = EXCLUDED.rating, recommendation = EXCLUDED.recommendation, comment = EXCLUDED.comment, updated_at = NOW()`,
      [appId, user.id, input.rating, input.recommendation, (input.comment ?? '').slice(0, 4000)],
    );
    return this.reviews(user, appId);
  }

  // ── Candidate: screening answers and the answer to an offer ───────────────

  async screeningQuestions(user: Actor, appId: string) {
    const { rows } = await this.db.query(
      `SELECT a.candidate_id, a.screening_answers, a.screening_answered_at, r.screening_questions
         FROM applications a JOIN requisitions r ON r.id = a.requisition_id WHERE a.id = $1`,
      [appId],
    );
    if (!rows[0] || rows[0].candidate_id !== user.id) throw new NotFoundException('Application not found');
    const questions = (rows[0].screening_questions ?? []) as ScreeningQuestion[];
    // The ideal answers are the employer's, not the candidate's to see.
    return {
      questions: questions.map((q, i) => ({ index: i, question: q.question, type: q.type, options: q.options })),
      answers: rows[0].screening_answers ?? [],
      answeredAt: rows[0].screening_answered_at,
    };
  }

  async answerScreening(user: Actor, appId: string, answers: ScreeningAnswer[]) {
    const { rows } = await this.db.query(
      `SELECT a.candidate_id, a.stage, a.screening_answered_at, r.screening_questions
         FROM applications a JOIN requisitions r ON r.id = a.requisition_id WHERE a.id = $1`,
      [appId],
    );
    const app = rows[0];
    if (!app || app.candidate_id !== user.id) throw new NotFoundException('Application not found');
    if (app.screening_answered_at) throw new ConflictException('You have already answered the screening questions');
    if (app.stage !== 'Applied') throw new ConflictException('Screening questions can only be answered while the application is new');
    const questions = (app.screening_questions ?? []) as ScreeningQuestion[];
    if (!questions.length) throw new BadRequestException('This job has no screening questions');
    const clean = cleanAnswers(questions, answers);
    await this.db.query(
      `UPDATE applications SET screening_answers = $2::jsonb, screening_answered_at = NOW(), updated_at = NOW() WHERE id = $1`,
      [appId, JSON.stringify(clean)],
    );
    return { answered: clean.length, of: questions.length };
  }

  /** deeptech PATCH /applications/:id/offer-response. Accept → Joined; decline → Rejected. */
  async respondToOffer(user: Actor, appId: string, response: 'accept' | 'decline', note?: string) {
    return withTransaction(this.db, async (c) => {
      const { rows } = await c.query(
        `SELECT a.*, r.title, r.owner_id FROM applications a JOIN requisitions r ON r.id = a.requisition_id
          WHERE a.id = $1 FOR UPDATE OF a`,
        [appId],
      );
      const app = rows[0];
      if (!app || app.candidate_id !== user.id) throw new NotFoundException('Application not found');
      if (app.stage !== 'Offer') throw new ConflictException('There is no open offer on this application');
      const stage = response === 'accept' ? 'Joined' : 'Rejected';
      const reason = response === 'accept' ? 'Candidate accepted the offer' : `Candidate declined the offer${note ? `: ${note.slice(0, 300)}` : ''}`;
      const history = [...(app.history ?? []), { t: Date.now(), stage, by: fullName(user), reason }];
      const offer = { ...(app.offer ?? {}), response, respondedAt: new Date().toISOString(), responseNote: note?.slice(0, 500) ?? null };
      const { rows: updated } = await c.query(
        `UPDATE applications SET stage = $2, history = $3::jsonb, offer = $4::jsonb, updated_at = NOW() WHERE id = $1
         RETURNING id, stage, offer`,
        [appId, stage, JSON.stringify(history), JSON.stringify(offer)],
      );
      await this.notifications.send(app.owner_id,
        `${fullName(user)} ${response === 'accept' ? 'accepted' : 'declined'} the offer for ${app.title}`,
        `/platform/pipeline?req=${app.requisition_id}`, c);
      return updated[0];
    });
  }

  // ── Export ────────────────────────────────────────────────────────────────

  /** deeptech GET /jobs/:jobId/candidates/export: one row per applicant, CSV. */
  async exportCandidates(user: Actor, reqId: string): Promise<string> {
    await this.requisition(user, reqId);
    const { rows } = await this.db.query(
      `SELECT a.id, CONCAT_WS(' ', u.first_name, u.last_name) AS name, u.email, u.phone, a.stage, a.created_at,
              s.score AS screening_score, s.fit, s.decision,
              i.technical_score, i.communication_score, i.status AS interview_status,
              (SELECT ROUND(AVG(rating), 1) FROM application_reviews ar WHERE ar.application_id = a.id) AS review_avg
         FROM applications a JOIN user_accounts u ON u.id = a.candidate_id
         LEFT JOIN LATERAL (SELECT * FROM hr_screenings hs WHERE hs.application_id = a.id ORDER BY created_at DESC LIMIT 1) s ON TRUE
         LEFT JOIN LATERAL (SELECT * FROM application_interviews ai WHERE ai.application_id = a.id ORDER BY created_at DESC LIMIT 1) i ON TRUE
        WHERE a.requisition_id = $1 ORDER BY a.created_at`,
      [reqId],
    );
    const header = ['Application', 'Name', 'Email', 'Phone', 'Stage', 'Applied', 'Screening score', 'Fit', 'AI decision',
      'Interview', 'Technical', 'Communication', 'Review average'];
    const lines = rows.map((r) => [
      r.id, r.name, r.email, r.phone, r.stage, new Date(r.created_at).toISOString().slice(0, 10), r.screening_score, r.fit,
      r.decision, r.interview_status, r.technical_score, r.communication_score, r.review_avg,
    ].map(csvCell).join(','));
    return [header.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n';
  }

  // ── Knockout rules and AI screening ───────────────────────────────────────

  async knockoutRules(user: Actor, reqId: string) {
    const req = await this.requisition(user, reqId);
    return { questions: req.screening_questions ?? [], rules: req.knockout_rules ?? [] };
  }

  async setKnockoutRules(user: Actor, reqId: string, rules: KnockoutRule[]) {
    const req = await this.requisition(user, reqId);
    const questions = (req.screening_questions ?? []) as ScreeningQuestion[];
    const bad = rules.find((r) => !questions[r.question]);
    if (bad) throw new BadRequestException(`Question ${bad.question} does not exist on this job`);
    await this.db.query(`UPDATE requisitions SET knockout_rules = $2::jsonb, updated_at = NOW() WHERE id = $1`, [reqId, JSON.stringify(rules)]);
    return this.knockoutRules(user, reqId);
  }

  /**
   * Screens one application: knockout rules first (no AI cost when they fail), then the
   * model's score, fit, strengths, gaps and suggested decision. Metered as hr_screening.
   */
  async screen(user: Actor, appId: string) {
    const app = await this.application(user, appId);
    const questions = (app.screening_questions ?? []) as ScreeningQuestion[];
    const answers = (app.screening_answers ?? []) as ScreeningAnswer[];
    const failures = evaluateKnockouts(questions, (app.knockout_rules ?? []) as KnockoutRule[], answers);

    if (failures.length) {
      return this.saveScreening(user, app, {
        score: 0, fit: 'weak', summary: 'Failed a knockout requirement.', strengths: [], gaps: failures.map((f) => f.questionText),
        decision: 'reject', reasoning: failures.map((f) => `"${f.questionText}": answered ${f.answer ?? '(no answer)'}; required ${f.rule}`).join('\n'),
      }, failures, null);
    }

    if (!this.screener) throw new ServiceUnavailableException('AI screening is not configured (ANTHROPIC_API_KEY)');
    const screener = this.screener;
    const charge = await this.credits.consumeCredits(user.id, await this.credits.costOf('hr_screening'), 'hr_screening');
    try {
      const [profile, resume, signals] = await Promise.all([
        this.db.query(
          `SELECT ep.headline, ep.summary, ep.skills, ep.domains, ep.years_experience, u.title, u.city, u.country
             FROM user_accounts u LEFT JOIN expert_profiles ep ON ep.user_id = u.id WHERE u.id = $1`,
          [app.candidate_id],
        ),
        this.resumes.latestDraft(app.candidate_id).catch(() => null),
        this.db.query(
          `SELECT i.technical_score, i.communication_score, ca.eq_score, ca.resilience_score, ca.grit_score
             FROM application_interviews i
             LEFT JOIN candidate_assessments ca ON ca.interview_type = 'enterprise' AND ca.interview_ref_id = i.id::text
            WHERE i.application_id = $1 AND i.status = 'completed' ORDER BY i.completed_at DESC LIMIT 1`,
          [appId],
        ),
      ]);
      const result = await screener.screen({
        job: { title: app.title, description: app.brief ?? '', requirements: app.requirements ?? [], stack: app.stack ?? [], rubric: app.evaluation_rubric ?? [] },
        candidate: { profile: stripEmpty(profile.rows[0] ?? {}), resume },
        answers: answers.map((a) => ({ question: questions[a.question]?.question ?? '', answer: a.answer })),
        signals: stripEmpty(signals.rows[0] ?? {}),
      }, user.id);
      return await this.saveScreening(user, app, result, [], screener.model);
    } catch (err) {
      await this.credits.refundAfterFailure(charge, err);
      throw err;
    }
  }

  async screenBatch(user: Actor, reqId: string, applicationIds?: string[]) {
    await this.requisition(user, reqId);
    const { rows } = applicationIds?.length
      ? await this.db.query(`SELECT id FROM applications WHERE requisition_id = $1 AND id = ANY($2)`, [reqId, applicationIds])
      : await this.db.query(
        `SELECT a.id FROM applications a WHERE a.requisition_id = $1 AND a.stage IN ('Applied', 'Screened')
            AND NOT EXISTS (SELECT 1 FROM hr_screenings s WHERE s.application_id = a.id)
          ORDER BY a.created_at LIMIT ${MAX_BATCH}`,
        [reqId],
      );
    const results: { applicationId: string; ok: boolean; screening?: unknown; error?: string }[] = [];
    for (const r of rows.slice(0, MAX_BATCH)) {
      try {
        results.push({ applicationId: r.id, ok: true, screening: await this.screen(user, r.id) });
      } catch (err) {
        results.push({ applicationId: r.id, ok: false, error: err instanceof Error ? err.message : String(err) });
        // Out of credits: the rest would fail the same way.
        if ((err as { status?: number })?.status === 402) break;
      }
    }
    return { screened: results.filter((r) => r.ok).length, results };
  }

  private async saveScreening(
    user: Actor, app: { id: string; requisition_id: string; tenant_id: string },
    r: { score: number; fit: string; summary: string; strengths: string[]; gaps: string[]; decision: string; reasoning: string },
    knockouts: unknown[], model: string | null,
  ) {
    const { rows } = await this.db.query(
      `INSERT INTO hr_screenings (application_id, requisition_id, tenant_id, score, fit, summary, strengths, gaps,
                                  knockouts_failed, decision, decision_reasoning, model, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10,$11,$12,$13) RETURNING *`,
      [app.id, app.requisition_id, app.tenant_id, r.score, r.fit, r.summary, JSON.stringify(r.strengths),
        JSON.stringify(r.gaps), JSON.stringify(knockouts), r.decision, r.reasoning, model, user.id],
    );
    return rows[0];
  }

  async screenings(user: Actor, opts: { appId?: string; reqId?: string }) {
    if (opts.appId) {
      await this.application(user, opts.appId);
      return (await this.db.query(`SELECT * FROM hr_screenings WHERE application_id = $1 ORDER BY created_at DESC`, [opts.appId])).rows;
    }
    await this.requisition(user, opts.reqId!);
    const { rows } = await this.db.query(
      `SELECT DISTINCT ON (s.application_id) s.*, CONCAT_WS(' ', u.first_name, u.last_name) AS candidate_name, a.stage
         FROM hr_screenings s JOIN applications a ON a.id = s.application_id JOIN user_accounts u ON u.id = a.candidate_id
        WHERE s.requisition_id = $1 ORDER BY s.application_id, s.created_at DESC`,
      [opts.reqId],
    );
    return rows.sort((a, b) => Number(b.score ?? 0) - Number(a.score ?? 0));
  }

  /** The recruiter's own decision on a screening (deeptech POST /hr/decision). */
  async decide(user: Actor, screeningId: string, decision: 'advance' | 'hold' | 'reject', reasoning?: string) {
    if (!UUID.test(screeningId)) throw new NotFoundException('Screening not found');
    const { rows } = await this.db.query(`SELECT tenant_id FROM hr_screenings WHERE id = $1`, [screeningId]);
    if (!rows[0]) throw new NotFoundException('Screening not found');
    assertTenantAccess(user, rows[0].tenant_id);
    const { rows: updated } = await this.db.query(
      `UPDATE hr_screenings SET decision = $2, decision_reasoning = COALESCE($3, decision_reasoning), decided_by = $4, updated_at = NOW()
        WHERE id = $1 RETURNING *`,
      [screeningId, decision, reasoning?.slice(0, 2000) ?? null, user.id],
    );
    return updated[0];
  }

  // ── Social accounts and job posts ─────────────────────────────────────────

  private creds(platform: social.SocialPlatform): social.SocialCredentials | null {
    const prefix = platform.toUpperCase();
    const clientId = this.config.get<string>(`${prefix}_CLIENT_ID`);
    const clientSecret = this.config.get<string>(`${prefix}_CLIENT_SECRET`);
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  }

  private redirectUri(platform: social.SocialPlatform) {
    const base = (this.config.get<string>('SOCIAL_MEDIA_CALLBACK_BASE_URL') || this.config.get<string>('OAUTH_CALLBACK_BASE_URL') || 'http://localhost:3001')
      .replace(/\/$/, '');
    return `${base}/api/v1/hire/social/callback/${platform}`;
  }

  private webUrl(path: string) {
    return `${(this.config.get<string>('PUBLIC_WEB_URL') ?? 'http://localhost:3000').replace(/\/$/, '')}${path}`;
  }

  availablePlatforms() {
    return social.SOCIAL_PLATFORMS.map((p) => ({ platform: p, available: Boolean(this.creds(p)) }));
  }

  /** The provider's consent URL. The state is signed and carries the (sealed) PKCE verifier. */
  connectUrl(user: Actor, platform: social.SocialPlatform) {
    if (!user.tenantId) throw new ForbiddenException('Join a company workspace first');
    const creds = this.creds(platform);
    if (!creds) throw new ServiceUnavailableException(`${platform} is not configured`);
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const state = this.jwt.sign(
      { purpose: 'social-connect', tenantId: user.tenantId, userId: user.id, platform, v: seal(Buffer.from(verifier), this.tokenKey) },
      { secret: this.config.getOrThrow<string>('JWT_SECRET'), expiresIn: 600 },
    );
    return { url: social.authorizeUrl(platform, creds, this.redirectUri(platform), state, challenge) };
  }

  /** The provider redirects here; returns where to send the browser next. */
  async connectCallback(platform: social.SocialPlatform, code: string | undefined, state: string | undefined): Promise<string> {
    const fail = (why: string) => this.webUrl(`/platform/hire/social?error=${encodeURIComponent(why)}`);
    let claims: { purpose: string; tenantId: string; userId: string; platform: string; v: string };
    try {
      claims = this.jwt.verify(state ?? '', { secret: this.config.getOrThrow<string>('JWT_SECRET') });
    } catch {
      return fail('The connection request expired. Please try again.');
    }
    if (claims.purpose !== 'social-connect' || claims.platform !== platform || !code) return fail('The connection was not completed.');
    const creds = this.creds(platform);
    if (!creds) return fail(`${platform} is not configured`);
    try {
      const verifier = unseal(claims.v, this.tokenKey).toString();
      const accounts = await social.connect(platform, creds, this.redirectUri(platform), code, verifier);
      for (const a of accounts) {
        await this.db.query(
          `INSERT INTO social_accounts (tenant_id, connected_by, platform, external_id, display_name, access_token_enc, refresh_token_enc, expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (tenant_id, platform, external_id) DO UPDATE SET
             display_name = EXCLUDED.display_name, access_token_enc = EXCLUDED.access_token_enc,
             refresh_token_enc = EXCLUDED.refresh_token_enc, expires_at = EXCLUDED.expires_at,
             connected_by = EXCLUDED.connected_by, updated_at = NOW()`,
          [claims.tenantId, claims.userId, platform, a.externalId, a.displayName.slice(0, 200),
            seal(Buffer.from(a.accessToken), this.tokenKey), a.refreshToken ? seal(Buffer.from(a.refreshToken), this.tokenKey) : null,
            a.expiresAt],
        );
      }
      return this.webUrl(`/platform/hire/social?connected=${platform}`);
    } catch (err) {
      this.logger.warn(`Connecting ${platform} failed: ${err instanceof Error ? err.message : err}`);
      return fail(err instanceof social.SocialProviderError ? err.message : 'The connection failed.');
    }
  }

  async accounts(user: Actor) {
    if (!user.tenantId) return [];
    const { rows } = await this.db.query(
      `SELECT id, platform, display_name, expires_at, created_at FROM social_accounts WHERE tenant_id = $1 ORDER BY created_at`,
      [user.tenantId],
    );
    return rows;
  }

  async disconnect(user: Actor, id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Account not found');
    const { rowCount } = await this.db.query(`DELETE FROM social_accounts WHERE id = $1 AND tenant_id = $2`, [id, user.tenantId]);
    if (!rowCount) throw new NotFoundException('Account not found');
    return { removed: true };
  }

  /** Posts an approved public job to the chosen accounts; one result per account. */
  async shareJob(user: Actor, reqId: string, accountIds: string[], message?: string) {
    const req = await this.requisition(user, reqId);
    if (!req.is_public || req.approval_status !== 'approved' || req.status !== 'Open') {
      throw new ConflictException('Only open, approved public jobs can be shared');
    }
    const { rows: accounts } = await this.db.query(
      `SELECT * FROM social_accounts WHERE tenant_id = $1 AND id = ANY($2)`, [req.tenant_id, accountIds],
    );
    if (!accounts.length) throw new BadRequestException('Choose at least one connected account');
    const link = this.webUrl(`/jobs/${req.id}`);
    const text = (message?.trim() || `We're hiring: ${req.title}${req.location ? ` (${req.location})` : ''}. Apply on AsteAI.`).slice(0, 1200);

    const results = [];
    for (const a of accounts) {
      let status: 'posted' | 'failed' = 'posted';
      let result: social.PostResult = { externalPostId: null, url: null };
      let error: string | null = null;
      try {
        const token = await this.freshToken(a);
        result = await social.post(a.platform, { externalId: a.external_id, accessToken: token }, text, link);
      } catch (err) {
        status = 'failed';
        error = err instanceof Error ? err.message.slice(0, 500) : 'Posting failed';
      }
      const { rows } = await this.db.query(
        `INSERT INTO job_shares (requisition_id, social_account_id, platform, status, external_post_id, post_url, error, shared_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, platform, status, post_url, error, created_at`,
        [reqId, a.id, a.platform, status, result.externalPostId, result.url, error, user.id],
      );
      results.push({ ...rows[0], account: a.display_name });
    }
    return results;
  }

  private async freshToken(a: { id: string; platform: social.SocialPlatform; access_token_enc: string; refresh_token_enc: string | null; expires_at: Date | null }) {
    const token = unseal(a.access_token_enc, this.tokenKey).toString();
    if (!a.expires_at || new Date(a.expires_at).getTime() > Date.now() + 60_000 || !a.refresh_token_enc) return token;
    const creds = this.creds(a.platform);
    if (!creds) return token;
    const next = await social.refresh(a.platform, creds, unseal(a.refresh_token_enc, this.tokenKey).toString());
    if (!next) return token;
    await this.db.query(
      `UPDATE social_accounts SET access_token_enc = $2, refresh_token_enc = $3, expires_at = $4, updated_at = NOW() WHERE id = $1`,
      [a.id, seal(Buffer.from(next.accessToken), this.tokenKey), next.refreshToken ? seal(Buffer.from(next.refreshToken), this.tokenKey) : null, next.expiresAt],
    );
    return next.accessToken;
  }

  async shares(user: Actor, reqId: string) {
    await this.requisition(user, reqId);
    const { rows } = await this.db.query(
      `SELECT s.id, s.platform, s.status, s.post_url, s.error, s.created_at, sa.display_name AS account
         FROM job_shares s LEFT JOIN social_accounts sa ON sa.id = s.social_account_id
        WHERE s.requisition_id = $1 ORDER BY s.created_at DESC`,
      [reqId],
    );
    return rows;
  }

  /** deeptech GET /social/stats: posts per platform for the company. */
  async socialStats(user: Actor) {
    if (!user.tenantId) return [];
    const { rows } = await this.db.query(
      `SELECT s.platform, COUNT(*) FILTER (WHERE s.status = 'posted')::int AS posted,
              COUNT(*) FILTER (WHERE s.status = 'failed')::int AS failed, MAX(s.created_at) AS last_posted_at
         FROM job_shares s JOIN requisitions r ON r.id = s.requisition_id
        WHERE r.tenant_id = $1 GROUP BY s.platform`,
      [user.tenantId],
    );
    return rows;
  }
}

function stripEmpty(o: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)));
}
