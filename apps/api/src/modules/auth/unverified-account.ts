import { PoolClient } from 'pg';

/**
 * Call when someone proves they own an address (Google / GitHub, a magic link) that belongs
 * to an account whose email was never verified. Anyone could have registered that account,
 * so whoever did must not keep a way in: the password, the open sessions and any second
 * factor are dropped. The owner can set a password with "forgot password".
 * Does nothing for an account that was already verified. Returns true when it reset one.
 */
export async function resetUnverifiedAccess(client: Pick<PoolClient, 'query'>, userId: string): Promise<boolean> {
  // The app's clock, not the database's: access tokens are stamped with it too.
  const { rowCount } = await client.query(
    `UPDATE user_accounts
        SET password_hash = NULL, password_changed_at = $2, two_factor_enabled = FALSE, two_factor_secret = NULL, updated_at = NOW()
      WHERE id = $1 AND email_verified = FALSE`,
    [userId, new Date()],
  );
  if (!rowCount) return false;
  await client.query(`UPDATE refresh_tokens SET revoked = TRUE WHERE user_id = $1 AND revoked = FALSE`, [userId]);
  await client.query(`DELETE FROM user_totp_backup_codes WHERE user_id = $1`, [userId]);
  await client.query(`DELETE FROM user_totp WHERE user_id = $1`, [userId]);
  return true;
}
