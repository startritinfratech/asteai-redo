'use client';

import { useState } from 'react';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import { Button, Empty, Field, PageHeader, Panel, Tag } from '@/components/ui';
import { growthApi } from '@/features/parity/api';
import styles from '@/features/parity/parity.module.css';

const STATUS = { pending: ['Being checked', 'amber'], verified: ['Verified', 'mint'], rejected: ['Not verified', 'rose'] } as const;

/** deeptech education verification: add degrees with a certificate; AsteAI verifies them. */
export default function EducationPage() {
  const { data, error, mutate } = useSWR('/education', growthApi.education);
  const [form, setForm] = useState({ institution: '', degree: '', fieldOfStudy: '', startYear: '', endYear: '' });
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const add = async () => {
    setBusy(true);
    setProblem(null);
    try {
      let certificateUploadId: string | undefined;
      if (file) {
        const ticket = await growthApi.educationUploadUrl(file.type, file.size);
        const put = await fetch(ticket.url, { method: 'PUT', headers: ticket.headers, body: file });
        if (!put.ok) throw new Error('The certificate upload failed');
        certificateUploadId = ticket.uploadId;
      }
      await growthApi.addEducation({
        institution: form.institution, degree: form.degree, fieldOfStudy: form.fieldOfStudy || undefined,
        startYear: form.startYear ? Number(form.startYear) : undefined, endYear: form.endYear ? Number(form.endYear) : undefined,
        certificateUploadId,
      });
      setForm({ institution: '', degree: '', fieldOfStudy: '', startYear: '', endYear: '' });
      setFile(null);
      await mutate();
    } catch (e) { setProblem(errorMessage(e)); }
    setBusy(false);
  };

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  return (
    <div className={styles.page}>
      <PageHeader eyebrow="Account" title="Education" sub="Add your degrees with a certificate. Verified education shows on your profile and passport." />
      <Panel>
        <div className={styles.stack}>
          <div className={styles.grid}>
            <Field label="Institution"><input className={styles.input} maxLength={200} value={form.institution} onChange={set('institution')} /></Field>
            <Field label="Degree"><input className={styles.input} maxLength={120} value={form.degree} onChange={set('degree')} /></Field>
            <Field label="Field of study"><input className={styles.input} maxLength={120} value={form.fieldOfStudy} onChange={set('fieldOfStudy')} /></Field>
            <Field label="Start year"><input className={styles.input} type="number" min={1950} max={2100} value={form.startYear} onChange={set('startYear')} /></Field>
            <Field label="End year"><input className={styles.input} type="number" min={1950} max={2100} value={form.endYear} onChange={set('endYear')} /></Field>
            <Field label="Certificate (PDF, JPEG or PNG, up to 5 MB)">
              <input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </Field>
          </div>
          <div className={styles.row}>
            <Button variant="primary" disabled={busy || !form.institution.trim() || !form.degree.trim()} onClick={add}>{busy ? 'Saving…' : 'Add'}</Button>
          </div>
          {problem && <p className={styles.error}>{problem}</p>}
        </div>
      </Panel>
      {error && <Empty message={error.message} />}
      {data?.length === 0 && <Empty message="No education added yet." />}
      <div className={styles.list}>
        {data?.map((e) => {
          const [label, color] = STATUS[e.status as keyof typeof STATUS] ?? ['', 'grey'];
          return (
            <div key={e.id} className={styles.item}>
              <div>
                <div className={styles.itemTitle}>{e.degree}{e.field_of_study ? `, ${e.field_of_study}` : ''}</div>
                <div className={`${styles.small} ${styles.dim}`}>{e.institution} {e.start_year || e.end_year ? `· ${e.start_year ?? ''}–${e.end_year ?? ''}` : ''}</div>
                {e.review_note && <div className={`${styles.small} ${styles.muted}`}>{e.review_note}</div>}
              </div>
              <div className={styles.row}>
                <Tag color={color}>{label}</Tag>
                {e.status !== 'verified' && (
                  <Button variant="sm" onClick={async () => { await growthApi.removeEducation(e.id); await mutate(); }}>Remove</Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
