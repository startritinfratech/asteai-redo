import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Pool } from 'pg';
import { DB_POOL, withTransaction } from '../../database/database.module';
import { EmailService } from '../email/email.service';
import { mapUserRow, USER_COLUMNS, UserRow } from '../users/user.mapper';
import { ACCOUNT_ACTIVE_SQL, BlockColumns, isBlocked } from './account-status';
import { SessionMeta } from './auth.service';
import { consumeEmailToken, issueEmailToken, MAGIC_LINK_TTL_MS } from './email-tokens';
import { resetUnverifiedAccess } from './unverified-account';
import { TwoFactorService } from './two-factor.service';

/**
 * Passwordless sign-in by email link (deeptech POST /auth/magic-link/verify). The link is
 * a single-use auth_tokens row valid 15 minutes; signing in with it still asks for the
 * second factor when 2FA is on, and confirms the email address.
 */
@Injectable()
export class MagicLinkService {
  constructor(
    @Inject(DB_POOL) private readonly db: Pool,
    private readonly email: EmailService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  /** Same answer whether or not the address has an account, so it reveals nothing. */
  async send(address: string): Promise<{ sent: true }> {
    const { rows } = await this.db.query<{ id: string; first_name: string | null } & BlockColumns>(
      `SELECT id, first_name, is_banned, is_suspended, suspended_until FROM user_accounts
        WHERE LOWER(email) = LOWER($1) AND ${ACCOUNT_ACTIVE_SQL}`,
      [address],
    );
    const user = rows[0];
    if (user && !isBlocked(user)) {
      const token = await issueEmailToken(this.db, user.id, 'magic_link', MAGIC_LINK_TTL_MS);
      await this.email.enqueue('magic-link', address, {
        firstName: user.first_name ?? '', path: `/auth/magic?token=${token}`, expiresInMinutes: MAGIC_LINK_TTL_MS / 60_000,
      }, { userId: user.id });
    }
    return { sent: true };
  }

  async verify(token: string, meta: SessionMeta) {
    const userId = await consumeEmailToken(this.db, token, 'magic_link');
    if (!userId) throw new UnauthorizedException('This sign-in link is invalid or has expired');
    const row = await withTransaction(this.db, async (client) => {
      await resetUnverifiedAccess(client, userId);
      const { rows } = await client.query<UserRow & BlockColumns>(
        `UPDATE user_accounts SET email_verified = TRUE, updated_at = NOW()
          WHERE id = $1 AND ${ACCOUNT_ACTIVE_SQL}
          RETURNING ${USER_COLUMNS}, is_banned, is_suspended, suspended_until`,
        [userId],
      );
      return rows[0];
    });
    if (!row || isBlocked(row)) throw new UnauthorizedException('This account cannot sign in');
    return this.twoFactor.startLogin(mapUserRow(row), meta);
  }
}
