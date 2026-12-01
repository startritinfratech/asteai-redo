'use client';

import { useCallback, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import useSWR from 'swr';
import { useAuthStore } from '@/store/auth';
import { Empty, KPI, PageHeader, Panel, Tag } from '@/components/ui';
import { InterviewRoom } from '@/components/interview/InterviewRoom';
import { toNumber } from '@/lib/interviews';
import { expertApi, when } from '@/features/parity/api';
import { CertificatePaywall } from '@/features/parity/CertificatePaywall';
import styles from '@/features/parity/parity.module.css';

export default function VettingInterviewPage() {
  const { id } = useParams<{ id: string }>();
  const readOnly = useAuthStore((s) => s.user?.role === 'Admin');
  const [waiting, setWaiting] = useState(false);
  const { data: i, error, mutate } = useSWR(id ? `/expert-interviews/${id}` : null, () => expertApi.detail(id), {
    refreshInterval: (d) => (d?.status === 'in_progress' && waiting ? 3000 : 0),
  });
  const { data: connection, error: connError } = useSWR(
    !readOnly && i?.status === 'in_progress' && !waiting ? `/expert-interviews/${id}/session` : null,
    () => expertApi.session(id),
    { revalidateOnFocus: false, revalidateIfStale: false },
  );
  const refreshConnection = useCallback(() => expertApi.session(id), [id]);
  const onFinished = useCallback(() => { setWaiting(true); void mutate(); }, [mutate]);

  if (error) return <Empty message={error.message ?? 'Interview not found'} />;
  if (!i) return <Empty message="Loading…" />;

  const title = i.skills.slice(0, 4).join(', ') || 'Vetting interview';
  if (i.status === 'in_progress') {
    return (
      <div className={styles.page}>
        <PageHeader eyebrow="Expert vetting" title={title} />
        <div className={styles.stage}>
          {readOnly && <Empty message="The expert is still taking this interview." />}
          {!readOnly && waiting && <Empty message="Preparing your results… this usually takes under a minute." />}
          {!readOnly && !waiting && connError && <Empty message={connError.message ?? 'Could not reach the interviewer'} />}
          {!readOnly && !waiting && connection && (
            <InterviewRoom interviewId={i.id} connection={connection} refreshConnection={refreshConnection} onFinished={onFinished} />
          )}
        </div>
      </div>
    );
  }

  const p1 = i.part_one;
  return (
    <div className={styles.page}>
      <PageHeader eyebrow="Expert vetting" title={title}
        sub={`${when(i.started_at)} · ${i.turn_count} answers`}
        actions={<Tag color={i.status === 'completed' ? 'mint' : 'grey'}>{i.status === 'completed' ? 'Completed' : 'Not finished'}</Tag>} />
      <div className={styles.stage}>
        {i.status === 'abandoned' && <Empty message="This interview was not finished, so there is no result. You can take a new one." />}
        {i.status === 'completed' && (
          <>
            <div className={styles.kpis}>
              <KPI value={toNumber(p1?.eq_score) ?? '—'} label="EQ" />
              <KPI value={toNumber(p1?.resilience_score) ?? '—'} label="Resilience" />
              <KPI value={toNumber(p1?.grit_score) ?? '—'} label="Grit" />
            </div>
            <CertificatePaywall interviewId={i.id} status={i.certificate} onChange={() => void mutate()} />
            <Panel>
              <p className={styles.title}>Transcript</p>
              <div className={styles.list}>
                {i.conversation.map((t, n) => (
                  <div key={n} className={styles.small}>
                    <b>{t.role === 'assistant' ? 'Interviewer' : 'You'}:</b> {t.content?.map((c) => c.text).join(' ')}
                  </div>
                ))}
              </div>
            </Panel>
          </>
        )}
        <Link href={readOnly ? '/platform/admin/expert-interviews' : '/platform/vetting'} className={styles.small}>← Back</Link>
      </div>
    </div>
  );
}
