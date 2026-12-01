'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import { fetchAllRequisitions } from '@/lib/requisitions';
import { Button, Empty, Panel, Tag } from '@/components/ui';
import { applicantInterviewApi, downloadBlob, when } from './api';
import styles from './parity.module.css';

const show = (v: number | null | undefined) => (v === null || v === undefined ? '—' : String(Math.round(v * 10) / 10));

/** The employer's AI interviews for one job: scores, Part 1, report PDF, cancel. */
export function RequisitionInterviews() {
  const { data: reqs } = useSWR('/requisitions?all', fetchAllRequisitions);
  const [selected, setSelected] = useState('');
  const reqId = selected || reqs?.[0]?.id || '';
  const { data, error, mutate } = useSWR(reqId ? `/requisitions/${reqId}/interviews` : null, () => applicantInterviewApi.forRequisition(reqId));
  const [problem, setProblem] = useState<string | null>(null);

  const act = async (fn: () => Promise<unknown>) => {
    setProblem(null);
    try { await fn(); await mutate(); } catch (e) { setProblem(errorMessage(e)); }
  };

  return (
    <Panel>
      <div className={styles.stack}>
        <div className={styles.between}>
          <div>
            <p className={styles.title}>AI interviews</p>
            <p className={`${styles.small} ${styles.dim}`}>Schedule them from the Applications Pipeline once a candidate is screened.</p>
          </div>
          {!!reqs?.length && (
            <select aria-label="Requisition" className={`${styles.select} ${styles.inline}`} value={reqId} onChange={(e) => setSelected(e.target.value)}>
              {reqs.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
            </select>
          )}
        </div>
        {error && <Empty message={error.message} />}
        {data?.length === 0 && <Empty message="No AI interviews for this job yet." />}
        {!!data?.length && (
          <table className={styles.table}>
            <thead>
              <tr><th>Candidate</th><th>Status</th><th className={styles.num}>Technical</th><th className={styles.num}>Communication</th>
                <th className={styles.num}>EQ / Grit</th><th>Recommendation</th><th /></tr>
            </thead>
            <tbody>
              {data.map((i) => (
                <tr key={i.id}>
                  <td>{i.candidateName || i.candidateEmail}<div className={`${styles.small} ${styles.dim}`}>{i.completedAt ? when(i.completedAt) : `due ${when(i.expiresAt)}`}</div></td>
                  <td><Tag color={i.status === 'completed' ? 'mint' : i.status === 'scheduled' || i.status === 'in_progress' ? 'amber' : 'grey'}>{i.status.replace('_', ' ')}</Tag></td>
                  <td className={styles.num}>{show(i.technicalScore)}</td>
                  <td className={styles.num}>{show(i.communicationScore)}</td>
                  <td className={styles.num}>{show(i.partOne?.eq)} / {show(i.partOne?.grit)}</td>
                  <td className={styles.small}>{i.recommendation ?? '—'}</td>
                  <td>
                    <div className={styles.row}>
                      {i.status === 'completed' && (
                        <Button variant="sm" onClick={() => act(() => downloadBlob(`/application-interviews/${i.id}/report/pdf`, `interview-report-${i.id}.pdf`))}>Report PDF</Button>
                      )}
                      {(i.status === 'scheduled' || i.status === 'in_progress') && (
                        <Button variant={['rose', 'sm']} onClick={() => act(() => applicantInterviewApi.cancel(i.id))}>Cancel</Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {problem && <p className={styles.error}>{problem}</p>}
      </div>
    </Panel>
  );
}
