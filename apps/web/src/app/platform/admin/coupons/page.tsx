'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import { Button, Empty, Field, PageHeader, Panel, Tag } from '@/components/ui';
import { adminApi, when } from '@/features/parity/api';
import styles from '@/features/parity/parity.module.css';

/** Coupons for certificates and credit packs (deeptech coupon codes, e.g. FIRSTCERT90). */
export default function AdminCouponsPage() {
  const { data, error, mutate } = useSWR('/admin/coupons', adminApi.coupons);
  const [form, setForm] = useState({ code: '', description: '', percentOff: '10', appliesTo: 'credit_pack', first: false, max: '', until: '' });
  const [problem, setProblem] = useState<string | null>(null);

  const create = async () => {
    setProblem(null);
    try {
      await adminApi.createCoupon({
        code: form.code, description: form.description, percentOff: Number(form.percentOff), appliesTo: [form.appliesTo],
        firstPurchaseOnly: form.first, maxRedemptions: form.max ? Number(form.max) : undefined,
        validUntil: form.until ? new Date(form.until).toISOString() : undefined,
      });
      setForm({ ...form, code: '', description: '' });
      await mutate();
    } catch (e) { setProblem(errorMessage(e)); }
  };

  return (
    <div className={styles.page}>
      <PageHeader eyebrow="Master Control" title="Coupons" sub="Discount codes for expert certificates and credit packs." />
      <Panel>
        <div className={styles.stack}>
          <div className={styles.grid}>
            <Field label="Code"><input className={styles.input} maxLength={40} value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value.toUpperCase() })} /></Field>
            <Field label="Description"><input className={styles.input} maxLength={200} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
            <Field label="Percent off"><input className={styles.input} type="number" min={1} max={100} value={form.percentOff} onChange={(e) => setForm({ ...form, percentOff: e.target.value })} /></Field>
            <Field label="For">
              <select className={styles.select} value={form.appliesTo} onChange={(e) => setForm({ ...form, appliesTo: e.target.value })}>
                <option value="credit_pack">Credit packs</option><option value="certificate">Expert certificates</option>
              </select>
            </Field>
            <Field label="Max uses (blank: unlimited)"><input className={styles.input} type="number" min={1} value={form.max} onChange={(e) => setForm({ ...form, max: e.target.value })} /></Field>
            <Field label="Valid until"><input className={styles.input} type="date" value={form.until} onChange={(e) => setForm({ ...form, until: e.target.value })} /></Field>
          </div>
          <label className={styles.row}><input type="checkbox" checked={form.first} onChange={(e) => setForm({ ...form, first: e.target.checked })} /><span className={styles.small}>First purchase only</span></label>
          <div className={styles.row}><Button variant="primary" disabled={form.code.length < 3} onClick={create}>Create coupon</Button></div>
          {problem && <p className={styles.error}>{problem}</p>}
        </div>
      </Panel>
      {error && <Empty message={error.message} />}
      {!!data?.length && (
        <Panel>
          <table className={styles.table}>
            <thead><tr><th>Code</th><th>Discount</th><th>For</th><th className={styles.num}>Used</th><th>Valid until</th><th /></tr></thead>
            <tbody>
              {data.map((c) => (
                <tr key={c.code}>
                  <td><b>{c.code}</b><div className={`${styles.small} ${styles.dim}`}>{c.description}{c.first_purchase_only ? ' · first purchase' : ''}</div></td>
                  <td>{c.percent_off ? `${c.percent_off}%` : `₹${Number(c.amount_off_minor) / 100}`}</td>
                  <td className={styles.small}>{(c.applies_to ?? []).join(', ')}</td>
                  <td className={styles.num}>{c.redemptions}{c.max_redemptions ? ` / ${c.max_redemptions}` : ''}</td>
                  <td className={styles.small}>{c.valid_until ? when(c.valid_until) : '—'}</td>
                  <td>
                    <Button variant="sm" onClick={async () => { await adminApi.setCouponActive(c.code, !c.active); await mutate(); }}>
                      {c.active ? 'Turn off' : 'Turn on'}
                    </Button>
                    {!c.active && <Tag color="grey">Off</Tag>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
    </div>
  );
}
