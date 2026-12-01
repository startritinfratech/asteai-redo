'use client';

import Link from 'next/link';
import { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import type { LoginResponse } from '@asteai/types';
import { api } from '@/lib/api';
import { ROLE_HOME } from '@/lib/routes';
import { useAuthStore } from '@/store/auth';
import { isTwoFactorChallenge } from '@/features/account/api';
import { TwoFactorStep } from '../2fa/TwoFactorStep';
import { authErrorMessage } from '../_components/shared';
import styles from '../auth.module.css';

/** Lands from the emailed sign-in link: signs in once, with the second factor if 2FA is on. */
export default function MagicSignInPage() {
  return <Suspense><MagicSignIn /></Suspense>;
}

function MagicSignIn() {
  const router = useRouter();
  const params = useSearchParams();
  const setSession = useAuthStore((s) => s.setSession);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [error, setError] = useState('');
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // the token is single-use: never send it twice
    started.current = true;
    const token = params.get('token') ?? '';
    // Keep the token out of the history and any referrer.
    window.history.replaceState(null, '', window.location.pathname);
    api.post<LoginResponse>('/auth/magic-link/verify', { token })
      .then((res) => {
        if (isTwoFactorChallenge(res)) { setChallenge(res.challenge); return; }
        const user = setSession(res);
        router.replace(ROLE_HOME[user.role]);
      })
      .catch((err) => setError(authErrorMessage(err, 'This sign-in link is invalid or has expired.')));
  }, [params, router, setSession]);

  if (challenge) {
    return (
      <TwoFactorStep challenge={challenge} onSignedIn={(u) => router.replace(ROLE_HOME[u.role])}
        onCancel={() => router.replace('/auth/login')} />
    );
  }
  return (
    <div className={styles.card}>
      <h1 className={styles.title}>{error ? 'Link not valid' : 'Signing you in…'}</h1>
      {error && (
        <>
          <p className={styles.subtitle} role="alert">{error}</p>
          <p className={styles.switch}><Link href="/auth/magic-link">Send a new link</Link> · <Link href="/auth/login">Sign in</Link></p>
        </>
      )}
    </div>
  );
}
