'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import { Button, Dialog, Field, Tag } from '@/components/ui';
import { applicantInterviewApi, hiringApi } from './api';
import styles from './parity.module.css';

const FIT_COLOR = { strong: 'mint', good: 'gold', partial: 'amber', weak: 'rose' } as const;

/** On a pipeline card: AI interview, AI screening and the reviewer's rating. */
export function EmployerAppActions({ appId, stage, onChange }: { appId: string; stage: string; onChange: () => void }) {
  const [dialog, setDialog] = useState<'interview' | 'review' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [requireDoc, setRequireDoc] = useState(false);
  const [days, setDays] = useState(7);
  const [rating, setRating] = useState(4);
  const [rec, setRec] = useState('yes');
  const [comment, setComment] = useState('');
  const { data: interviews, mutate: refreshInterviews } = useSWR(`/applications/${appId}/interviews`, () => applicantInterviewApi.forApplication(appId));
  const { data: screenings, mutate: refreshScreenings } = useSWR(`/applications/${appId}/screenings`, () =>
    import('@/lib/api').then(({ api }) => api.get<any[]>(`/applications/${appId}/screenings`)));
  const { data: reviews, mutate: refreshReviews } = useSWR(`/applications/${appId}/reviews`, () => hiringApi.reviews(appId));

  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    setError(null);
    try { await fn(); onChange(); } catch (e) { setError(errorMessage(e)); }
    setBusy(null);
  };

  const latest = interviews?.[0];
  const screening = screenings?.[0];
  const canSchedule = ['Screened', 'Interview', 'Shortlisted'].includes(stage)
    && !(latest && ['scheduled', 'in_progress'].includes(latest.status));

  return (
    <div className={styles.stack}>
      <div className={styles.row}>
        {latest && (
          <Tag color={latest.status === 'completed' ? 'mint' : latest.status === 'scheduled' || latest.status === 'in_progress' ? 'amber' : 'grey'}>
            AI interview: {latest.status.replace('_', ' ')}{latest.technicalScore !== null && latest.technicalScore !== undefined ? ` · ${latest.technicalScore}` : ''}
          </Tag>
        )}
        {screening && <Tag color={FIT_COLOR[screening.fit as keyof typeof FIT_COLOR] ?? 'grey'}>Screening {screening.score} · {screening.decision}</Tag>}
        {reviews?.averageRating !== null && reviews?.averageRating !== undefined && <Tag color="gold">★ {reviews.averageRating}</Tag>}
      </div>
      <div className={styles.row}>
        {canSchedule && <Button variant="sm" disabled={busy !== null} onClick={() => setDialog('interview')}>Schedule AI interview</Button>}
        <Button variant="sm" disabled={busy !== null}
          onClick={() => run('screen', async () => { await hiringApi.screen(appId); await refreshScreenings(); })}>
          {busy === 'screen' ? 'Screening…' : 'Screen with AI'}
        </Button>
        <Button variant="sm" disabled={busy !== null} onClick={() => setDialog('review')}>Rate</Button>
      </div>
      {screening?.summary && <p className={`${styles.small} ${styles.muted}`}>{screening.summary}</p>}
      {error && <p className={styles.error}>{error}</p>}

      <Dialog open={dialog === 'interview'} onOpenChange={(o) => setDialog(o ? 'interview' : null)} title="Schedule an AI interview"
        description="The candidate gets an email and takes a 20-minute AI voice interview about this job. You get scores and a report."
        footer={<Button variant="primary" disabled={busy !== null} onClick={() => run('schedule', async () => {
          await applicantInterviewApi.schedule(appId, { requireDocument: requireDoc, expiresInDays: days });
          setDialog(null);
          await refreshInterviews();
        })}>{busy === 'schedule' ? 'Scheduling…' : 'Send invitation'}</Button>}>
        <div className={styles.stack}>
          <label className={styles.row}>
            <input type="checkbox" checked={requireDoc} onChange={(e) => setRequireDoc(e.target.checked)} />
            <span className={styles.small}>Ask for an ID document check first</span>
          </label>
          <Field label="Days to take it">
            <input type="number" min={1} max={30} className={`${styles.input} ${styles.inline}`} value={days}
              onChange={(e) => setDays(Math.min(30, Math.max(1, Number(e.target.value) || 7)))} />
          </Field>
        </div>
      </Dialog>

      <Dialog open={dialog === 'review'} onOpenChange={(o) => setDialog(o ? 'review' : null)} title="Your review"
        footer={<Button variant="primary" disabled={busy !== null} onClick={() => run('review', async () => {
          await hiringApi.review(appId, { rating, recommendation: rec, comment });
          setDialog(null);
          await refreshReviews();
        })}>Save</Button>}>
        <div className={styles.stack}>
          <Field label="Rating (1–5)">
            <input type="number" min={1} max={5} className={`${styles.input} ${styles.inline}`} value={rating}
              onChange={(e) => setRating(Math.min(5, Math.max(1, Number(e.target.value) || 1)))} />
          </Field>
          <Field label="Recommendation">
            <select className={styles.select} value={rec} onChange={(e) => setRec(e.target.value)}>
              <option value="strong_yes">Strong yes</option><option value="yes">Yes</option>
              <option value="maybe">Maybe</option><option value="no">No</option>
            </select>
          </Field>
          <Field label="Comment">
            <textarea className={styles.textarea} maxLength={4000} value={comment} onChange={(e) => setComment(e.target.value)} />
          </Field>
          {reviews?.reviews.map((r) => (
            <p key={r.id} className={`${styles.small} ${styles.dim}`}>{r.reviewer_name}: ★{r.rating} · {r.recommendation}{r.comment ? ` — ${r.comment}` : ''}</p>
          ))}
        </div>
      </Dialog>
    </div>
  );
}

export function ExportCandidatesButton({ reqId }: { reqId: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button variant="sm" disabled={busy || !reqId} onClick={async () => {
      setBusy(true);
      try { await hiringApi.exportCandidates(reqId); } finally { setBusy(false); }
    }}>{busy ? 'Exporting…' : 'Export CSV'}</Button>
  );
}
