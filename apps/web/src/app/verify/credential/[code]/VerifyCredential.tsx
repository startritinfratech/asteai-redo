'use client';

/** Public: the API's check of one credential code, plus the signature checked in this browser. */
import Link from 'next/link';
import { useParams } from 'next/navigation';
import useSWR from 'swr';
import { careerApi } from '@/features/career/api';
import { verificationMessage } from '@/features/career/format';
import { verifyProofLocally } from '@/features/career/verifyProof';
import styles from '../../certificate/[id]/verify.module.css';

const KIND_LABEL = { passport_snapshot: 'Passport snapshot', challenge: 'Code challenge', interview: 'AI interview' } as const;

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : typeof v === 'number' ? String(v) : null);
const day = (v: unknown): string | null => {
  const d = typeof v === 'string' ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString('en-IN', { dateStyle: 'long' }) : null;
};

async function check(code: string) {
  const result = await careerApi.verify(code);
  return { result, local: result.valid ? await verifyProofLocally(result.proof) : null };
}

export function VerifyCredential() {
  const params = useParams<{ code: string }>();
  const code = decodeURIComponent(params.code ?? '');
  const { data, error, isLoading } = useSWR(code ? ['credential', code] : null, () => check(code));
  const result = data?.result;
  const genuine = result?.valid && data?.local !== false;
  const subject = (result?.valid && typeof result.claims.subject === 'object' && result.claims.subject !== null
    ? result.claims.subject : {}) as Record<string, unknown>;
  const slug = text(subject.passportSlug);
  const facts: [string, string | null][] = result?.valid ? [
    ['Credential', KIND_LABEL[result.kind] ?? result.kind],
    ['Awarded to', text(subject.holderName)],
    ['For', text(subject.challengeTitle) ?? text(subject.role)],
    ['Score', text(subject.score) ?? text(subject.overallScore)],
    ['Issued', day(result.claims.issuedAt)],
    ['Valid until', day(result.claims.expiresAt)],
    ['Code', result.code],
  ] : [];

  return (
    <main className={styles.wrap}>
      <div className={styles.card}>
        <div className={styles.brand}>ASTEAI · Credential check</div>
        {isLoading && <p className={styles.dim} role="status">Checking…</p>}
        {error && <p className={styles.bad} role="alert">The check could not be completed. Please try again.</p>}
        {result && !genuine && (
          <>
            <h1 className={styles.bad}>Not verified</h1>
            <p className={styles.dim}>
              {result.valid ? 'The signature does not match the published key: do not trust this credential' : verificationMessage(result)}
            </p>
          </>
        )}
        {genuine && (
          <>
            <h1 className={styles.good}>✓ Genuine credential</h1>
            <dl className={styles.facts}>
              {facts.filter(([, v]) => v).map(([k, v]) => (
                <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>
              ))}
            </dl>
            {slug && <p className={styles.dim}><Link href={`/passport/${encodeURIComponent(slug)}`}>View the holder’s passport</Link></p>}
          </>
        )}
      </div>
    </main>
  );
}
