'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import { Button, Empty, PageHeader, Panel, Tabs } from '@/components/ui';
import { adminApi, when } from '@/features/parity/api';
import styles from '@/features/parity/parity.module.css';

type Tab = 'llm' | 'leaders' | 'enterprise';

/** deeptech admin LLM token counts, leaderboards and the enterprise overview. */
export default function AdminInsightsPage() {
  const [tab, setTab] = useState<Tab>('llm');
  return (
    <div className={styles.page}>
      <PageHeader eyebrow="Master Control" title="Insights" sub="AI usage, leaderboards and the companies hiring on AsteAI." />
      <Tabs label="Insights" value={tab} onChange={setTab} items={[
        { id: 'llm', label: 'LLM tokens', panel: <LlmUsage /> },
        { id: 'leaders', label: 'Leaderboards', panel: <Leaderboards /> },
        { id: 'enterprise', label: 'Enterprise', panel: <Enterprise /> },
      ]} />
    </div>
  );
}

function LlmUsage() {
  const [days, setDays] = useState(30);
  const { data, error } = useSWR(['/admin/llm-usage', days], () => adminApi.llmUsage(days));
  const n = (v: unknown) => Number(v ?? 0).toLocaleString('en-IN');
  return (
    <div className={styles.stack}>
      <select className={`${styles.select} ${styles.inline}`} value={days} onChange={(e) => setDays(Number(e.target.value))}>
        {[1, 7, 30, 90].map((d) => <option key={d} value={d}>Last {d} day{d > 1 ? 's' : ''}</option>)}
      </select>
      {error && <Empty message={error.message} />}
      <p className={`${styles.small} ${styles.dim}`}>Claude calls made by this API. deeptech_ai&apos;s own model use is not counted here.</p>
      <Panel>
        <table className={styles.table}>
          <thead><tr><th>Feature</th><th>Model</th><th className={styles.num}>Calls</th><th className={styles.num}>Input</th><th className={styles.num}>Output</th></tr></thead>
          <tbody>
            {data?.totals.map((t) => (
              <tr key={`${t.feature}-${t.model}`}><td>{t.feature}</td><td className={styles.small}>{t.model}</td>
                <td className={styles.num}>{n(t.calls)}</td><td className={styles.num}>{n(t.input_tokens)}</td><td className={styles.num}>{n(t.output_tokens)}</td></tr>
            ))}
          </tbody>
        </table>
        {data?.totals.length === 0 && <Empty message="No AI calls in this period." />}
      </Panel>
    </div>
  );
}

function Leaderboards() {
  const { data, error } = useSWR('/admin/leaderboards', adminApi.leaderboards);
  if (error) return <Empty message={error.message} />;
  if (!data) return <Empty message="Loading…" />;
  const board = (title: string, rows: any[], value: (r: any) => string) => (
    <Panel>
      <p className={styles.title}>{title}</p>
      {rows.length === 0 ? <p className={`${styles.small} ${styles.dim}`}>Nobody yet.</p> : (
        <ol className={styles.small}>{rows.map((r) => <li key={r.id}>{r.name || '—'} <span className={styles.dim}>· {value(r)}</span></li>)}</ol>
      )}
    </Panel>
  );
  const inr = (v: unknown) => `₹${Number(v ?? 0).toLocaleString('en-IN')}`;
  return (
    <div className={styles.grid}>
      {board('Top rated experts', data.topRated, (r) => `★${r.rating} (${r.review_count})`)}
      {board('Top earners', data.topEarners, (r) => `${inr(r.earned)} · ${r.contracts} contracts`)}
      {board('Best vetting scores', data.topInterviewScores, (r) => `${r.score}`)}
      {board('Top buyers', data.topBuyers, (r) => inr(r.spent))}
    </div>
  );
}

function Enterprise() {
  const { data, error, mutate } = useSWR('/admin/enterprise/companies', adminApi.companies);
  const [open, setOpen] = useState<string | null>(null);
  const { data: company } = useSWR(open ? `/admin/enterprise/companies/${open}` : null, () => adminApi.company(open!));
  const [problem, setProblem] = useState<string | null>(null);
  if (error) return <Empty message={error.message} />;
  return (
    <div className={styles.stack}>
      <Panel>
        <table className={styles.table}>
          <thead><tr><th>Company</th><th>Plan</th><th className={styles.num}>Members</th><th className={styles.num}>Jobs (open)</th>
            <th className={styles.num}>Applications</th><th className={styles.num}>AI interviews</th><th className={styles.num}>Credits</th><th /></tr></thead>
          <tbody>
            {data?.map((c) => (
              <tr key={c.id}>
                <td><button type="button" className={styles.itemTitle} style={{ background: 'none', border: 0, padding: 0, color: 'inherit', cursor: 'pointer' }}
                  onClick={() => setOpen(open === c.id ? null : c.id)}>{c.name}</button><div className={`${styles.small} ${styles.dim}`}>{c.industry} · since {when(c.created_at)}</div></td>
                <td>{c.plan}</td><td className={styles.num}>{c.members}</td><td className={styles.num}>{c.jobs} ({c.open_jobs})</td>
                <td className={styles.num}>{c.applications}</td><td className={styles.num}>{c.ai_interviews}</td><td className={styles.num}>{c.credits}</td>
                <td><Button variant="sm" onClick={async () => {
                  const amount = Number(window.prompt(`Credits to add to ${c.name}:`) ?? '');
                  if (!Number.isInteger(amount) || amount <= 0) return;
                  setProblem(null);
                  try { await adminApi.grantTenantCredits(c.id, amount); await mutate(); } catch (e) { setProblem(errorMessage(e)); }
                }}>Add credits</Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>
      {problem && <p className={styles.error}>{problem}</p>}
      {company && (
        <Panel>
          <p className={styles.title}>{company.company.name}</p>
          <p className={styles.small}>Pipeline: {Object.entries(company.pipeline).map(([k, v]) => `${k} ${v}`).join(' · ') || 'no applications'}</p>
          <div className={styles.list}>
            {company.jobs.map((j: any) => (
              <div key={j.id} className={styles.item}><span>{j.title}</span><span className={styles.small}>{j.status} · {j.approval_status} · {j.applications} applications</span></div>
            ))}
          </div>
        </Panel>
      )}
    </div>
  );
}
