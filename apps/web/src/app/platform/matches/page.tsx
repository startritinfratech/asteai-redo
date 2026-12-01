'use client';

import useSWR from 'swr';
import { useAuthStore } from '@/store/auth';
import { Button, Empty, PageHeader, Tag } from '@/components/ui';
import { growthApi, when } from '@/features/parity/api';
import styles from '@/features/parity/parity.module.css';

/** deeptech external matches: jobs (for experts) and people (for buyers) found off-platform. */
export default function MatchesPage() {
  const role = useAuthStore((s) => s.user?.role);
  const { data, error, mutate } = useSWR('/matches/external', growthApi.matches);

  return (
    <div className={styles.page}>
      <PageHeader eyebrow="Marketplace" title={role === 'Buyer' ? 'Suggested experts' : 'Suggested opportunities'}
        sub="Found for you on other sites, ranked by how well they match your profile. Open one to apply or reach out there."
        actions={<Button variant="sm" onClick={async () => { await growthApi.optOut(true); await mutate(); }}>Stop suggestions</Button>} />
      {error && <Empty message={error.message} />}
      {data?.length === 0 && <Empty message="Nothing new right now. New matches appear here as they are found." />}
      <div className={styles.list}>
        {data?.map((m) => (
          <div key={m.id} className={styles.item}>
            <div>
              <a className={styles.itemTitle} href={m.source_url} target="_blank" rel="noreferrer noopener"
                onClick={() => void growthApi.seenMatch(m.id)}>{m.title}</a>
              <div className={`${styles.small} ${styles.dim}`}>
                {[m.organisation, m.location, m.source].filter(Boolean).join(' · ')} · found {when(m.found_at)}
              </div>
              {m.summary && <p className={`${styles.small} ${styles.muted}`}>{m.summary}</p>}
            </div>
            <div className={styles.row}>
              <Tag color={Number(m.score) >= 0.8 ? 'mint' : 'gold'}>{Math.round(Number(m.score) * 100)}% match</Tag>
              {m.status === 'new' && <Tag color="amber">New</Tag>}
              <Button variant="sm" onClick={async () => { await growthApi.dismissMatch(m.id); await mutate(); }}>Dismiss</Button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
