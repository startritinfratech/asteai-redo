'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import { RoleGate } from '@/components/RoleGate';
import { Button, Empty, Field, PageHeader, Panel, Tag } from '@/components/ui';
import { expertApi, when } from '@/features/parity/api';
import styles from '@/features/parity/parity.module.css';

const LANGUAGES = [
  ['en', 'English'], ['hi', 'Hindi'], ['ta', 'Tamil'], ['te', 'Telugu'], ['kn', 'Kannada'],
  ['ml', 'Malayalam'], ['mr', 'Marathi'], ['bn', 'Bengali'], ['gu', 'Gujarati'], ['pa', 'Punjabi'],
] as const;

const TAG = { completed: ['Completed', 'mint'], in_progress: ['In progress', 'amber'], abandoned: ['Not finished', 'grey'] } as const;

/** Expert vetting interviews (deeptech AIRecruitmentAgent): a voice interview on your profile. */
export default function VettingPage() {
  return <RoleGate roles={['Freelancer']} title="Expert Vetting Interview"><Vetting /></RoleGate>;
}

function Vetting() {
  const router = useRouter();
  const { data, error, isLoading } = useSWR('/expert-interviews', expertApi.list);
  const { data: certs } = useSWR('/expert-interviews/certificates', expertApi.certificates);
  const [language, setLanguage] = useState('en');
  const [busy, setBusy] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const start = async () => {
    setBusy(true);
    setStartError(null);
    try {
      const res = await expertApi.start(language);
      router.push(`/platform/vetting/${res.interview.id}`);
    } catch (e) {
      setStartError(errorMessage(e, 'Could not start the interview'));
      setBusy(false);
    }
  };

  return (
    <div className={styles.page}>
      <PageHeader eyebrow="Marketplace" title="Expert Vetting Interview"
        sub="A 15-minute AI voice interview on the skills in your profile. Your first one is free; a verified certificate is available after." />

      <Panel>
        <div className={styles.stack}>
          <p className={styles.title}>Take the interview</p>
          <p className={`${styles.small} ${styles.muted}`}>
            Use a quiet room with your camera and microphone on. It starts with a few short questions about how you work,
            then the interviewer asks about your skills. Questions come from your expert profile, so keep it up to date.
          </p>
          <div className={styles.row}>
            <Field label="Language">
              <select className={`${styles.select} ${styles.inline}`} value={language} onChange={(e) => setLanguage(e.target.value)}>
                {LANGUAGES.map(([code, label]) => <option key={code} value={code}>{label}</option>)}
              </select>
            </Field>
            <Button variant="primary" disabled={busy} onClick={start}>{busy ? 'Starting…' : 'Start interview'}</Button>
          </div>
          {startError && <p className={styles.error}>{startError}</p>}
        </div>
      </Panel>

      <div className={styles.stack}>
        <p className={styles.title}>Your interviews</p>
        {error && <Empty message={error.message} />}
        {isLoading && <Empty message="Loading…" />}
        {data?.length === 0 && <Empty message="No interviews yet." />}
        <div className={styles.list}>
          {data?.map((i) => {
            const [label, color] = TAG[i.status];
            return (
              <Link key={i.id} href={`/platform/vetting/${i.id}`} className={styles.item}>
                <div>
                  <div className={styles.itemTitle}>{i.skills.slice(0, 4).join(', ') || 'Vetting interview'}</div>
                  <div className={`${styles.small} ${styles.dim}`}>{when(i.started_at)} · {i.turn_count} answers</div>
                </div>
                <div className={styles.row}>
                  {i.certificate_unlocked && <Tag color="gold">Certificate</Tag>}
                  <Tag color={color}>{label}</Tag>
                </div>
              </Link>
            );
          })}
        </div>
      </div>

      {!!certs?.length && (
        <div className={styles.stack}>
          <p className={styles.title}>Certificates</p>
          <div className={styles.list}>
            {certs.map((c) => (
              <div key={c.id} className={styles.item}>
                <div>
                  <div className={styles.itemTitle}>{c.title ?? 'Expert certificate'}</div>
                  <div className={`${styles.small} ${styles.dim}`}>{when(c.started_at)}</div>
                </div>
                <div className={styles.row}>
                  <Button variant="sm" onClick={() => void navigator.clipboard?.writeText(c.verifyUrl)}>Copy share link</Button>
                  <Link className={styles.small} href={`/platform/vetting/${c.id}`}>Open</Link>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
