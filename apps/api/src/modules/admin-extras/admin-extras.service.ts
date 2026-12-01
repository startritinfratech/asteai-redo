import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import type { User } from '@asteai/types';
import { DB_POOL } from '../../database/database.module';
import { AwsCredentialProvider, presignS3Url } from '../resumes/s3-presign';

type Actor = Pick<User, 'id' | 'role' | 'firstName' | 'lastName' | 'email'>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EDU_TYPES: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };
const EDU_MAX_BYTES = 5 * 1024 * 1024;

export interface EducationInput {
  institution: string;
  degree: string;
  fieldOfStudy?: string;
  startYear?: number;
  endYear?: number;
  certificateUploadId?: string;
}

/**
 * The admin tools deeptech had that the rewrite lacked: user search and moderation,
 * expert rating recalculation, leaderboards, the welcome-poster expert list, LLM token
 * usage, the enterprise overview, and education certificate verification.
 */
@Injectable()
export class AdminExtrasService {
  private readonly aws: AwsCredentialProvider;

  constructor(@Inject(DB_POOL) private readonly db: Pool, private readonly config: ConfigService) {
    this.aws = new AwsCredentialProvider((k) => config.get<string>(k) ?? process.env[k]);
  }

  private audit(actor: Actor, action: string, entity: string, meta?: string) {
    return this.db.query(
      `INSERT INTO audit_log (actor_id, actor_name, role, action, entity, meta) VALUES ($1, $2, $3, $4, $5, $6)`,
      [actor.id, [actor.firstName, actor.lastName].filter(Boolean).join(' ') || actor.email, actor.role, action, entity, meta ?? null],
    );
  }

  // ── Users ─────────────────────────────────────────────────────────────────

  async users(q: { search?: string; role?: string; status?: string; limit: number; offset: number }) {
    const params: unknown[] = [];
    const where: string[] = ['deleted_at IS NULL'];
    if (q.search?.trim()) {
      params.push(`%${q.search.trim().toLowerCase()}%`);
      where.push(`(LOWER(email) LIKE $${params.length} OR LOWER(CONCAT_WS(' ', first_name, last_name)) LIKE $${params.length})`);
    }
    if (q.role) { params.push(q.role); where.push(`role = $${params.length}`); }
    if (q.status === 'banned') where.push('is_banned');
    if (q.status === 'unverified') where.push('NOT email_verified');
    params.push(q.limit, q.offset);
    const { rows } = await this.db.query(
      `SELECT id, email, first_name, last_name, role, tenant_id, email_verified, is_banned, ban_reason, account_status,
              created_at, last_login, COUNT(*) OVER () AS total
         FROM user_accounts WHERE ${where.join(' AND ')}
        ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return { total: Number(rows[0]?.total ?? 0), users: rows.map(({ total: _t, ...r }) => r) };
  }

  async user(id: string) {
    if (!UUID.test(id)) throw new NotFoundException('User not found');
    const { rows } = await this.db.query(
      `SELECT u.id, u.email, u.first_name, u.last_name, u.role, u.tenant_id, u.email_verified, u.is_banned, u.ban_reason,
              u.account_status, u.country, u.city, u.created_at, u.last_login, u.referral_code,
              ep.status AS expert_status, ep.rating, ep.review_count,
              (SELECT COUNT(*) FROM applications a WHERE a.candidate_id = u.id)::int AS applications,
              (SELECT COUNT(*) FROM contracts c WHERE c.buyer_id = u.id OR c.expert_id = u.id)::int AS contracts,
              (SELECT COUNT(*) FROM mock_interviews m WHERE m.user_id = u.id)::int AS mock_interviews,
              (SELECT COUNT(*) FROM expert_interviews e WHERE e.user_id = u.id)::int AS expert_interviews,
              (SELECT balance FROM wallets w WHERE w.user_id = u.id) AS credit_balance
         FROM user_accounts u LEFT JOIN expert_profiles ep ON ep.user_id = u.id WHERE u.id = $1`,
      [id],
    );
    if (!rows[0]) throw new NotFoundException('User not found');
    return rows[0];
  }

  async ban(actor: Actor, id: string, reason: string) {
    if (id === actor.id) throw new ForbiddenException('You cannot ban yourself');
    const { rows } = await this.db.query(
      `UPDATE user_accounts SET is_banned = TRUE, ban_reason = $2, updated_at = NOW() WHERE id = $1 AND role <> 'Admin' RETURNING id`,
      [id, reason.slice(0, 500)],
    );
    if (!rows[0]) throw new NotFoundException('User not found (admins cannot be banned here)');
    // Ends every session at once: no refresh, and the access token's user is rejected as banned.
    await this.db.query(`DELETE FROM refresh_tokens WHERE user_id = $1`, [id]);
    await this.audit(actor, 'ban_user', id, reason.slice(0, 500));
    return this.user(id);
  }

  async unban(actor: Actor, id: string) {
    const { rowCount } = await this.db.query(
      `UPDATE user_accounts SET is_banned = FALSE, ban_reason = NULL, updated_at = NOW() WHERE id = $1`, [id],
    );
    if (!rowCount) throw new NotFoundException('User not found');
    await this.audit(actor, 'unban_user', id);
    return this.user(id);
  }

  async verifyEmail(actor: Actor, id: string) {
    const { rowCount } = await this.db.query(
      `UPDATE user_accounts SET email_verified = TRUE, updated_at = NOW() WHERE id = $1`, [id],
    );
    if (!rowCount) throw new NotFoundException('User not found');
    await this.audit(actor, 'verify_user_email', id);
    return this.user(id);
  }

  /** deeptech POST /admin/users/:id/recalc-score: rating and review count from the reviews. */
  async recalcExpert(actor: Actor, id: string) {
    const { rows } = await this.db.query(
      `UPDATE expert_profiles ep
          SET rating = COALESCE(s.avg, 0), review_count = COALESCE(s.n, 0), updated_at = NOW()
         FROM (SELECT ROUND(AVG(rating)::numeric, 2) AS avg, COUNT(*)::int AS n FROM reviews WHERE reviewee_id = $1) s
        WHERE ep.user_id = $1
        RETURNING ep.user_id, ep.rating, ep.review_count`,
      [id],
    );
    if (!rows[0]) throw new NotFoundException('No expert profile for this user');
    await this.audit(actor, 'recalc_expert_score', id);
    return rows[0];
  }

  // ── Leaderboards, posters, LLM usage, enterprise ──────────────────────────

  async leaderboards() {
    const [rated, earners, certified, buyers] = await Promise.all([
      this.db.query(
        `SELECT u.id, CONCAT_WS(' ', u.first_name, u.last_name) AS name, ep.headline, ep.rating, ep.review_count
           FROM expert_profiles ep JOIN user_accounts u ON u.id = ep.user_id
          WHERE ep.status = 'approved' AND ep.review_count > 0 ORDER BY ep.rating DESC, ep.review_count DESC LIMIT 20`,
      ),
      this.db.query(
        `SELECT u.id, CONCAT_WS(' ', u.first_name, u.last_name) AS name, SUM(c.total_amount)::numeric AS earned, COUNT(*)::int AS contracts
           FROM contracts c JOIN user_accounts u ON u.id = c.expert_id
          WHERE c.status = 'completed' GROUP BY u.id ORDER BY earned DESC LIMIT 20`,
      ),
      this.db.query(
        `SELECT u.id, CONCAT_WS(' ', u.first_name, u.last_name) AS name,
                (e.certificate_content->>'overall_score')::numeric AS score, e.completed_at
           FROM expert_interviews e JOIN user_accounts u ON u.id = e.user_id
          WHERE e.certificate_content ? 'overall_score'
          ORDER BY score DESC NULLS LAST LIMIT 20`,
      ),
      this.db.query(
        `SELECT u.id, CONCAT_WS(' ', u.first_name, u.last_name) AS name, SUM(c.total_amount)::numeric AS spent
           FROM contracts c JOIN user_accounts u ON u.id = c.buyer_id
          WHERE c.status IN ('active', 'completed') GROUP BY u.id ORDER BY spent DESC LIMIT 20`,
      ),
    ]);
    return { topRated: rated.rows, topEarners: earners.rows, topInterviewScores: certified.rows, topBuyers: buyers.rows };
  }

  /** deeptech /admin/image-generation/experts: approved experts for welcome posters. */
  async posterExperts() {
    const { rows } = await this.db.query(
      `SELECT u.id, u.first_name, u.last_name, u.avatar_url, ep.headline, ep.skills, ep.domains, ep.reviewed_at
         FROM expert_profiles ep JOIN user_accounts u ON u.id = ep.user_id
        WHERE ep.status = 'approved' AND u.deleted_at IS NULL ORDER BY ep.reviewed_at DESC NULLS LAST LIMIT 200`,
    );
    return rows;
  }

  async llmUsage(q: { feature?: string; model?: string; days: number; limit: number; offset: number }) {
    const params: unknown[] = [q.days];
    let where = `created_at > NOW() - make_interval(days => $1)`;
    if (q.feature) { params.push(q.feature); where += ` AND feature = $${params.length}`; }
    if (q.model) { params.push(q.model); where += ` AND model = $${params.length}`; }
    const totals = await this.db.query(
      `SELECT feature, model, COUNT(*)::int AS calls, SUM(input_tokens)::bigint AS input_tokens,
              SUM(output_tokens)::bigint AS output_tokens
         FROM llm_usage WHERE ${where} GROUP BY feature, model ORDER BY SUM(input_tokens + output_tokens) DESC`,
      params,
    );
    const recent = await this.db.query(
      `SELECT l.id, l.feature, l.model, l.input_tokens, l.output_tokens, l.created_at, u.email
         FROM llm_usage l LEFT JOIN user_accounts u ON u.id = l.user_id
        WHERE ${where.replace(/created_at|feature|model/g, (m) => `l.${m}`)}
        ORDER BY l.created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, q.limit, q.offset],
    );
    return { days: q.days, totals: totals.rows, recent: recent.rows };
  }

  async enterpriseCompanies() {
    const { rows } = await this.db.query(
      `SELECT t.id, t.name, t.industry, t.plan, t.credits, t.seats, t.created_at,
              (SELECT COUNT(*) FROM user_accounts u WHERE u.tenant_id = t.id)::int AS members,
              (SELECT COUNT(*) FROM requisitions r WHERE r.tenant_id = t.id)::int AS jobs,
              (SELECT COUNT(*) FROM requisitions r WHERE r.tenant_id = t.id AND r.status = 'Open')::int AS open_jobs,
              (SELECT COUNT(*) FROM applications a WHERE a.tenant_id = t.id)::int AS applications,
              (SELECT COUNT(*) FROM application_interviews i WHERE i.tenant_id = t.id)::int AS ai_interviews
         FROM tenants t ORDER BY t.created_at DESC`,
    );
    return rows;
  }

  async enterpriseCompany(id: string) {
    const { rows } = await this.db.query(`SELECT * FROM tenants WHERE id = $1`, [id]);
    if (!rows[0]) throw new NotFoundException('Company not found');
    const [members, jobs, stages] = await Promise.all([
      this.db.query(`SELECT id, email, first_name, last_name, role, created_at FROM user_accounts WHERE tenant_id = $1 ORDER BY created_at`, [id]),
      this.db.query(
        `SELECT r.id, r.title, r.status, r.approval_status, r.created_at,
                (SELECT COUNT(*) FROM applications a WHERE a.requisition_id = r.id)::int AS applications
           FROM requisitions r WHERE r.tenant_id = $1 ORDER BY r.created_at DESC`,
        [id],
      ),
      this.db.query(`SELECT stage, COUNT(*)::int AS n FROM applications WHERE tenant_id = $1 GROUP BY stage`, [id]),
    ]);
    return { company: rows[0], members: members.rows, jobs: jobs.rows, pipeline: Object.fromEntries(stages.rows.map((s) => [s.stage, s.n])) };
  }

  // ── Education ─────────────────────────────────────────────────────────────

  private storage() {
    const bucket = this.config.get<string>('DELIVERABLE_BUCKET') || this.config.get<string>('RESUME_BUCKET');
    const region = this.config.get<string>('DELIVERABLE_BUCKET_REGION') || this.config.get<string>('RESUME_BUCKET_REGION')
      || this.config.get<string>('AWS_REGION');
    if (!bucket || !region) throw new ServiceUnavailableException('File uploads are not configured');
    return { bucket, region };
  }

  /** A presigned PUT for a degree certificate; its key is then passed to addEducation. */
  async educationUploadUrl(userId: string, input: { contentType: string; sizeBytes: number }) {
    const ext = EDU_TYPES[input.contentType];
    if (!ext) throw new BadRequestException('Use a PDF, JPEG or PNG');
    if (input.sizeBytes < 1 || input.sizeBytes > EDU_MAX_BYTES) throw new BadRequestException('The file must be under 5 MB');
    const { bucket, region } = this.storage();
    const uploadId = randomUUID();
    const key = `education/${userId}/${uploadId}.${ext}`;
    const url = presignS3Url({
      method: 'PUT', bucket, region, key, expiresInSeconds: 300, credentials: await this.aws.get(),
      signedHeaders: { 'content-type': input.contentType, 'content-length': String(input.sizeBytes) },
    });
    return { uploadId: `${uploadId}.${ext}`, url, method: 'PUT', headers: { 'Content-Type': input.contentType }, expiresInSeconds: 300 };
  }

  async addEducation(userId: string, input: EducationInput) {
    if (input.startYear && input.endYear && input.endYear < input.startYear) throw new BadRequestException('The end year is before the start year');
    let key: string | null = null;
    if (input.certificateUploadId) {
      if (!/^[0-9a-f-]{36}\.(pdf|jpg|png)$/.test(input.certificateUploadId)) throw new BadRequestException('Unknown upload');
      key = `education/${userId}/${input.certificateUploadId}`;
    }
    const { rows } = await this.db.query(
      `INSERT INTO education_records (user_id, institution, degree, field_of_study, start_year, end_year, certificate_key)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, institution, degree, field_of_study, start_year, end_year, status, created_at`,
      [userId, input.institution, input.degree, input.fieldOfStudy ?? '', input.startYear ?? null, input.endYear ?? null, key],
    );
    return rows[0];
  }

  async myEducation(userId: string) {
    const { rows } = await this.db.query(
      `SELECT id, institution, degree, field_of_study, start_year, end_year, status, review_note,
              certificate_key IS NOT NULL AS has_certificate, created_at
         FROM education_records WHERE user_id = $1 ORDER BY end_year DESC NULLS FIRST, created_at DESC`,
      [userId],
    );
    return rows;
  }

  async removeEducation(userId: string, id: string) {
    const { rowCount } = await this.db.query(
      `DELETE FROM education_records WHERE id = $1 AND user_id = $2 AND status <> 'verified'`, [id, userId],
    );
    if (!rowCount) throw new ConflictException('Only your own unverified entries can be removed');
    return { removed: true };
  }

  async educationQueue(status: string) {
    const { rows } = await this.db.query(
      `SELECT e.id, e.user_id, u.email, CONCAT_WS(' ', u.first_name, u.last_name) AS name, e.institution, e.degree,
              e.field_of_study, e.start_year, e.end_year, e.status, e.review_note, e.certificate_key IS NOT NULL AS has_certificate,
              e.created_at
         FROM education_records e JOIN user_accounts u ON u.id = e.user_id
        WHERE e.status = $1 ORDER BY e.created_at LIMIT 200`,
      [status],
    );
    return rows;
  }

  async educationCertificateUrl(id: string) {
    const { rows } = await this.db.query(`SELECT certificate_key FROM education_records WHERE id = $1`, [id]);
    if (!rows[0]?.certificate_key) throw new NotFoundException('No certificate uploaded');
    const { bucket, region } = this.storage();
    return {
      url: presignS3Url({ method: 'GET', bucket, region, key: rows[0].certificate_key, expiresInSeconds: 300, credentials: await this.aws.get() }),
      expiresInSeconds: 300,
    };
  }

  async reviewEducation(actor: Actor, id: string, status: 'verified' | 'rejected', note?: string) {
    if (status === 'rejected' && !note?.trim()) throw new BadRequestException('Give a reason for the rejection');
    const { rows } = await this.db.query(
      `UPDATE education_records SET status = $2, review_note = $3, reviewed_by = $4, reviewed_at = NOW(), updated_at = NOW()
        WHERE id = $1 RETURNING id, user_id, status`,
      [id, status, note?.trim() || null, actor.id],
    );
    if (!rows[0]) throw new NotFoundException('Education record not found');
    await this.audit(actor, `education_${status}`, id, note);
    return rows[0];
  }

  // ── Scheduled jobs (deeptech GET /cron/run) ───────────────────────────────

  async runMaintenance() {
    const results: Record<string, number> = {};
    const q = async (name: string, sql: string) => { results[name] = (await this.db.query(sql)).rowCount ?? 0; };
    await q('expiredApplicationInterviews', `UPDATE application_interviews SET status = 'expired', updated_at = NOW()
      WHERE (status = 'scheduled' AND expires_at < NOW()) OR (status = 'in_progress' AND started_at < NOW() - INTERVAL '3 hours')`);
    await q('abandonedExpertInterviews', `UPDATE expert_interviews SET status = 'abandoned', updated_at = NOW()
      WHERE status = 'in_progress' AND started_at < NOW() - INTERVAL '2 hours'`);
    await q('abandonedMockInterviews', `UPDATE mock_interviews SET status = 'abandoned', updated_at = NOW()
      WHERE status = 'in_progress' AND started_at < NOW() - INTERVAL '2 hours'`);
    await q('expiredCertificateOrders', `UPDATE certificate_purchases SET status = 'expired', updated_at = NOW()
      WHERE status = 'pending' AND created_at < NOW() - INTERVAL '1 day'`);
    await q('expiredPaypalOrders', `UPDATE paypal_orders SET status = 'cancelled' WHERE status = 'created' AND created_at < NOW() - INTERVAL '1 day'`);
    return results;
  }
}
