'use client';

import { useState } from 'react';
import { errorMessage } from '@/lib/api';
import { Button, Field, Panel, Tag } from '@/components/ui';
import { openCheckout } from '@/features/payments';
import { downloadBlob, expertApi, inr, type CertificateStatus, type PriceQuote } from './api';
import { PayPalButton } from './PayPalButton';
import styles from './parity.module.css';

/**
 * The expert certificate paywall (deeptech: ₹99, FIRSTCERT90 takes 90% off the first):
 * coupon, then Razorpay, AI credits or PayPal. Once unlocked, the PDF downloads.
 */
export function CertificatePaywall({ interviewId, status, onChange }: {
  interviewId: string;
  status: CertificateStatus;
  onChange: () => void;
}) {
  const [coupon, setCoupon] = useState('');
  const [quote, setQuote] = useState<PriceQuote | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try { await fn(); } catch (e) { setError(errorMessage(e)); }
    setBusy(null);
  };

  if (status.unlocked) {
    return (
      <Panel>
        <div className={styles.between}>
          <div>
            <p className={styles.title}>Your certificate</p>
            <p className={`${styles.small} ${styles.dim}`}>
              {status.reason === 'admin_free' ? 'Issued free by AsteAI.' : status.reason === 'admin' ? 'Admin view.' : 'Paid. '}
              Anyone can check it at the verify link printed on it.
            </p>
          </div>
          <Button variant="primary" disabled={busy !== null}
            onClick={() => run('download', () => downloadBlob(`/expert-interviews/${interviewId}/certificate`, `asteai-expert-certificate-${interviewId}.pdf`))}>
            {busy === 'download' ? 'Preparing…' : 'Download PDF'}
          </Button>
        </div>
        {error && <p className={styles.error}>{error}</p>}
      </Panel>
    );
  }

  const price = quote ?? { baseMinor: status.priceMinor, discountMinor: 0, finalMinor: status.priceMinor, couponCode: null };

  const applyCoupon = () => run('coupon', async () => {
    setQuote(await expertApi.preview(interviewId, coupon.trim() || undefined));
  });

  const payRazorpay = () => run('razorpay', async () => {
    const order = await expertApi.order(interviewId, price.couponCode ?? undefined);
    if (order.status === 'paid') { setNotice('Unlocked with your coupon.'); onChange(); return; }
    const result = await openCheckout({
      orderId: order.orderId, amount: order.amountMinor, currency: order.currency, keyId: order.keyId,
      name: 'AsteAI', description: 'Expert interview certificate',
    });
    if (result.kind === 'dismissed') return;
    if (result.kind === 'failed') throw new Error(result.message);
    try {
      await expertApi.verify(interviewId, { orderId: result.orderId ?? order.orderId, paymentId: result.paymentId, signature: result.signature });
    } catch {
      setNotice('Payment received. Your certificate unlocks as soon as Razorpay confirms it.');
    }
    onChange();
  });

  const payCredits = () => run('credits', async () => {
    await expertApi.payWithCredits(interviewId);
    onChange();
  });

  return (
    <Panel>
      <div className={styles.stack}>
        <div className={styles.between}>
          <p className={styles.title}>Unlock your certificate</p>
          <Tag color="gold">{price.discountMinor > 0 ? <><s>{inr(price.baseMinor)}</s> {inr(price.finalMinor)}</> : inr(price.finalMinor)}</Tag>
        </div>
        <p className={`${styles.small} ${styles.muted}`}>
          A verifiable PDF certificate of your vetting interview, with your scores and a QR link to check it online.
          First certificate? Try the code <b>FIRSTCERT90</b>.
        </p>
        <div className={styles.row}>
          <Field label="Coupon code">
            <input className={`${styles.input} ${styles.inline}`} value={coupon} maxLength={40}
              onChange={(e) => { setCoupon(e.target.value.toUpperCase()); setQuote(null); }} />
          </Field>
          <Button variant="sm" disabled={!coupon.trim() || busy !== null} onClick={applyCoupon}>
            {busy === 'coupon' ? 'Checking…' : 'Apply'}
          </Button>
          {quote?.couponCode && <span className={styles.ok}>{quote.couponCode}: {inr(quote.discountMinor)} off</span>}
        </div>
        <div className={styles.row}>
          <Button variant="primary" disabled={busy !== null || !status.paymentsAvailable} onClick={payRazorpay}>
            {busy === 'razorpay' ? 'Opening…' : `Pay ${inr(price.finalMinor)}`}
          </Button>
          <Button disabled={busy !== null} onClick={payCredits}>
            {busy === 'credits' ? 'Paying…' : `Use ${status.creditsPrice} credits`}
          </Button>
        </div>
        {!status.paymentsAvailable && <p className={`${styles.small} ${styles.dim}`}>Card and UPI payments are not available right now.</p>}
        <PayPalButton
          order={{ purpose: 'certificate', interviewId, couponCode: price.couponCode ?? undefined }}
          onPaid={() => { setNotice('Paid with PayPal.'); onChange(); }}
          onError={setError}
        />
        {notice && <p className={styles.ok}>{notice}</p>}
        {error && <p className={styles.error}>{error}</p>}
      </div>
    </Panel>
  );
}
