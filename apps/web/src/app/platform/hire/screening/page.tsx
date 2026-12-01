'use client';

import { useEffect, useState } from 'react';
import useSWR from 'swr';
import { api, errorMessage } from '@/lib/api';
import { fetchAllRequisitions } from '@/lib/requisitions';
import { useAuthStore } from '@/store/auth';
import { Button, Empty, PageHeader, Panel, Tag } from '@/components/ui';
import { hiringApi } from '@/features/parity/api';
import { ExportCandidatesButton } from '@/features/parity/EmployerExtras';
import styles from '@/features/parity/parity.module.css';

const OPERATORS = [['equals', 'equals'], ['not_equals', 'is not'], ['min', 'at least'], ['max', 'at most'], ['includes', 'contains']] as const;
type Rule = { question: number; operator: string; value: string };

/** deeptech HR screening: knockout rules, AI screening of applicants, decisions and job reviewers. */
export default function ScreeningPage() {
  const tenantId = useAuthStore((s) => s.user?.tenantId);
  const { data: reqs } = useSWR('/requisitions?all', fetchAllRequisitions);
  const [selected, setSelected] = useState('');
  const reqId = selected || reqs?.[0]?.id || '';
  const { data: ko, mutate: refreshKo } = useSWR(reqId ? `/requisitions/${reqId}/knockout-rules` : null, () => hiringApi.knockoutRules(reqId));
  const { data: screenings, mutate: refreshScreenings } = useSWR(reqId ? `/requisitions/${reqId}/screenings` : null, () => hiringApi.screenings(reqId));
  const { data: reviewers, mutate: refreshReviewers } = useSWR(reqId ? `/requisitions/${reqId}/reviewers` : null, () => hiringApi.reviewers(reqId));
  const { data: team } = useSWR(tenantId ? `/tenants/${tenantId}/team` : null, () => api.get<any[]>(`/tenants/${tenantId}/team`));
  const [rules, setRules] = useState<Rule[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({});
  const [reviewer, setReviewer] = useState('');

  useEffect(() => { setRules((ko?.rules as Rule[]) ?? []); }, [ko]);

  const run = async (what: string, fn: () => Promise<string | void>) => {
    setBusy(what);
    setMsg({});
    try { const ok = await fn(); if (ok) setMsg({ ok }); } catch (e) { setMsg({ error: errorMessage(e) }); }
    setBusy(null);
  };

  const questions: { question: string }[] = ko?.questions ?? [];

  return (
    <div className={styles.page}>
      <PageHeader eyebrow="Hire & ATS" title="AI Screening"
        sub="Knockout rules first, then an AI read of each applicant against the job. The AI suggests; you decide."
        actions={reqs?.length ? (
          <div className={styles.row}>
            <ExportCandidatesButton reqId={reqId} />
            <select aria-label="Requisition" className={`${styles.select} ${styles.inline}`} value={reqId} onChange={(e) => setSelected(e.target.value)}>
              {reqs.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
            </select>
          </div>
        ) : undefined} />

      {!reqs?.length && <Empty message="Create a requisition first." />}

      {!!reqId && (
        <>
          <Panel>
            <div className={styles.stack}>
              <p className={styles.title}>Knockout rules</p>
              {!questions.length && <p className={`${styles.small} ${styles.dim}`}>This job has no screening questions. Add them with the AI Job Creator.</p>}
              {!!questions.length && (
                <>
                  <p className={`${styles.small} ${styles.dim}`}>
                    Applicants who fail a rule are screened out without AI cost. Knockout yes/no questions must match their ideal answer even without a rule.
                  </p>
                  {rules.map((r, n) => (
                    <div key={n} className={styles.row}>
                      <select className={`${styles.select} ${styles.inline}`} value={r.question}
                        onChange={(e) => setRules(rules.map((x, i) => (i === n ? { ...x, question: Number(e.target.value) } : x)))}>
                        {questions.map((q, i) => <option key={i} value={i}>{q.question.slice(0, 70)}</option>)}
                      </select>
                      <select className={`${styles.select} ${styles.inline}`} value={r.operator}
                        onChange={(e) => setRules(rules.map((x, i) => (i === n ? { ...x, operator: e.target.value } : x)))}>
                        {OPERATORS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select>
                      <input className={`${styles.input} ${styles.inline}`} value={r.value} maxLength={200}
                        onChange={(e) => setRules(rules.map((x, i) => (i === n ? { ...x, value: e.target.value } : x)))} />
                      <Button variant="sm" onClick={() => setRules(rules.filter((_, i) => i !== n))}>Remove</Button>
                    </div>
                  ))}
                  <div className={styles.row}>
                    <Button variant="sm" onClick={() => setRules([...rules, { question: 0, operator: 'equals', value: '' }])}>Add rule</Button>
                    <Button variant={['primary', 'sm']} disabled={busy !== null}
                      onClick={() => run('rules', async () => { await hiringApi.setKnockoutRules(reqId, rules); await refreshKo(); return 'Rules saved.'; })}>
                      Save rules
                    </Button>
                  </div>
                </>
              )}
            </div>
          </Panel>

          <Panel>
            <div className={styles.stack}>
              <div className={styles.between}>
                <p className={styles.title}>Screened applicants</p>
                <Button variant="primary" disabled={busy !== null}
                  onClick={() => run('batch', async () => {
                    const r = await hiringApi.screenBatch(reqId);
                    await refreshScreenings();
                    const failed = r.results.filter((x) => !x.ok);
                    return `Screened ${r.screened}.${failed.length ? ` ${failed.length} failed: ${failed[0].error}` : ''}`;
                  })}>
                  {busy === 'batch' ? 'Screening…' : 'Screen new applicants'}
                </Button>
              </div>
              {screenings?.length === 0 && <Empty message="Nobody screened yet. Each screening costs a few AI credits." />}
              {!!screenings?.length && (
                <table className={styles.table}>
                  <thead><tr><th>Candidate</th><th className={styles.num}>Score</th><th>Fit</th><th>Summary</th><th>Decision</th></tr></thead>
                  <tbody>
                    {screenings.map((s) => (
                      <tr key={s.id}>
                        <td>{s.candidate_name}<div className={`${styles.small} ${styles.dim}`}>{s.stage}</div></td>
                        <td className={styles.num}>{s.score}</td>
                        <td><Tag color={s.fit === 'strong' ? 'mint' : s.fit === 'good' ? 'gold' : s.fit === 'partial' ? 'amber' : 'rose'}>{s.fit}</Tag></td>
                        <td className={styles.small}>
                          {s.summary}
                          {(s.knockouts_failed ?? []).length > 0 && <div className={styles.error}>Failed a knockout rule</div>}
                        </td>
                        <td>
                          <select className={`${styles.select} ${styles.inline}`} value={s.decision ?? 'hold'}
                            onChange={(e) => run('decide', async () => { await hiringApi.decide(s.id, e.target.value as 'advance'); await refreshScreenings(); })}>
                            <option value="advance">Advance</option><option value="hold">Hold</option><option value="reject">Reject</option>
                          </select>
                          {s.decided_by && <div className={`${styles.small} ${styles.dim}`}>decided by your team</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </Panel>

          <Panel>
            <div className={styles.stack}>
              <p className={styles.title}>Reviewers for this job</p>
              <p className={`${styles.small} ${styles.dim}`}>With reviewers named, only they (and the job owner) rate applicants.</p>
              <div className={styles.list}>
                {reviewers?.map((r) => (
                  <div key={r.id} className={styles.item}>
                    <span>{r.name || r.email}</span>
                    <Button variant="sm" onClick={() => run('rm', async () => { await hiringApi.removeReviewer(reqId, r.id); await refreshReviewers(); })}>Remove</Button>
                  </div>
                ))}
              </div>
              <div className={styles.row}>
                <select className={`${styles.select} ${styles.inline}`} value={reviewer} onChange={(e) => setReviewer(e.target.value)}>
                  <option value="">Choose a teammate…</option>
                  {team?.filter((m) => !reviewers?.some((r) => r.id === m.id)).map((m) => (
                    <option key={m.id} value={m.id}>{[m.first_name ?? m.firstName, m.last_name ?? m.lastName].filter(Boolean).join(' ') || m.email}</option>
                  ))}
                </select>
                <Button variant="sm" disabled={!reviewer || busy !== null}
                  onClick={() => run('add', async () => { await hiringApi.addReviewer(reqId, reviewer); setReviewer(''); await refreshReviewers(); })}>Add reviewer</Button>
              </div>
            </div>
          </Panel>
        </>
      )}
      {msg.ok && <p className={styles.ok}>{msg.ok}</p>}
      {msg.error && <p className={styles.error}>{msg.error}</p>}
    </div>
  );
}
