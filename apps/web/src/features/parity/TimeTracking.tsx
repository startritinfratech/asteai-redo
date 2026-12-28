'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { Button, Field, Panel, Tag } from '@/components/ui';
import { when, worklogApi } from './api';
import styles from './parity.module.css';

const STATUS_COLOR = { draft: 'grey', submitted: 'amber', approved: 'mint', rejected: 'rose', open: 'amber', finished: 'mint' } as const;

/** Today in the viewer's own timezone, as the date input wants it. */
function localToday(): string {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

/** deeptech time entries and sprint work logs on hourly / daily / sprint contracts. */
export function TimeTracking({ contractId }: { contractId: string }) {
  const role = useAuthStore((s) => s.user?.role);
  const isExpert = role === 'Freelancer';
  const { data: entries, mutate: refreshEntries, error } = useSWR(`/contracts/${contractId}/time-entries`, () => worklogApi.entries(contractId));
  const { data: summary, mutate: refreshSummary } = useSWR(`/contracts/${contractId}/time-entries/summary`, () => worklogApi.summary(contractId));
  const { data: logs, mutate: refreshLogs } = useSWR(`/contracts/${contractId}/work-logs`, () => worklogApi.logs(contractId));
  const [entry, setEntry] = useState({ workDate: localToday(), hours: '1', description: '' });
  const [sprint, setSprint] = useState({ title: '', summary: '' });
  const [problem, setProblem] = useState<string | null>(null);

  if (error) return null; // not a party, or the contract has no time tracking

  const run = async (fn: () => Promise<unknown>) => {
    setProblem(null);
    try { await fn(); await Promise.all([refreshEntries(), refreshSummary(), refreshLogs()]); } catch (e) { setProblem(errorMessage(e)); }
  };

  return (
    <Panel>
      <div className={styles.stack}>
        <div className={styles.between}>
          <p className={styles.title}>Time & sprints</p>
          <div className={styles.row}>
            {Object.entries(summary?.byStatus ?? {}).map(([s, v]) => <Tag key={s} color={STATUS_COLOR[s as keyof typeof STATUS_COLOR] ?? 'grey'}>{s}: {v.hours} h</Tag>)}
          </div>
        </div>

        {isExpert && (
          <div className={styles.row}>
            <Field label="Date"><input type="date" className={`${styles.input} ${styles.inline}`} value={entry.workDate} onChange={(e) => setEntry({ ...entry, workDate: e.target.value })} /></Field>
            <Field label="Hours"><input type="number" min={0.25} max={24} step={0.25} className={`${styles.input} ${styles.inline}`} value={entry.hours} onChange={(e) => setEntry({ ...entry, hours: e.target.value })} /></Field>
            <Field label="What you did"><input className={styles.input} maxLength={2000} value={entry.description} onChange={(e) => setEntry({ ...entry, description: e.target.value })} /></Field>
            <Button variant="sm" disabled={entry.description.trim().length < 3} onClick={() => run(async () => {
              await worklogApi.log(contractId, { workDate: entry.workDate, minutes: Math.round(Number(entry.hours) * 60), description: entry.description });
              setEntry({ ...entry, description: '' });
            })}>Log time</Button>
          </div>
        )}

        {!!entries?.length && (
          <table className={styles.table}>
            <thead><tr><th>Date</th><th className={styles.num}>Hours</th><th>Work</th><th>Status</th><th /></tr></thead>
            <tbody>
              {entries.map((t) => (
                <tr key={t.id}>
                  <td>{String(t.work_date).slice(0, 10)}</td>
                  <td className={styles.num}>{Math.round((t.minutes / 60) * 100) / 100}</td>
                  <td className={styles.small}>{t.description}{t.review_note ? <div className={styles.dim}>{t.review_note}</div> : null}</td>
                  <td><Tag color={STATUS_COLOR[t.status as keyof typeof STATUS_COLOR] ?? 'grey'}>{t.status}</Tag></td>
                  <td>
                    {isExpert && (t.status === 'draft' || t.status === 'rejected') && <Button variant="sm" onClick={() => run(() => worklogApi.submit(t.id))}>Submit</Button>}
                    {!isExpert && t.status === 'submitted' && (
                      <div className={styles.row}>
                        <Button variant={['mint', 'sm']} onClick={() => run(() => worklogApi.approve(t.id))}>Approve</Button>
                        <Button variant="sm" onClick={() => {
                          const note = window.prompt('Why is this entry rejected?');
                          if (note?.trim()) void run(() => worklogApi.reject(t.id, note));
                        }}>Reject</Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        <p className={styles.title}>Sprints</p>
        {isExpert && (
          <div className={styles.row}>
            <input className={`${styles.input} ${styles.inline}`} placeholder="Sprint title" maxLength={200} value={sprint.title} onChange={(e) => setSprint({ ...sprint, title: e.target.value })} />
            <input className={styles.input} placeholder="Plan / summary" maxLength={4000} value={sprint.summary} onChange={(e) => setSprint({ ...sprint, summary: e.target.value })} />
            <Button variant="sm" disabled={sprint.title.trim().length < 3} onClick={() => run(async () => {
              await worklogApi.createLog(contractId, { title: sprint.title, summary: sprint.summary || undefined });
              setSprint({ title: '', summary: '' });
            })}>Start sprint</Button>
          </div>
        )}
        <div className={styles.list}>
          {logs?.map((l) => (
            <div key={l.id} className={styles.item}>
              <div>
                <div className={styles.itemTitle}>{l.title}</div>
                <div className={`${styles.small} ${styles.dim}`}>{l.summary} · {when(l.created_at)}</div>
              </div>
              <div className={styles.row}>
                <Tag color={STATUS_COLOR[l.status as keyof typeof STATUS_COLOR] ?? 'grey'}>{l.status}</Tag>
                {isExpert && l.status === 'open' && <Button variant="sm" onClick={() => run(() => worklogApi.finish(l.id))}>Finish</Button>}
              </div>
            </div>
          ))}
        </div>
        {problem && <p className={styles.error}>{problem}</p>}
      </div>
    </Panel>
  );
}
