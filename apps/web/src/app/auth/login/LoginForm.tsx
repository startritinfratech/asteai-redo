'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ApiError } from '@/lib/api';
import { ROLE_HOME, safeNext } from '@/lib/routes';
import { useAuthHydrated, useAuthStore } from '@/store/auth';
import { isTwoFactorChallenge } from '@/features/account/api';
import { EMAIL_RE, PasswordInput, Spinner, authErrorMessage } from '../_components/shared';
import { GitHubSignIn } from '../_components/GitHubSignIn';
import { OAUTH_ERRORS } from '../_components/oauth';
import { TwoFactorStep } from '../2fa/TwoFactorStep';
import step from '../2fa/step.module.css';
import styles from '../auth.module.css';
import type { DemoAccount } from './demoAccounts';


interface DemoLogins { password: string; accounts: readonly DemoAccount[] }

/**
 * Seeded demo accounts, shown in development or when NEXT_PUBLIC_DEMO_LOGIN=true. They live
 * in ./demoAccounts and are loaded with import() behind an inline build-time condition (not
 * a variable: webpack can only drop a dead branch it can evaluate), so a production build
 * without the flag contains neither the demo password nor the seeded addresses.
 * next.config.js always inlines NEXT_PUBLIC_DEMO_LOGIN so the condition is constant.
 */
function useDemoLogins(): DemoLogins | null {
  const [demo, setDemo] = useState<DemoLogins | null>(null);
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || process.env.NEXT_PUBLIC_DEMO_LOGIN === 'true') {
      let live = true;
      void import('./demoAccounts').then((m) => {
        if (live) setDemo({ password: m.DEMO_PASSWORD, accounts: m.DEMO_ACCOUNTS });
      });
      return () => { live = false; };
    }
    return undefined;
  }, []);
  return demo;
}

type Errors = { email?: string; password?: string };


export function LoginForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = safeNext(searchParams.get('next'));
  const user = useAuthStore((s) => s.user);
  const login = useAuthStore((s) => s.login);
  const refreshUser = useAuthStore((s) => s.refreshUser);
  const hydrated = useAuthHydrated();
  const id = useId();
  const demo = useDemoLogins();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState(false);
  const [badCredentials, setBadCredentials] = useState(false);
  /** Set when the password was right and the account has two-factor authentication on. */
  const [challenge, setChallenge] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const formErrorRef = useRef<HTMLDivElement>(null);

  // Back from GitHub: signed in (cookies set), a 2FA challenge in the URL
  // fragment (never sent to a server), or an error code.
  useEffect(() => {
    const hash = new URLSearchParams(window.location.hash.slice(1));
    const oauthChallenge = hash.get('challenge');
    if (oauthChallenge) {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      setChallenge(oauthChallenge);
      return;
    }
    const oauthError = searchParams.get('oauth_error');
    if (oauthError) {
      setFormError(OAUTH_ERRORS[oauthError] ?? 'Sign-in failed. Please try again.');
      return;
    }
    if (searchParams.get('oauth') === 'success') {
      setPending(true);
      void refreshUser().then(() => {
        const signedIn = useAuthStore.getState().user;
        if (signedIn) router.replace(next ?? ROLE_HOME[signedIn.role]);
        else {
          setPending(false);
          setFormError('Sign-in failed. Please try again.');
        }
      });
    }
    // Runs once per arrival; the query string does not change while this form is open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function validate(): Errors {
    const e: Errors = {};
    if (!email.trim()) e.email = 'Enter your email address.';
    else if (!EMAIL_RE.test(email.trim())) e.email = 'Enter a valid email address, like name@company.com.';
    if (!password) e.password = 'Enter your password.';
    return e;
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    setFormError('');
    const found = validate();
    setErrors(found);
    if (found.email) return emailRef.current?.focus();
    if (found.password) return document.getElementById(`${id}-password`)?.focus();

    setPending(true);
    try {
      const signedIn = await login(email.trim(), password);
      if (isTwoFactorChallenge(signedIn)) {
        setPending(false);
        setPassword('');
        setChallenge(signedIn.challenge);
        return;
      }
      // Keep the button busy while the next page loads.
      router.replace(next ?? ROLE_HOME[signedIn.role]);
    } catch (err) {
      setPending(false);
      setBadCredentials(err instanceof ApiError && err.status === 401);
      setFormError(authErrorMessage(err, 'Sign-in failed. Please try again.'));
      requestAnimationFrame(() => formErrorRef.current?.focus());
    }
  }

  if (challenge) {
    return (
      <TwoFactorStep
        challenge={challenge}
        onSignedIn={(signedIn) => router.replace(next ?? ROLE_HOME[signedIn.role])}
        onCancel={() => setChallenge(null)}
      />
    );
  }

  return (
    <div className={styles.card}>
      <div>
        <h1 className={styles.title}>Sign in</h1>
        <p className={styles.subtitle}>Use your AsteAI email and password.</p>
      </div>

      {hydrated && user && (
        <p className={styles.notice}>
          You&apos;re already signed in as {user.email}.{' '}
          <Link href={next ?? ROLE_HOME[user.role]}>Go to dashboard</Link>
        </p>
      )}

      <form method="post" className={styles.form} onSubmit={onSubmit} noValidate>
        {formError && (
          <div id={`${id}-form-error`} ref={formErrorRef} className={styles.alert} role="alert" tabIndex={-1}>
            {formError}
            {badCredentials && (
              <>
                {' '}Never set a password? <Link href="/auth/forgot">Set one by email</Link>.
              </>
            )}
          </div>
        )}

        <div className={styles.field}>
          <label htmlFor={`${id}-email`} className={styles.label}>Email</label>
          <input
            id={`${id}-email`}
            ref={emailRef}
            name="email"
            type="email"
            inputMode="email"
            className={styles.input}
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              if (errors.email) setErrors((x) => ({ ...x, email: undefined }));
            }}
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={errors.email ? true : undefined}
            aria-describedby={errors.email ? `${id}-email-error` : undefined}
            required
          />
          {errors.email && <p id={`${id}-email-error`} className={styles.fieldError}>{errors.email}</p>}
        </div>

        <div className={styles.field}>
          <div className={styles.labelRow}>
            <label htmlFor={`${id}-password`} className={styles.label}>Password</label>
            <Link href="/auth/forgot" className={step.forgotLink}>Forgot password?</Link>
          </div>
          <PasswordInput
            id={`${id}-password`}
            value={password}
            onChange={(v) => {
              setPassword(v);
              if (errors.password) setErrors((x) => ({ ...x, password: undefined }));
            }}
            autoComplete="current-password"
            invalid={!!errors.password}
            describedBy={errors.password ? `${id}-password-error` : undefined}
          />
          {errors.password && <p id={`${id}-password-error`} className={styles.fieldError}>{errors.password}</p>}
        </div>

        <button type="submit" className={styles.submit} disabled={pending} aria-busy={pending}>
          {pending && <Spinner />}
          {pending ? 'Signing in…' : 'Sign in'}
        </button>
      </form>

      <GitHubSignIn next={next} />

      <p className={styles.switch}>
        <Link href="/auth/magic-link">Email me a sign-in link instead</Link>
      </p>
      <p className={styles.switch}>
        New to AsteAI? <Link href="/auth/register">Create an account</Link>
      </p>

      {demo && (
        <div className={styles.demo}>
          <span className={styles.demoLabel} id={`${id}-demo`}>Demo accounts · password {demo.password}</span>
          <div className={styles.demoPills} role="group" aria-labelledby={`${id}-demo`}>
            {demo.accounts.map((acc) => (
              <button
                key={acc.email}
                type="button"
                className={styles.demoPill}
                aria-pressed={email === acc.email}
                onClick={() => {
                  setEmail(acc.email);
                  setPassword(demo.password);
                  setErrors({});
                  setFormError('');
                }}
              >
                {acc.label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
