'use client';

import { useCallback, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import type { Connection } from '@/lib/interviews';
import { Button, Empty, Field, PageHeader, Panel, Tag } from '@/components/ui';
import { InterviewRoom } from '@/components/interview/InterviewRoom';
import { applicantInterviewApi, when } from '@/features/parity/api';
import styles from '@/features/parity/parity.module.css';

/** A candidate's AI interview for a job application (deeptech company interview). */
export default function TakeInterviewPage() {
  const { id } = useParams<{ id: string }>();
  const { data: iv, error, mutate } = useSWR(id ? `/application-interviews/${id}` : null, () => applicantInterviewApi.detail(id));
  const [connection, setConnection] = useState<Connection | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [dob, setDob] = useState('');

  const refreshConnection = useCallback(async () => (await applicantInterviewApi.start(id)).connection, [id]);
  const onFinished = useCallback(() => { setDone(true); void mutate(); }, [mutate]);

  if (error) return <Empty message={error.message ?? 'Interview not found'} />;
  if (!iv) return <Empty message="Loading…" />;

  const start = async () => {
    setBusy(true);
    setProblem(null);
    try { setConnection((await applicantInterviewApi.start(id)).connection); } catch (e) { setProblem(errorMessage(e)); }
    setBusy(false);
  };

  const verify = async () => {
    if (!file) return;
    setBusy(true);
    setProblem(null);
    try {
      const r = await applicantInterviewApi.verifyDocument(id, file, dob || undefined);
      if (!r.verified) setProblem('We could not match this document to your name and profile photo. Try a clearer photo of a government ID.');
      await mutate();
    } catch (e) { setProblem(errorMessage(e)); }
    setBusy(false);
  };

  const open = iv.status === 'scheduled' || iv.status === 'in_progress';
  const needsDoc = open && iv.requireDocument && !iv.documentVerified;

  return (
    <div className={styles.page}>
      <PageHeader eyebrow={iv.companyName ?? 'AI interview'} title={iv.jobTitle ?? 'Job interview'}
        sub={open ? `Take it before ${when(iv.expiresAt)}` : undefined}
        actions={<Tag color={iv.status === 'completed' ? 'mint' : open ? 'amber' : 'grey'}>{iv.status.replace('_', ' ')}</Tag>} />
      <div className={styles.stage}>
        {connection && !done && (
          <InterviewRoom interviewId={iv.id} connection={connection} refreshConnection={refreshConnection} onFinished={onFinished} />
        )}
        {(done || iv.status === 'completed') && (
          <Empty message="Thank you. Your interview is complete and has been sent to the company. They will be in touch about next steps." />
        )}
        {!open && iv.status !== 'completed' && <Empty message={`This interview is ${iv.status}.`} />}

        {open && !connection && !done && needsDoc && (
          <Panel>
            <div className={styles.stack}>
              <p className={styles.title}>Verify your identity</p>
              <p className={`${styles.small} ${styles.muted}`}>
                The company asked for an ID check. Upload a photo or PDF of a government ID (Aadhaar, PAN, passport, driving
                licence). We check the name and match the face to your profile photo; the document itself is not stored.
              </p>
              <Field label="ID document (JPEG, PNG or PDF, up to 8 MB)">
                <input type="file" accept="image/jpeg,image/png,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              </Field>
              <Field label="Date of birth (optional)">
                <input type="date" className={`${styles.input} ${styles.inline}`} value={dob} onChange={(e) => setDob(e.target.value)} />
              </Field>
              <div className={styles.row}>
                <Button variant="primary" disabled={!file || busy} onClick={verify}>{busy ? 'Checking…' : 'Verify'}</Button>
              </div>
            </div>
          </Panel>
        )}

        {open && !connection && !done && !needsDoc && (
          <Panel>
            <div className={styles.stack}>
              <p className={styles.title}>Before you start</p>
              <ul className={`${styles.small} ${styles.muted}`}>
                <li>It takes about 20 minutes: a few short questions about how you work, then questions about the job.</li>
                <li>Sit somewhere quiet, with your face visible to the camera. Only you should be in view.</li>
                <li>Answer out loud. You can take the interview once.</li>
              </ul>
              <div className={styles.row}>
                <Button variant="primary" disabled={busy} onClick={start}>{busy ? 'Connecting…' : 'Start the interview'}</Button>
              </div>
            </div>
          </Panel>
        )}
        {problem && <p className={styles.error}>{problem}</p>}
        <Link href="/platform/applications" className={styles.small}>← My applications</Link>
      </div>
    </div>
  );
}
