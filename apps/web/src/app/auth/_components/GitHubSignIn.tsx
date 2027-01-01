'use client';

import Link from 'next/link';
import useSWR from 'swr';
import { fetcher } from '@/lib/api';
import { githubStartUrl } from './oauth';
import styles from '../auth.module.css';

export function GitHubSignIn({ next, role, signup = false }: {
  next: string | null;
  role?: string | null;
  signup?: boolean;
}) {
  const { data } = useSWR<{ providers: string[] }>('/auth/oauth', fetcher, {
    revalidateOnFocus: false,
    shouldRetryOnError: false,
  });
  if (!data?.providers?.includes('github')) return null;

  return (
    <div className={styles.oauth}>
      <p className={styles.divider}>or</p>
      <a className={styles.oauthButton} href={githubStartUrl({ next, role })}>
        Continue with GitHub
      </a>
      {signup && (
        <p className={styles.oauthNote}>
          By continuing with GitHub, you agree to the <Link href="/legal/terms">Terms</Link> and{' '}
          <Link href="/legal/privacy">Privacy Policy</Link>.
        </p>
      )}
    </div>
  );
}
