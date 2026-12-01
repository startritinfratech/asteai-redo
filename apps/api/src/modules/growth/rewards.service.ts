import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'crypto';
import { Pool } from 'pg';
import { DB_POOL, withTransaction } from '../../database/database.module';
import { isUniqueViolation } from '../../common/utils/pg-errors';
import { CreditsService } from '../credits/credits.service';

/** How long after sign-up a referral code can still be claimed. */
const CLAIM_WINDOW_DAYS = 30;
const CHECKIN_CREDIT_DAYS = 30;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** The day in the 7-day cycle for a check-in today, given the last check-in. Pure. */
export function nextCheckinDay(last: { date: string; day: number } | null, today: string): { day: number; already: boolean; streakBroken: boolean } {
  if (!last) return { day: 1, already: false, streakBroken: false };
  if (last.date === today) return { day: last.day, already: true, streakBroken: false };
  const yesterday = new Date(`${today}T00:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  if (last.date === yesterday.toISOString().slice(0, 10)) return { day: (last.day % 7) + 1, already: false, streakBroken: false };
  return { day: 1, already: false, streakBroken: true };
}

const utcToday = () => new Date().toISOString().slice(0, 10);

/**
 * Referral rewards (deeptech /credits/claim-referral, /credits/referrals) and the daily
 * check-in streak (deeptech /checkin). Both pay in AI credits through CreditsService, with
 * an idempotency reference so a retry never pays twice.
 */
@Injectable()
export class RewardsService {
  constructor(
    @Inject(DB_POOL) private readonly db: Pool,
    private readonly credits: CreditsService,
    private readonly config: ConfigService,
  ) {}

  private async setting(key: string, fallback: unknown) {
    const { rows } = await this.db.query(`SELECT value FROM platform_settings WHERE key = $1`, [key]);
    return rows[0]?.value ?? fallback;
  }

  // ── Referrals ─────────────────────────────────────────────────────────────

  private async ensureCode(userId: string): Promise<string> {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const { rows } = await this.db.query(`SELECT referral_code FROM user_accounts WHERE id = $1`, [userId]);
      if (rows[0]?.referral_code) return rows[0].referral_code;
      const code = Array.from(randomBytes(8), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
      try {
        await this.db.query(`UPDATE user_accounts SET referral_code = $2 WHERE id = $1 AND referral_code IS NULL`, [userId, code]);
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    throw new ConflictException('Could not create a referral code; try again');
  }

  async mine(userId: string) {
    const code = await this.ensureCode(userId);
    const [bonus, max, list] = await Promise.all([
      this.setting('referral_bonus_credits', 10),
      this.setting('max_referrals_per_user', 3),
      this.db.query(
        `SELECT r.status, r.credits, r.created_at, r.granted_at, u.first_name
           FROM referral_rewards r JOIN user_accounts u ON u.id = r.referee_id
          WHERE r.referrer_id = $1 ORDER BY r.created_at DESC`,
        [userId],
      ),
    ]);
    const web = (this.config.get<string>('PUBLIC_WEB_URL') ?? 'http://localhost:3000').replace(/\/$/, '');
    return {
      code,
      link: `${web}/auth/register?ref=${code}`,
      bonusCredits: Number(bonus),
      maxRewarded: Number(max),
      rewarded: list.rows.filter((r) => r.status === 'granted').length,
      // Only a first name: the referrer sees who joined, not their account.
      referrals: list.rows.map((r) => ({ name: r.first_name ?? 'Someone', status: r.status, credits: r.credits, joinedAt: r.created_at })),
    };
  }

  /** A new user names who referred them; the referrer gets credits, up to the cap. */
  async claim(userId: string, rawCode: string) {
    const code = rawCode.trim().toUpperCase();
    return withTransaction(this.db, async (c) => {
      const { rows: me } = await c.query(
        `SELECT id, referred_by, email_verified, created_at FROM user_accounts WHERE id = $1 FOR UPDATE`, [userId],
      );
      const user = me[0];
      if (!user) throw new NotFoundException();
      if (user.referred_by) throw new ConflictException('You have already used a referral code');
      if (!user.email_verified) throw new BadRequestException('Confirm your email address first');
      if (Date.now() - new Date(user.created_at).getTime() > CLAIM_WINDOW_DAYS * 86_400_000) {
        throw new BadRequestException(`Referral codes can be used within ${CLAIM_WINDOW_DAYS} days of signing up`);
      }
      const { rows: ref } = await c.query(`SELECT id FROM user_accounts WHERE referral_code = $1 AND deleted_at IS NULL`, [code]);
      const referrerId: string | undefined = ref[0]?.id;
      if (!referrerId) throw new BadRequestException('This referral code is not valid');
      if (referrerId === userId) throw new BadRequestException('You cannot refer yourself');

      await c.query(`UPDATE user_accounts SET referred_by = $2, updated_at = NOW() WHERE id = $1`, [userId, referrerId]);
      const bonus = Number(await this.setting('referral_bonus_credits', 10));
      const max = Number(await this.setting('max_referrals_per_user', 3));
      // Serialise one referrer's rewards so two claims cannot both slip under the cap.
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('referral:' || $1))`, [referrerId]);
      const { rows: count } = await c.query(
        `SELECT COUNT(*)::int AS n FROM referral_rewards WHERE referrer_id = $1 AND status = 'granted'`, [referrerId],
      );
      const capped = count[0].n >= max || bonus <= 0;
      await c.query(
        `INSERT INTO referral_rewards (referee_id, referrer_id, credits, status, granted_at)
         VALUES ($1, $2, $3, $4, ${capped ? 'NULL' : 'NOW()'})`,
        [userId, referrerId, capped ? 0 : bonus, capped ? 'capped' : 'granted'],
      );
      if (!capped) {
        await this.credits.grantCredits(referrerId, {
          type: 'grant', amount: bonus, reference: `referral:${userId}`, featureKey: 'referral_bonus',
        }, c);
      }
      return { claimed: true };
    });
  }

  // ── Daily check-in ────────────────────────────────────────────────────────

  private async rewards(): Promise<number[]> {
    const v = await this.setting('daily_checkin_rewards', [2, 2, 3, 2, 2, 2, 5]);
    const list = Array.isArray(v) ? v.map(Number) : [];
    return list.length === 7 && list.every((n) => Number.isInteger(n) && n >= 0 && n <= 100) ? list : [2, 2, 3, 2, 2, 2, 5];
  }

  private async last(userId: string) {
    const { rows } = await this.db.query(
      `SELECT checkin_date::text AS date, day_number AS day FROM daily_checkins WHERE user_id = $1 ORDER BY checkin_date DESC LIMIT 1`,
      [userId],
    );
    return rows[0] ? { date: rows[0].date as string, day: Number(rows[0].day) } : null;
  }

  async checkinStatus(userId: string) {
    const rewards = await this.rewards();
    const next = nextCheckinDay(await this.last(userId), utcToday());
    return { day: next.day, checkedInToday: next.already, streakBroken: next.streakBroken, rewards, nextReward: rewards[next.day - 1] };
  }

  async checkin(userId: string) {
    const rewards = await this.rewards();
    const today = utcToday();
    const next = nextCheckinDay(await this.last(userId), today);
    if (next.already) throw new ConflictException('You have already checked in today');
    const amount = rewards[next.day - 1];
    return withTransaction(this.db, async (c) => {
      try {
        await c.query(
          `INSERT INTO daily_checkins (user_id, checkin_date, day_number, credits_awarded) VALUES ($1, $2, $3, $4)`,
          [userId, today, next.day, amount],
        );
      } catch (err) {
        if (isUniqueViolation(err)) throw new ConflictException('You have already checked in today');
        throw err;
      }
      const granted = amount > 0
        ? await this.credits.grantCredits(userId, {
          type: 'grant', amount, reference: `checkin:${userId}:${today}`, featureKey: 'daily_checkin',
          expiresAt: new Date(Date.now() + CHECKIN_CREDIT_DAYS * 86_400_000),
        }, c)
        : null;
      return { day: next.day, creditsAwarded: amount, balance: granted?.balance ?? null };
    });
  }
}
