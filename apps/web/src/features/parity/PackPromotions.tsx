'use client';

import { useState } from 'react';
import useSWR from 'swr';
import type { CreditPack } from '@asteai/types';
import { errorMessage } from '@/lib/api';
import { Button, Tag } from '@/components/ui';
import { growthApi, inr } from './api';
import { PayPalButton } from './PayPalButton';
import styles from './parity.module.css';

/**
 * In the buy-credits dialog: the buyer's offers (first purchase, win-back, claimable
 * campaigns), a coupon field, and PayPal for buyers outside India. The API picks the
 * better of the coupon and the best offer when it creates the order.
 */
export function PackPromotions({ pack, onCoupon, onPaypalPaid, onPaypalError }: {
  pack: CreditPack;
  onCoupon: (c: { code: string | null; finalMinor: number | null }) => void;
  onPaypalPaid: () => void;
  onPaypalError: (message: string) => void;
}) {
  const { data: offers, mutate } = useSWR('/credits/offers', growthApi.offers);
  const [code, setCode] = useState('');
  const [applied, setApplied] = useState<{ code: string; finalMinor: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const apply = async () => {
    setError(null);
    try {
      const q = await growthApi.validateCoupon(code, 'credit_pack', pack.priceMinor);
      setApplied({ code: q.code, finalMinor: q.finalMinor });
      onCoupon({ code: q.code, finalMinor: q.finalMinor });
    } catch (e) {
      setApplied(null);
      onCoupon({ code: null, finalMinor: null });
      setError(errorMessage(e));
    }
  };

  return (
    <div className={styles.stack}>
      {!!offers?.length && (
        <div className={styles.list}>
          {offers.map((o) => (
            <div key={o.id} className={styles.item}>
              <span className={styles.small}>{o.label}</span>
              {o.claimed ? <Tag color="mint">{o.percentOff}% off at checkout</Tag> : (
                <Button variant="sm" onClick={async () => { await growthApi.claimOffer(o.id); await mutate(); }}>Claim</Button>
              )}
            </div>
          ))}
        </div>
      )}
      <div className={styles.row}>
        <input className={`${styles.input} ${styles.inline}`} placeholder="Coupon code" maxLength={40} value={code}
          onChange={(e) => { setCode(e.target.value.toUpperCase()); setApplied(null); onCoupon({ code: null, finalMinor: null }); }} />
        <Button variant="sm" disabled={!code.trim()} onClick={apply}>Apply</Button>
        {applied && <span className={styles.ok}>{applied.code}: {inr(applied.finalMinor)}</span>}
      </div>
      {error && <p className={styles.error}>{error}</p>}
      <PayPalButton order={{ purpose: 'credit_topup', packId: pack.id, couponCode: applied?.code }} onPaid={onPaypalPaid} onError={onPaypalError} />
    </div>
  );
}
