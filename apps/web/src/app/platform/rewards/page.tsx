'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import { Button, Field, PageHeader, Panel, Tag } from '@/components/ui';
import { growthApi } from '@/features/parity/api';
import styles from '@/features/parity/parity.module.css';

/** deeptech daily check-in and referrals, paid in AI credits. */
export default function RewardsPage() {
  const { data: checkin, mutate: refreshCheckin } = useSWR('/checkin/status', growthApi.checkinStatus);
  const { data: ref, mutate: refreshRef } = useSWR('/referrals/me', growthApi.referrals);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState<{ ok?: string; error?: string }>({});

  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setMsg({});
    try { setMsg({ ok: await fn() }); } catch (e) { setMsg({ error: errorMessage(e) }); }
    setBusy(false);
  };

  return (
    <div className={styles.page}>
      <PageHeader eyebrow="Account" title="Rewards" sub="Free AI credits for checking in every day and for inviting people you know." />

      <Panel>
        <div className={styles.stack}>
          <div className={styles.between}>
            <p className={styles.title}>Daily check-in</p>
            <Button variant="primary" disabled={busy || !checkin || checkin.checkedInToday}
              onClick={() => run(async () => {
                const r = await growthApi.checkin();
                await refreshCheckin();
                return `Day ${r.day}: +${r.creditsAwarded} credits`;
              })}>
              {checkin?.checkedInToday ? 'Checked in today' : `Check in (+${checkin?.nextReward ?? '…'})`}
            </Button>
          </div>
          {checkin?.streakBroken && <p className={`${styles.small} ${styles.dim}`}>You missed a day, so your streak starts again.</p>}
          <div className={styles.days}>
            {(checkin?.rewards ?? []).map((r, i) => {
              const day = i + 1;
              const done = checkin ? (checkin.checkedInToday ? day <= checkin.day : day < checkin.day) : false;
              const next = checkin && !checkin.checkedInToday && day === checkin.day;
              return (
                <div key={day} className={`${styles.day} ${done ? styles.dayDone : ''} ${next ? styles.dayNext : ''}`}>
                  <div>Day {day}</div><b>+{r}</b>
                </div>
              );
            })}
          </div>
          <p className={`${styles.small} ${styles.dim}`}>Check-in credits last 30 days.</p>
        </div>
      </Panel>

      <Panel>
        <div className={styles.stack}>
          <p className={styles.title}>Invite people</p>
          {ref && (
            <>
              <p className={`${styles.small} ${styles.muted}`}>
                You get {ref.bonusCredits} credits for each person who signs up with your code (up to {ref.maxRewarded}; {ref.rewarded} so far).
              </p>
              <div className={styles.row}>
                <Tag color="gold">{ref.code}</Tag>
                <input className={styles.input} readOnly value={ref.link} onFocus={(e) => e.target.select()} />
                <Button variant="sm" onClick={() => void navigator.clipboard?.writeText(ref.link)}>Copy link</Button>
              </div>
              {ref.referrals.length > 0 && (
                <div className={styles.list}>
                  {ref.referrals.map((r, i) => (
                    <div key={i} className={styles.item}>
                      <span>{r.name}</span>
                      <Tag color={r.status === 'granted' ? 'mint' : 'grey'}>{r.status === 'granted' ? `+${r.credits}` : 'over the limit'}</Tag>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
          <div className={styles.row}>
            <Field label="Were you invited? Enter their code">
              <input className={`${styles.input} ${styles.inline}`} value={code} maxLength={20} onChange={(e) => setCode(e.target.value.toUpperCase())} />
            </Field>
            <Button variant="sm" disabled={busy || !code.trim()}
              onClick={() => run(async () => { await growthApi.claimReferral(code); setCode(''); await refreshRef(); return 'Thanks! Your friend gets their credits.'; })}>
              Use code
            </Button>
          </div>
        </div>
      </Panel>
      {msg.ok && <p className={styles.ok}>{msg.ok}</p>}
      {msg.error && <p className={styles.error}>{msg.error}</p>}
    </div>
  );
}
