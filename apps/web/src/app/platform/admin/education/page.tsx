'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import { Button, Chips, Empty, PageHeader, Panel } from '@/components/ui';
import { adminApi, when } from '@/features/parity/api';
import styles from '@/features/parity/parity.module.css';

type Status = 'pending' | 'verified' | 'rejected';
const FILTERS: { id: Status; label: string }[] = [{ id: 'pending', label: 'To check' }, { id: 'verified', label: 'Verified' }, { id: 'rejected', label: 'Rejected' }];

/** deeptech admin education verification. */
export default function AdminEducationPage() {
  const [status, setStatus] = useState<Status>('pending');
  const { data, error, mutate } = useSWR(['/admin/education', status], () => adminApi.education(status));
  const [problem, setProblem] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => {
    setProblem(null);
    try { await fn(); await mutate(); } catch (e) { setProblem(errorMessage(e)); }
  };

  return (
    <div className={styles.page}>
      <PageHeader eyebrow="Master Control" title="Education Verification" sub="Check each degree against its certificate." />
      <Chips label="Status" options={FILTERS} value={status} onChange={setStatus} />
      {error && <Empty message={error.message} />}
      {data?.length === 0 && <Empty message="Nothing here." />}
      <div className={styles.list}>
        {data?.map((e) => (
          <Panel key={e.id}>
            <div className={styles.between}>
              <div>
                <div className={styles.itemTitle}>{e.degree}{e.field_of_study ? `, ${e.field_of_study}` : ''} · {e.institution}</div>
                <div className={`${styles.small} ${styles.dim}`}>{e.name || e.email} · {e.start_year ?? ''}–{e.end_year ?? ''} · added {when(e.created_at)}</div>
                {e.review_note && <div className={`${styles.small} ${styles.muted}`}>{e.review_note}</div>}
              </div>
              <div className={styles.row}>
                {e.has_certificate
                  ? <Button variant="sm" onClick={() => act(async () => { window.open((await adminApi.educationCertificate(e.id)).url, '_blank', 'noopener'); })}>View certificate</Button>
                  : <span className={`${styles.small} ${styles.dim}`}>No certificate</span>}
                {e.status === 'pending' && (
                  <>
                    <Button variant={['mint', 'sm']} onClick={() => act(() => adminApi.verifyEducation(e.id))}>Verify</Button>
                    <Button variant={['rose', 'sm']} onClick={() => {
                      const note = window.prompt('Why can’t this be verified? (the user sees this)');
                      if (note?.trim()) void act(() => adminApi.rejectEducation(e.id, note.trim()));
                    }}>Reject</Button>
                  </>
                )}
              </div>
            </div>
          </Panel>
        ))}
      </div>
      {problem && <p className={styles.error}>{problem}</p>}
    </div>
  );
}
