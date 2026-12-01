import {
  BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, Logger, NotFoundException,
  OnModuleInit, PreconditionFailedException, UnprocessableEntityException,
} from '@nestjs/common';
import { Pool } from 'pg';
import type { User } from '@asteai/types';
import { DB_POOL } from '../../database/database.module';
import { assertTenantAccess } from '../../common/utils/access';
import { isUniqueViolation } from '../../common/utils/pg-errors';
import { AiService } from '../ai/ai.service';
import { ApplicationsService } from '../applications/applications.service';
import { EmailService } from '../email/email.service';
import { InterviewsService, type AiResultPayload } from '../interviews/interviews.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ResumesService } from '../resumes/resumes.service';
import { plainTurns, renderInterviewReport, type InterviewReport } from './report-pdf';

export const EVENT_ENTERPRISE_INTERVIEW_COMPLETED = 'enterprise_interview.completed';
/** deeptech_ai's Part 1 interview_type for company interviews (AIEnterpriseInterview/router.py). */
export const ENTERPRISE_ASSESSMENT_TYPE = 'enterprise';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A started interview that never reported back. */
const STALE_AFTER = '3 hours';
const LANGUAGES = ['en', 'hi', 'ta', 'te', 'kn', 'ml', 'mr', 'bn', 'gu', 'pa'];
const MAX_DOC_BYTES = 8 * 1024 * 1024;
const DOC_TYPES = ['image/jpeg', 'image/png', 'application/pdf'];

type Actor = Pick<User, 'id' | 'email' | 'firstName' | 'lastName' | 'role' | 'tenantId'>;

export interface ScheduleInput {
  language?: string;
  requireDocument?: boolean;
  expiresInDays?: number;
}

export interface UploadedDocument { buffer: Buffer; originalname: string; mimetype: string; size: number }

interface Row {
  id: string;
  application_id: string;
  requisition_id: string;
  tenant_id: string;
  candidate_id: string;
  status: string;
  language: string;
  expires_at: string;
  require_document: boolean;
  conversation: unknown[];
  assessment: Record<string, unknown> | null;
  technical_score: string | null;
  communication_score: string | null;
  confidence_score: string | null;
  face_verification: Record<string, unknown> | null;
  completed_at: string | null;
}

const num = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * AI voice interviews a company schedules for a job applicant (deeptech's company
 * interviews on AIEnterpriseInterview). The candidate takes it on deeptech_ai's
 * /api/company/interview/{id} WebSocket; deeptech_ai reads the job and applicant from
 * GET /internal/ai-context/enterprise/{id} and posts enterprise_interview.completed.
 */
@Injectable()
export class ApplicationInterviewsService implements OnModuleInit {
  private readonly logger = new Logger(ApplicationInterviewsService.name);

  constructor(
    @Inject(DB_POOL) private readonly db: Pool,
    private readonly ai: AiService,
    private readonly interviews: InterviewsService,
    private readonly applications: ApplicationsService,
    private readonly notifications: NotificationsService,
    private readonly email: EmailService,
    private readonly resumes: ResumesService,
  ) {}

  onModuleInit() {
    this.interviews.registerContextProvider('enterprise', (id) => this.aiContext(id));
    this.interviews.registerResultHandler(EVENT_ENTERPRISE_INTERVIEW_COMPLETED, (d) => this.applyCompleted(d));
    this.interviews.registerAssessmentOwner(ENTERPRISE_ASSESSMENT_TYPE, async (ref) => {
      if (!UUID.test(ref)) return null;
      const { rows } = await this.db.query(`SELECT candidate_id FROM application_interviews WHERE id = $1`, [ref]);
      return rows[0]?.candidate_id ?? null;
    });
  }

  // ── Employer ──────────────────────────────────────────────────────────────

  async schedule(user: Actor, appId: string, input: ScheduleInput) {
    const language = input.language ?? 'en';
    if (!LANGUAGES.includes(language)) throw new BadRequestException('Unsupported language');
    const days = Math.min(Math.max(input.expiresInDays ?? 7, 1), 30);

    const { rows } = await this.db.query(
      `SELECT a.id, a.stage, a.tenant_id, a.requisition_id, a.candidate_id, r.title, t.name AS company,
              u.email, u.first_name
         FROM applications a JOIN requisitions r ON r.id = a.requisition_id
         JOIN tenants t ON t.id = a.tenant_id JOIN user_accounts u ON u.id = a.candidate_id
        WHERE a.id = $1`,
      [appId],
    );
    const app = rows[0];
    if (!app) throw new NotFoundException('Application not found');
    assertTenantAccess(user, app.tenant_id);
    if (!['Screened', 'Interview', 'Shortlisted'].includes(app.stage)) {
      throw new ConflictException(`Screen the application before scheduling an interview (it is at '${app.stage}')`);
    }

    let row: Row;
    try {
      const res = await this.db.query<Row>(
        `INSERT INTO application_interviews
           (application_id, requisition_id, tenant_id, candidate_id, scheduled_by, language, require_document, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7, NOW() + make_interval(days => $8)) RETURNING *`,
        [app.id, app.requisition_id, app.tenant_id, app.candidate_id, user.id, language, Boolean(input.requireDocument), days],
      );
      row = res.rows[0];
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('This application already has an interview open');
      throw err;
    }

    if (app.stage === 'Screened') {
      const by = [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email;
      await this.applications.advanceStage(app.id, 'Interview', by, user as User).catch((err) =>
        this.logger.warn(`Could not move ${app.id} to Interview: ${err instanceof Error ? err.message : err}`));
    }
    const path = `/platform/interviews/take/${row.id}`;
    await this.notifications.send(app.candidate_id, `${app.company} invited you to an AI interview for ${app.title}`, path);
    await this.email.enqueue('interview-invite', app.email, {
      firstName: app.first_name ?? '', companyName: app.company, jobTitle: app.title, path,
      expiresOn: new Date(row.expires_at).toLocaleDateString('en-IN', { dateStyle: 'medium' }),
    }, { userId: app.candidate_id, dedupeKey: `interview-invite:${row.id}` });
    return this.view(row);
  }

  async cancel(user: Actor, id: string, reason?: string) {
    const row = await this.forEmployer(user, id);
    if (!['scheduled', 'in_progress'].includes(row.status)) throw new ConflictException('This interview is not open');
    const { rows } = await this.db.query<Row>(
      `UPDATE application_interviews SET status = 'cancelled', cancel_reason = $2, updated_at = NOW()
        WHERE id = $1 AND status IN ('scheduled', 'in_progress') RETURNING *`,
      [id, reason?.slice(0, 500) ?? null],
    );
    if (!rows[0]) throw new ConflictException('This interview is not open');
    await this.notifications.send(row.candidate_id, 'An interview you were invited to was cancelled', '/platform/applications');
    return this.view(rows[0]);
  }

  /** deeptech GET /applications/:appId/interview/results and /jobs/:jobId/interviews/scorers. */
  async forApplication(user: Actor, appId: string) {
    const { rows } = await this.db.query(`SELECT tenant_id, candidate_id FROM applications WHERE id = $1`, [appId]);
    if (!rows[0]) throw new NotFoundException('Application not found');
    if (rows[0].candidate_id !== user.id) assertTenantAccess(user, rows[0].tenant_id);
    await this.expireStale();
    const list = await this.db.query<Row>(
      `SELECT * FROM application_interviews WHERE application_id = $1 ORDER BY created_at DESC`, [appId],
    );
    const own = rows[0].candidate_id === user.id && user.role !== 'Admin';
    return list.rows.map((r) => (own ? this.candidateView(r) : this.view(r)));
  }

  async forRequisition(user: Actor, reqId: string) {
    const { rows } = await this.db.query(`SELECT tenant_id FROM requisitions WHERE id = $1`, [reqId]);
    if (!rows[0]) throw new NotFoundException('Requisition not found');
    assertTenantAccess(user, rows[0].tenant_id);
    await this.expireStale();
    const list = await this.db.query(
      `SELECT i.*, CONCAT_WS(' ', u.first_name, u.last_name) AS candidate_name, u.email AS candidate_email,
              ca.eq_score, ca.resilience_score, ca.grit_score
         FROM application_interviews i JOIN user_accounts u ON u.id = i.candidate_id
         LEFT JOIN candidate_assessments ca ON ca.interview_type = '${ENTERPRISE_ASSESSMENT_TYPE}' AND ca.interview_ref_id = i.id::text
        WHERE i.requisition_id = $1
        ORDER BY i.technical_score DESC NULLS LAST, i.created_at DESC`,
      [reqId],
    );
    return list.rows.map((r) => ({
      ...this.view(r as Row), candidateName: r.candidate_name, candidateEmail: r.candidate_email,
      partOne: { eq: num(r.eq_score), resilience: num(r.resilience_score), grit: num(r.grit_score) },
    }));
  }

  private async forEmployer(user: Actor, id: string): Promise<Row> {
    if (!UUID.test(id)) throw new NotFoundException('Interview not found');
    const { rows } = await this.db.query<Row>(`SELECT * FROM application_interviews WHERE id = $1`, [id]);
    if (!rows[0]) throw new NotFoundException('Interview not found');
    assertTenantAccess(user, rows[0].tenant_id);
    return rows[0];
  }

  async report(user: Actor, id: string): Promise<InterviewReport> {
    const row = await this.forEmployer(user, id);
    const { rows } = await this.db.query(
      `SELECT CONCAT_WS(' ', u.first_name, u.last_name) AS name, u.email, r.title, t.name AS company,
              ca.eq_score, ca.resilience_score, ca.grit_score,
              (SELECT verified FROM document_verifications d WHERE d.subject_type = 'application_interview'
                  AND d.subject_id = i.id::text ORDER BY d.created_at DESC LIMIT 1) AS doc_verified
         FROM application_interviews i
         JOIN user_accounts u ON u.id = i.candidate_id JOIN requisitions r ON r.id = i.requisition_id
         JOIN tenants t ON t.id = i.tenant_id
         LEFT JOIN candidate_assessments ca ON ca.interview_type = '${ENTERPRISE_ASSESSMENT_TYPE}' AND ca.interview_ref_id = i.id::text
        WHERE i.id = $1`,
      [id],
    );
    const x = rows[0];
    return {
      interviewId: row.id,
      candidateName: x.name || x.email,
      candidateEmail: x.email,
      jobTitle: x.title,
      companyName: x.company,
      status: row.status,
      completedAt: row.completed_at,
      technicalScore: num(row.technical_score),
      communicationScore: num(row.communication_score),
      confidenceScore: num(row.confidence_score),
      partOne: x.eq_score === null && x.grit_score === null ? null
        : { eq: num(x.eq_score), resilience: num(x.resilience_score), grit: num(x.grit_score) },
      assessment: row.assessment,
      faceVerification: row.face_verification,
      documentVerified: row.require_document ? Boolean(x.doc_verified) : null,
      conversation: plainTurns(row.conversation),
    };
  }

  async reportPdf(user: Actor, id: string): Promise<Buffer> {
    const report = await this.report(user, id);
    if (report.status !== 'completed') throw new ConflictException('The report is ready once the interview is complete');
    return renderInterviewReport(report);
  }

  // ── Candidate ─────────────────────────────────────────────────────────────

  async mine(user: Actor) {
    await this.expireStale();
    const { rows } = await this.db.query(
      `SELECT i.*, r.title AS job_title, t.name AS company_name
         FROM application_interviews i JOIN requisitions r ON r.id = i.requisition_id JOIN tenants t ON t.id = i.tenant_id
        WHERE i.candidate_id = $1 ORDER BY i.created_at DESC LIMIT 100`,
      [user.id],
    );
    return rows.map((r) => ({ ...this.candidateView(r as Row), jobTitle: r.job_title, companyName: r.company_name }));
  }

  private async forCandidate(user: Actor, id: string): Promise<Row> {
    if (!UUID.test(id)) throw new NotFoundException('Interview not found');
    const { rows } = await this.db.query<Row>(`SELECT * FROM application_interviews WHERE id = $1`, [id]);
    if (!rows[0] || rows[0].candidate_id !== user.id) throw new NotFoundException('Interview not found');
    return rows[0];
  }

  async candidateDetail(user: Actor, id: string) {
    await this.expireStale();
    const row = await this.forCandidate(user, id);
    const { rows } = await this.db.query(
      `SELECT r.title, t.name FROM requisitions r JOIN tenants t ON t.id = r.tenant_id WHERE r.id = $1`, [row.requisition_id],
    );
    return {
      ...this.candidateView(row), jobTitle: rows[0]?.title, companyName: rows[0]?.name,
      documentVerified: row.require_document ? await this.documentVerified(row.id) : null,
    };
  }

  /** Opens (or reopens) the interview: a fresh AI token and the WebSocket to use. */
  async start(user: Actor, id: string) {
    await this.expireStale();
    const row = await this.forCandidate(user, id);
    if (!['scheduled', 'in_progress'].includes(row.status)) {
      throw new ConflictException(row.status === 'completed' ? 'You have already taken this interview' : `This interview is ${row.status}`);
    }
    if (new Date(row.expires_at) < new Date()) throw new ConflictException('This interview has expired');
    if (row.require_document && !(await this.documentVerified(row.id))) {
      throw new PreconditionFailedException('Verify your identity document before the interview');
    }
    await this.db.query(
      `UPDATE application_interviews SET status = 'in_progress', started_at = COALESCE(started_at, NOW()), updated_at = NOW()
        WHERE id = $1 AND status IN ('scheduled', 'in_progress')`,
      [id],
    );
    const session = this.ai.session(user);
    const ws = new URL(`${session.baseUrl}/api/company/interview/${row.id}`);
    ws.protocol = ws.protocol === 'https:' ? 'wss:' : 'ws:';
    ws.searchParams.set('language', row.language);
    return {
      interviewId: row.id,
      connection: {
        wsUrl: ws.toString(),
        faceCheckUrl: `${session.baseUrl}/api/company/face-check`,
        token: session.token,
        expiresInSeconds: session.expiresInSeconds,
      },
    };
  }

  private async documentVerified(id: string): Promise<boolean> {
    const { rows } = await this.db.query(
      `SELECT verified FROM document_verifications WHERE subject_type = 'application_interview' AND subject_id = $1
        ORDER BY created_at DESC LIMIT 1`,
      [id],
    );
    return Boolean(rows[0]?.verified);
  }

  /**
   * deeptech POST /interviews/:id/verify-doc: the ID document goes to deeptech_ai, which
   * matches the name (and DOB) and the face against the profile photo. Only the verdict is
   * kept; the image is not stored here.
   */
  async verifyDocument(user: Actor, id: string, file: UploadedDocument | undefined, dob?: string) {
    const row = await this.forCandidate(user, id);
    if (!['scheduled', 'in_progress'].includes(row.status)) throw new ConflictException('This interview is not open');
    if (!file?.buffer?.length) throw new BadRequestException('Attach a photo or PDF of your ID');
    if (file.size > MAX_DOC_BYTES) throw new BadRequestException('The file is larger than 8 MB');
    if (!DOC_TYPES.includes(file.mimetype)) throw new BadRequestException('Use a JPEG, PNG or PDF');

    const { rows } = await this.db.query(
      `SELECT first_name, last_name, avatar_url FROM user_accounts WHERE id = $1`, [user.id],
    );
    const name = [rows[0]?.first_name, rows[0]?.last_name].filter(Boolean).join(' ');
    if (!rows[0]?.avatar_url) throw new UnprocessableEntityException('Add a profile photo first: your face is matched against it');

    const form = new FormData();
    form.append('document', new Blob([new Uint8Array(file.buffer)], { type: file.mimetype }), file.originalname || 'document');
    form.append('name', name || user.email);
    if (dob) form.append('dob', dob);
    form.append('candidate_profile_id', user.id);
    form.append('avatar_url', rows[0].avatar_url);
    const result = await this.ai.postForm<{ verified?: boolean; doc_type?: unknown; face?: unknown; text?: unknown; flags?: unknown }>(
      '/api/candidate/verify_doc', form, 90_000,
    );

    const verified = Boolean(result?.verified);
    await this.db.query(
      `INSERT INTO document_verifications (user_id, subject_type, subject_id, verified, doc_type, result)
       VALUES ($1, 'application_interview', $2, $3, $4, $5::jsonb)`,
      [user.id, id, verified, typeof result?.doc_type === 'string' ? result.doc_type.slice(0, 40) : null,
        JSON.stringify({ face: result?.face ?? null, text: result?.text ?? null, flags: result?.flags ?? [] })],
    );
    return { verified, docType: result?.doc_type ?? null, face: result?.face ?? null, text: result?.text ?? null };
  }

  // ── deeptech_ai ───────────────────────────────────────────────────────────

  private async aiContext(id: string): Promise<Record<string, unknown> | null> {
    if (!UUID.test(id)) return null;
    const { rows } = await this.db.query(
      `SELECT i.id, i.status, i.application_id, i.candidate_id, i.language,
              r.id AS req_id, r.title, r.brief, r.requirements, r.stack, r.location_type, r.frontline_role,
              t.id AS tenant_id, t.name AS company,
              u.first_name, u.last_name, u.email, u.avatar_url,
              ep.skills, ep.domains, ep.years_experience, ep.summary
         FROM application_interviews i
         JOIN requisitions r ON r.id = i.requisition_id JOIN tenants t ON t.id = i.tenant_id
         JOIN user_accounts u ON u.id = i.candidate_id
         LEFT JOIN expert_profiles ep ON ep.user_id = i.candidate_id
        WHERE i.id = $1`,
      [id],
    );
    const r = rows[0];
    if (!r) return null;
    const draft = await this.resumes.latestDraft(r.candidate_id).catch(() => null);
    const skills: unknown = r.skills?.length ? r.skills : draft?.skills;
    return {
      interview_id: r.id,
      status: r.status,
      user_id: r.candidate_id,
      application_id: r.application_id,
      company: { id: r.tenant_id, name: r.company },
      job: {
        id: r.req_id, title: r.title, description: r.brief ?? '',
        requirements: [...(r.requirements ?? []), ...(r.stack ?? [])],
        location_type: r.location_type, frontline_role: r.frontline_role,
      },
      candidate: {
        id: r.candidate_id,
        name: [r.first_name, r.last_name].filter(Boolean).join(' '),
        email: r.email,
        avatar_url: r.avatar_url,
        skills: Array.isArray(skills) ? skills : [],
        domains: r.domains ?? [],
        years_experience: r.years_experience ?? draft?.yearsExperience ?? 0,
        summary: r.summary ?? (typeof draft?.summary === 'string' ? draft.summary : ''),
        resume_url: await this.resumes.latestPdfUrl(r.candidate_id).catch(() => null),
      },
    };
  }

  private async applyCompleted(d: AiResultPayload): Promise<string | null> {
    const id = String(d.interview_id ?? '');
    if (!UUID.test(id)) return 'interview_id is not a uuid';
    const turns = Number.isFinite(Number(d.turn_count)) ? Math.max(0, Math.min(Number(d.turn_count), 1000)) : 0;
    const res = await this.db.query(
      `UPDATE application_interviews
          SET status = 'completed', conversation = $2::jsonb, turn_count = $3, assessment = $4::jsonb,
              technical_score = $5, communication_score = $6, confidence_score = $7,
              face_summary = $8::jsonb, face_verification = $9::jsonb,
              ai_audio_url = $10, candidate_audio_url = $11,
              completed_at = COALESCE(completed_at, NOW()), updated_at = NOW()
        WHERE id = $1 AND status <> 'cancelled'
        RETURNING tenant_id, scheduled_by, candidate_id, requisition_id`,
      [
        id,
        JSON.stringify(Array.isArray(d.conversation) ? d.conversation : []),
        turns,
        isObject(d.assessment) ? JSON.stringify(d.assessment) : null,
        clamp(num(d.technical_score), 0, 100), clamp(num(d.communication_score), 0, 100), clamp(num(d.confidence_score), 0, 1),
        JSON.stringify(isObject(d.face_summary) ? d.face_summary : {}),
        isObject(d.face_verification) ? JSON.stringify(d.face_verification) : null,
        typeof d.ai_audio_url === 'string' ? d.ai_audio_url : null,
        typeof d.candidate_audio_url === 'string' ? d.candidate_audio_url : null,
      ],
    );
    if (!res.rowCount) return 'no open interview with this id';
    const done = res.rows[0];
    if (done.scheduled_by) {
      await this.notifications.send(done.scheduled_by, 'An AI interview you scheduled is complete', `/platform/interviews?req=${done.requisition_id}`)
        .catch(() => undefined);
    }
    return null;
  }

  /** Scheduled past their deadline → expired; started but silent for hours → expired too. */
  private async expireStale() {
    await this.db.query(
      `UPDATE application_interviews SET status = 'expired', updated_at = NOW()
        WHERE (status = 'scheduled' AND expires_at < NOW())
           OR (status = 'in_progress' AND started_at < NOW() - INTERVAL '${STALE_AFTER}')`,
    );
  }

  // ── Views ─────────────────────────────────────────────────────────────────

  private view(r: Row) {
    return {
      id: r.id, applicationId: r.application_id, requisitionId: r.requisition_id, status: r.status, language: r.language,
      expiresAt: r.expires_at, requireDocument: r.require_document, completedAt: r.completed_at,
      technicalScore: num(r.technical_score), communicationScore: num(r.communication_score),
      confidenceScore: num(r.confidence_score),
      recommendation: typeof r.assessment?.recommendation === 'string' ? r.assessment.recommendation : null,
    };
  }

  /** What a candidate sees: never the employer's scores or notes. */
  private candidateView(r: Row) {
    return {
      id: r.id, applicationId: r.application_id, status: r.status, language: r.language,
      expiresAt: r.expires_at, requireDocument: r.require_document, completedAt: r.completed_at,
    };
  }

  assertNotCandidate(user: Actor) {
    if (user.role === 'Candidate' || user.role === 'Freelancer') throw new ForbiddenException();
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function clamp(v: number | null, lo: number, hi: number) {
  return v === null ? null : Math.min(hi, Math.max(lo, v));
}
