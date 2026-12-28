'use client';

import { useState, type FormEvent } from 'react';
import { api, ApiError, errorMessage } from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { Button, Field, PageHeader, Panel } from '@/components/ui';

/** Pages an employer can use before their company exists; everything else is about hiring. */
const WITHOUT_COMPANY = ['messages', 'rewards', 'verify', 'support', 'security', 'profile', 'privacy'];

export function needsCompany(user: { role: string; tenantId?: string | null }, pathname: string): boolean {
  if (user.role !== 'Employer' || user.tenantId) return false;
  return !WITHOUT_COMPANY.includes(pathname.split('/')[2] ?? '');
}

/** Shown in place of the hiring pages to an employer who signed up on their own. */
export function CompanySetup() {
  const refreshUser = useAuthStore((s) => s.refreshUser);
  const [name, setName] = useState('');
  const [industry, setIndustry] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      await api.post('/tenants', { name: name.trim(), industry: industry.trim() });
      await refreshUser();
    } catch (err) {
      // Already on a company (set up in another tab, say): load it instead of complaining.
      if (err instanceof ApiError && err.status === 409) await refreshUser();
      else setProblem(errorMessage(err, 'Could not create your company. Please try again.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px', maxWidth: '560px' }}>
      <PageHeader eyebrow="Welcome" title="Set up your company" sub="Job posts, applicants and your team belong to a company. Tell us about yours to start hiring." />
      <Panel>
        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <Field label="Company name"><input type="text" required minLength={2} maxLength={120} autoComplete="organization" value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Industry"><input type="text" required minLength={2} maxLength={80} placeholder="e.g. Healthcare" value={industry} onChange={(e) => setIndustry(e.target.value)} /></Field>
          {problem && <p role="alert" style={{ color: 'var(--rose)', fontSize: '0.85rem', margin: 0 }}>{problem}</p>}
          <Button type="submit" variant="mint" disabled={busy || name.trim().length < 2 || industry.trim().length < 2}>
            {busy ? 'Creating…' : 'Create company'}
          </Button>
        </form>
      </Panel>
    </div>
  );
}
