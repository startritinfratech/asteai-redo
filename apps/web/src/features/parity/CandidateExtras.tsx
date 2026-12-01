'use client';

import { useState } from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import { Button, Dialog, Tag } from '@/components/ui';
import { applicantInterviewApi, hiringApi, when } from './api';
import styles from './parity.module.css';

/** The candidate's AI interviews from companies (deeptech company interviews). */
export function MyInterviews() {
  const { data } = useSWR('/application-interviews/mine', applicantInterviewApi.mine);
  const open = (data ?? []).filter((i) => i.status === 'scheduled' || i.status === 'in_progress');
  if (!open.length) return null;
  return (
    <div className={styles.list}>
      {open.map((i) => (
        <Link key={i.id} href={`/platform/interviews/take/${i.id}`} className={styles.item}>
          <div>
            <div className={styles.itemTitle}>AI interview: {i.jobTitle}</div>
            <div className={`${styles.small} ${styles.dim}`}>{i.companyName} · take it before {when(i.expiresAt)}</div>
          </div>
          <Tag color="amber">Start</Tag>
        </Link>
      ))}
    </div>
  );
}

/** Per application: answer the job's screening questions, or respond to an offer. */
export function ApplicationActions({ appId, stage }: { appId: string; stage: string }) {
  const [openQ, setOpenQ] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const { data: screening, mutate } = useSWR(stage === 'Applied' ? `/applications/${appId}/screening-questions` : null,
    () => hiringApi.screeningQuestions(appId));
  const [answers, setAnswers] = useState<Record<number, string>>({});

  const respond = async (response: 'accept' | 'decline') => {
    setBusy(true);
    setError(null);
    try { await hiringApi.respondToOffer(appId, response); setDone(response === 'accept' ? 'Offer accepted' : 'Offer declined'); } catch (e) { setError(errorMessage(e)); }
    setBusy(false);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      await hiringApi.answerScreening(appId, Object.entries(answers).map(([q, answer]) => ({ question: Number(q), answer })));
      setOpenQ(false);
      await mutate();
    } catch (e) { setError(errorMessage(e)); }
    setBusy(false);
  };

  if (done) return <span className={styles.ok}>{done}</span>;
  return (
    <>
      {stage === 'Offer' && (
        <div className={styles.row}>
          <Button variant={['mint', 'sm']} disabled={busy} onClick={() => respond('accept')}>Accept offer</Button>
          <Button variant="sm" disabled={busy} onClick={() => respond('decline')}>Decline</Button>
        </div>
      )}
      {screening && screening.questions.length > 0 && !screening.answeredAt && (
        <Button variant="sm" onClick={() => setOpenQ(true)}>Answer screening questions</Button>
      )}
      {error && <span className={styles.error}>{error}</span>}
      <Dialog open={openQ} onOpenChange={setOpenQ} title="Screening questions"
        description="The company asks these before reviewing applications. You can answer once."
        footer={<Button variant="primary" disabled={busy} onClick={submit}>{busy ? 'Sending…' : 'Submit answers'}</Button>}>
        <div className={styles.stack}>
          {screening?.questions.map((q) => (
            <label key={q.index} className={styles.stack}>
              <span className={styles.small}>{q.question}</span>
              {q.type === 'yes_no' ? (
                <select className={styles.select} value={answers[q.index] ?? ''} onChange={(e) => setAnswers({ ...answers, [q.index]: e.target.value })}>
                  <option value="">Choose…</option><option value="Yes">Yes</option><option value="No">No</option>
                </select>
              ) : q.type === 'multiple_choice' ? (
                <select className={styles.select} value={answers[q.index] ?? ''} onChange={(e) => setAnswers({ ...answers, [q.index]: e.target.value })}>
                  <option value="">Choose…</option>
                  {q.options.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : (
                <input className={styles.input} type={q.type === 'number' ? 'number' : 'text'} maxLength={2000}
                  value={answers[q.index] ?? ''} onChange={(e) => setAnswers({ ...answers, [q.index]: e.target.value })} />
              )}
            </label>
          ))}
        </div>
      </Dialog>
    </>
  );
}
