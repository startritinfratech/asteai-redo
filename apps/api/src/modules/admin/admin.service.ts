import { Injectable, Inject } from '@nestjs/common';
import { Pool } from 'pg';
import type { AdminStats } from '@asteai/types';
import { DB_POOL } from '../../database/database.module';

/** Used until an admin changes one; changes are kept in platform_settings under this key. */
const FLAGS_KEY = 'feature_flags';
const DEFAULT_FLAGS: Record<string, boolean> = {
  ai_voice_assistant: true,
  deeptech_evaluator: true,
  instant_payouts: true,
  public_cert_verification: true,
  mock_interviews_free: true,
};

@Injectable()
export class AdminService {
  constructor(@Inject(DB_POOL) private readonly db: Pool) {}

  async getMasterStats(): Promise<AdminStats> {
    const [tenants, users, reqs, apps, passports] = await Promise.all([
      this.db.query(`SELECT COUNT(*) FROM tenants`),
      this.db.query(`SELECT role, COUNT(*) FROM user_accounts WHERE account_status = 'active' GROUP BY role`),
      this.db.query(`SELECT status, COUNT(*) FROM requisitions GROUP BY status`),
      this.db.query(`SELECT stage, COUNT(*) FROM applications GROUP BY stage`),
      this.db.query(`SELECT status, COUNT(*) FROM passports GROUP BY status`),
    ]);
    return {
      totalTenants: parseInt(tenants.rows[0].count, 10),
      usersByRole:  users.rows,
      reqs:         reqs.rows,
      applications: apps.rows,
      passports:    passports.rows,
    };
  }

  async getAuditLog(pageSize: number, offset: number) {
    const { rows } = await this.db.query(
      `SELECT * FROM audit_log ORDER BY created_at DESC LIMIT $1 OFFSET $2`,
      [pageSize, offset],
    );
    return rows;
  }

  async getFeatureFlags(): Promise<Record<string, boolean>> {
    const { rows } = await this.db.query<{ value: Record<string, boolean> }>(
      `SELECT value FROM platform_settings WHERE key = $1`, [FLAGS_KEY],
    );
    return { ...DEFAULT_FLAGS, ...(rows[0]?.value ?? {}) };
  }

  async setFeatureFlag(name: string, value: boolean, actorId: string) {
    await this.db.query(
      `INSERT INTO platform_settings (key, value) VALUES ($1, jsonb_build_object($2::text, $3::boolean))
       ON CONFLICT (key) DO UPDATE SET value = platform_settings.value || EXCLUDED.value, updated_at = NOW()`,
      [FLAGS_KEY, name, value],
    );
    await this.db.query(
      `INSERT INTO audit_log (actor_id, action, entity, meta)
       VALUES ($1, 'set_feature_flag', $2, $3)`,
      [actorId, name, String(value)],
    );
    return { flag: name, value };
  }

  async getTrustMetrics() {
    const [openDisputes, integrityFlags, unverifiedUsers] = await Promise.all([
      this.db.query(`SELECT COUNT(*) FROM disputes WHERE status IN ('open', 'awaiting_response', 'under_review')`),
      this.db.query(`SELECT COUNT(*) FROM integrity_queue WHERE status = 'Open'`),
      this.db.query(`SELECT COUNT(*) FROM user_accounts WHERE email_verified = FALSE AND account_status = 'active'`),
    ]);
    return {
      activeDisputes: parseInt(openDisputes.rows[0]?.count || '0', 10),
      flaggedSessions: parseInt(integrityFlags.rows[0]?.count || '0', 10),
      pendingVerifications: parseInt(unverifiedUsers.rows[0]?.count || '0', 10),
    };
  }
}
