'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import { Button, Dialog, Empty, PageHeader, Panel, Tag } from '@/components/ui';
import { adminApi, when } from '@/features/parity/api';
import styles from '@/features/parity/parity.module.css';

/** deeptech admin users: search, ban / unban, verify email, expert rating recalculation. */
export default function AdminUsersPage() {
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const key = ['/admin/users', q, role, status, page];
  const { data, error, mutate } = useSWR(key, () => adminApi.users({ q: q || undefined, role: role || undefined, status: status || undefined, page }));
  const { data: user, mutate: refreshUser } = useSWR(openId ? `/admin/users/${openId}` : null, () => adminApi.user(openId!));
  const [problem, setProblem] = useState<string | null>(null);

  const act = async (fn: () => Promise<unknown>) => {
    setProblem(null);
    try { await fn(); await Promise.all([mutate(), refreshUser()]); } catch (e) { setProblem(errorMessage(e)); }
  };

  return (
    <div className={styles.page}>
      <PageHeader eyebrow="Master Control" title="Users" sub={data ? `${data.total.toLocaleString('en-IN')} accounts` : undefined} />
      <div className={styles.row}>
        <input className={`${styles.input} ${styles.inline}`} placeholder="Name or email" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} />
        <select className={`${styles.select} ${styles.inline}`} value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }}>
          <option value="">All roles</option>
          {['Candidate', 'Freelancer', 'Buyer', 'Employer', 'Admin'].map((r) => <option key={r}>{r}</option>)}
        </select>
        <select className={`${styles.select} ${styles.inline}`} value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">Any status</option><option value="banned">Banned</option><option value="unverified">Email not verified</option>
        </select>
      </div>
      {error && <Empty message={error.message} />}
      <Panel>
        <table className={styles.table}>
          <thead><tr><th>User</th><th>Role</th><th>Status</th><th>Joined</th><th>Last sign-in</th></tr></thead>
          <tbody>
            {data?.users.map((u) => (
              <tr key={u.id} onClick={() => setOpenId(u.id)} style={{ cursor: 'pointer' }}>
                <td>{[u.first_name, u.last_name].filter(Boolean).join(' ') || '—'}<div className={`${styles.small} ${styles.dim}`}>{u.email}</div></td>
                <td>{u.role}</td>
                <td>{u.is_banned ? <Tag color="rose">Banned</Tag> : !u.email_verified ? <Tag color="amber">Unverified</Tag> : <Tag color="mint">Active</Tag>}</td>
                <td className={styles.small}>{when(u.created_at)}</td>
                <td className={styles.small}>{when(u.last_login)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className={styles.row}>
          <Button variant="sm" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span className={styles.small}>Page {page}</span>
          <Button variant="sm" disabled={!data || page * 50 >= data.total} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      </Panel>

      <Dialog open={openId !== null} onOpenChange={(o) => { if (!o) setOpenId(null); }} title={user ? user.email : 'User'}>
        {user && (
          <div className={styles.stack}>
            <div className={styles.kpis}>
              <div><b>{user.applications}</b><div className={styles.small}>applications</div></div>
              <div><b>{user.contracts}</b><div className={styles.small}>contracts</div></div>
              <div><b>{user.mock_interviews + user.expert_interviews}</b><div className={styles.small}>AI interviews</div></div>
              <div><b>{user.credit_balance ?? 0}</b><div className={styles.small}>credits</div></div>
            </div>
            <p className={styles.small}>{user.role}{user.expert_status ? ` · expert profile ${user.expert_status} · ★${user.rating} (${user.review_count})` : ''}</p>
            {user.is_banned && <p className={styles.error}>Banned: {user.ban_reason}</p>}
            <div className={styles.row}>
              {user.is_banned
                ? <Button variant="sm" onClick={() => act(() => adminApi.unban(user.id))}>Unban</Button>
                : <Button variant={['rose', 'sm']} onClick={() => {
                  const reason = window.prompt('Reason for the ban (the user is signed out everywhere):');
                  if (reason && reason.trim().length >= 3) void act(() => adminApi.ban(user.id, reason.trim()));
                }}>Ban</Button>}
              {!user.email_verified && <Button variant="sm" onClick={() => act(() => adminApi.verifyEmail(user.id))}>Mark email verified</Button>}
              {user.expert_status && <Button variant="sm" onClick={() => act(() => adminApi.recalc(user.id))}>Recalculate rating</Button>}
            </div>
            {problem && <p className={styles.error}>{problem}</p>}
          </div>
        )}
      </Dialog>
    </div>
  );
}
