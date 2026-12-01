'use client';

import { useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import { Button, Chips, Empty, PageHeader, Panel, Tag } from '@/components/ui';
import { expertApi, when } from '@/features/parity/api';
import styles from '@/features/parity/parity.module.css';

type Filter = 'all' | 'completed' | 'in_progress' | 'abandoned';
const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'completed', label: 'Completed' }, { id: 'in_progress', label: 'In progress' }, { id: 'abandoned', label: 'Not finished' },
];

/** deeptech admin expert interviews: results, certificate waiver and regeneration. */
export default function AdminExpertInterviewsPage() {
  const [filter, setFilter] = useState<Filter>('all');
  const { data, error, mutate } = useSWR(['/admin/expert-interviews', filter], () => expertApi.adminList(filter === 'all' ? undefined : filter));
  const [problem, setProblem] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => {
    setProblem(null);
    try { await fn(); await mutate(); } catch (e) { setProblem(errorMessage(e)); }
  };

  return (
    <div className={styles.page}>
      <PageHeader eyebrow="Master Control" title="Expert Vetting Interviews" sub="Experts' voice vetting interviews, Part 1 scores and certificate status." />
      <Chips label="Status" options={FILTERS} value={filter} onChange={setFilter} />
      {error && <Empty message={error.message} />}
      {data?.length === 0 && <Empty message="No interviews." />}
      {!!data?.length && (
        <Panel>
          <table className={styles.table}>
            <thead><tr><th>Expert</th><th>Started</th><th>Status</th><th className={styles.num}>EQ / Res / Grit</th><th>Certificate</th><th /></tr></thead>
            <tbody>
              {data.map((r) => (
                <tr key={r.id}>
                  <td><Link href={`/platform/vetting/${r.id}`}>{r.expert_name || r.email}</Link><div className={`${styles.small} ${styles.dim}`}>{(r.skills ?? []).slice(0, 3).join(', ')}</div></td>
                  <td className={styles.small}>{when(r.started_at)} · {r.turn_count} answers</td>
                  <td><Tag color={r.status === 'completed' ? 'mint' : r.status === 'in_progress' ? 'amber' : 'grey'}>{r.status.replace('_', ' ')}</Tag></td>
                  <td className={styles.num}>{r.eq_score ?? '—'} / {r.resilience_score ?? '—'} / {r.grit_score ?? '—'}</td>
                  <td>{r.certificate_purchase ? <Tag color="gold">{r.certificate_purchase === 'admin_free' ? 'Waived' : 'Paid'}</Tag> : <span className={styles.dim}>Locked</span>}</td>
                  <td>
                    {r.status === 'completed' && (
                      <div className={styles.row}>
                        {!r.certificate_purchase && <Button variant="sm" onClick={() => act(() => expertApi.waive(r.id))}>Waive fee</Button>}
                        <Button variant="sm" onClick={() => act(() => expertApi.regenerate(r.id))}>Rebuild content</Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
      {problem && <p className={styles.error}>{problem}</p>}
    </div>
  );
}
