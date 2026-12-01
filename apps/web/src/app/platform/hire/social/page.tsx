'use client';

import { Suspense, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import { fetchAllRequisitions } from '@/lib/requisitions';
import { Button, Empty, Field, PageHeader, Panel, Tag } from '@/components/ui';
import { hiringApi, when } from '@/features/parity/api';
import styles from '@/features/parity/parity.module.css';

const LABEL: Record<string, string> = { linkedin: 'LinkedIn', facebook: 'Facebook page', twitter: 'X (Twitter)' };

/** deeptech hire/social: connect company accounts and post open jobs to them. */
export default function SocialPage() {
  return <Suspense><Social /></Suspense>;
}

function Social() {
  const params = useSearchParams();
  const { data: platforms } = useSWR('/hire/social/platforms', hiringApi.platforms);
  const { data: accounts, mutate: refreshAccounts } = useSWR('/hire/social/accounts', hiringApi.accounts);
  const { data: reqs } = useSWR('/requisitions?all', fetchAllRequisitions);
  const [reqId, setReqId] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(params.get('error'));
  const job = reqId || reqs?.[0]?.id || '';
  const { data: shares, mutate: refreshShares } = useSWR(job ? `/requisitions/${job}/shares` : null, () => hiringApi.shares(job));

  const connect = async (platform: string) => {
    setError(null);
    try { window.location.href = (await hiringApi.connect(platform)).url; } catch (e) { setError(errorMessage(e)); }
  };

  const share = async () => {
    setBusy(true);
    setError(null);
    try { await hiringApi.share(job, chosen, message || undefined); await refreshShares(); } catch (e) { setError(errorMessage(e)); }
    setBusy(false);
  };

  return (
    <div className={styles.page}>
      <PageHeader eyebrow="Hire & ATS" title="Social Job Posting" sub="Connect your company's accounts and post approved public jobs to them." />
      {params.get('connected') && <p className={styles.ok}>{LABEL[params.get('connected')!] ?? 'Account'} connected.</p>}

      <Panel>
        <div className={styles.stack}>
          <p className={styles.title}>Connected accounts</p>
          {accounts?.length === 0 && <p className={`${styles.small} ${styles.dim}`}>None yet.</p>}
          <div className={styles.list}>
            {accounts?.map((a) => (
              <div key={a.id} className={styles.item}>
                <span><Tag color="gold">{LABEL[a.platform] ?? a.platform}</Tag> {a.display_name}</span>
                <Button variant="sm" onClick={async () => { await hiringApi.disconnect(a.id); await refreshAccounts(); }}>Disconnect</Button>
              </div>
            ))}
          </div>
          <div className={styles.row}>
            {platforms?.map((p) => (
              <Button key={p.platform} variant="sm" disabled={!p.available} onClick={() => connect(p.platform)}>
                Connect {LABEL[p.platform] ?? p.platform}{p.available ? '' : ' (not set up)'}
              </Button>
            ))}
          </div>
        </div>
      </Panel>

      <Panel>
        <div className={styles.stack}>
          <p className={styles.title}>Post a job</p>
          {!reqs?.length ? <Empty message="No requisitions yet." /> : (
            <>
              <Field label="Job">
                <select className={styles.select} value={job} onChange={(e) => setReqId(e.target.value)}>
                  {reqs.map((r) => <option key={r.id} value={r.id}>{r.title}</option>)}
                </select>
              </Field>
              <div className={styles.row}>
                {accounts?.map((a) => (
                  <label key={a.id} className={styles.row}>
                    <input type="checkbox" checked={chosen.includes(a.id)}
                      onChange={(e) => setChosen(e.target.checked ? [...chosen, a.id] : chosen.filter((x) => x !== a.id))} />
                    <span className={styles.small}>{a.display_name}</span>
                  </label>
                ))}
              </div>
              <Field label="Message (optional)">
                <textarea className={styles.textarea} maxLength={1200} value={message} onChange={(e) => setMessage(e.target.value)}
                  placeholder="We're hiring… A link to the job is added for you." />
              </Field>
              <div className={styles.row}>
                <Button variant="primary" disabled={busy || !chosen.length} onClick={share}>{busy ? 'Posting…' : 'Post'}</Button>
              </div>
            </>
          )}
          {!!shares?.length && (
            <div className={styles.list}>
              {shares.map((s) => (
                <div key={s.id} className={styles.item}>
                  <span className={styles.small}>{LABEL[s.platform] ?? s.platform} · {s.account ?? ''} · {when(s.created_at)}</span>
                  {s.status === 'posted'
                    ? (s.post_url ? <a className={styles.small} href={s.post_url} target="_blank" rel="noreferrer">View post</a> : <Tag color="mint">Posted</Tag>)
                    : <span className={styles.error}>{s.error ?? 'Failed'}</span>}
                </div>
              ))}
            </div>
          )}
          {error && <p className={styles.error}>{error}</p>}
        </div>
      </Panel>
    </div>
  );
}
