'use client';

import Link from 'next/link';
import { useId, useRef, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Turnstile, turnstileRequired, type TurnstileHandle } from '@/components/forms/Turnstile';
import { EMAIL_RE, Spinner, authErrorMessage } from '../_components/shared';
import styles from '../auth.module.css';

/** Passwordless sign-in: a one-time link by email (deeptech magic link). */
export function MagicLinkForm() {
  const id = useId();
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState(false);
  const [token, setToken] = useState('');
  const turnstile = useRef<TurnstileHandle>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    setFormError('');
    const value = email.trim();
    const problem = !value ? 'Enter your email address.' : !EMAIL_RE.test(value) ? 'Enter a valid email address, like name@company.com.' : '';
    setError(problem);
    if (problem) return;
    if (turnstileRequired() && !token) {
      setFormError('Please complete the security check.');
      return;
    }
    setPending(true);
    try {
      await api.post('/auth/magic-link', { email: value, turnstileToken: token || undefined });
      setSent(true);
    } catch (err) {
      setFormError(authErrorMessage(err, 'We couldn’t send the email. Please try again.'));
      turnstile.current?.reset();
      setToken('');
    } finally {
      setPending(false);
    }
  }

  if (sent) {
    return (
      <div className={styles.card}>
        <div>
          <h1 className={styles.title}>Check your email</h1>
          <p className={styles.subtitle} role="status">
            If an account exists for {email.trim()}, we’ve emailed a sign-in link. It works once and expires in 15 minutes.
          </p>
        </div>
        <p className={styles.switch}><Link href="/auth/login">Back to sign in</Link></p>
      </div>
    );
  }

  return (
    <div className={styles.card}>
      <div>
        <h1 className={styles.title}>Sign in with an email link</h1>
        <p className={styles.subtitle}>No password needed: we’ll email you a link that signs you in.</p>
      </div>
      <form className={styles.form} onSubmit={onSubmit} noValidate>
        {formError && <div className={styles.alert} role="alert">{formError}</div>}
        <div className={styles.field}>
          <label htmlFor={`${id}-email`} className={styles.label}>Email</label>
          <input id={`${id}-email`} name="email" type="email" inputMode="email" className={styles.input} value={email}
            onChange={(e) => { setEmail(e.target.value); if (error) setError(''); }}
            autoComplete="email" autoCapitalize="none" spellCheck={false}
            aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-email-error` : undefined} required />
          {error && <p id={`${id}-email-error`} className={styles.fieldError}>{error}</p>}
        </div>
        <Turnstile ref={turnstile} onToken={setToken} action="magic-link" />
        <button type="submit" className={styles.submit} disabled={pending} aria-busy={pending}>
          {pending && <Spinner />}
          {pending ? 'Sending…' : 'Email me a sign-in link'}
        </button>
      </form>
      <p className={styles.switch}>Prefer a password? <Link href="/auth/login">Sign in</Link></p>
    </div>
  );
}
