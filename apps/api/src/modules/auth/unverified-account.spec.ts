import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { PoolClient } from 'pg';
import { resetUnverifiedAccess } from './unverified-account';

function client(changed: number) {
  const sql: string[] = [];
  const query = async (text: string) => { sql.push(text); return { rows: [], rowCount: sql.length === 1 ? changed : 0 }; };
  return { sql, client: { query } as unknown as PoolClient };
}

describe('resetUnverifiedAccess', () => {
  it('drops the password, sessions and second factor of an unverified account', async () => {
    const c = client(1);
    assert.equal(await resetUnverifiedAccess(c.client, 'u1'), true);
    assert.match(c.sql[0], /password_hash = NULL[\s\S]*email_verified = FALSE/);
    assert.ok(c.sql.some((s) => /UPDATE refresh_tokens SET revoked = TRUE/.test(s)));
    assert.ok(c.sql.some((s) => /DELETE FROM user_totp /.test(s)));
  });

  it('leaves a verified account alone', async () => {
    const c = client(0);
    assert.equal(await resetUnverifiedAccess(c.client, 'u1'), false);
    assert.equal(c.sql.length, 1);
  });
});
