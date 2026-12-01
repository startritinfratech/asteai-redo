'use client';

/**
 * PayPal Smart Buttons (for buyers outside India). The API creates the PayPal order from
 * the INR price and captures it after approval, so the amount is never taken from the page.
 */
import { useEffect, useRef, useState } from 'react';
import useSWR from 'swr';
import { errorMessage } from '@/lib/api';
import { growthApi } from './api';

type PayPalApi = {
  Buttons: (opts: Record<string, unknown>) => { render: (el: HTMLElement) => Promise<void>; close?: () => void };
};

let loading: Promise<PayPalApi> | null = null;
function loadPayPal(clientId: string): Promise<PayPalApi> {
  const w = window as unknown as { paypal?: PayPalApi };
  if (w.paypal) return Promise.resolve(w.paypal);
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(clientId)}&currency=USD&intent=capture`;
    s.async = true;
    s.onload = () => (w.paypal ? resolve(w.paypal) : reject(new Error('PayPal did not load')));
    s.onerror = () => { loading = null; reject(new Error('PayPal could not be loaded')); };
    document.body.appendChild(s);
  });
  return loading;
}

export function PayPalButton({ order, onPaid, onError }: {
  order: { purpose: 'credit_topup' | 'certificate'; packId?: string; interviewId?: string; couponCode?: string };
  onPaid: () => void;
  onError: (message: string) => void;
}) {
  const { data: config } = useSWR('/paypal/config', growthApi.paypalConfig);
  const ref = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const orderRef = useRef(order);
  orderRef.current = order;

  useEffect(() => {
    if (!config?.available || !config.clientId || !ref.current) return;
    let cancelled = false;
    const el = ref.current;
    loadPayPal(config.clientId).then((paypal) => {
      if (cancelled) return;
      el.innerHTML = '';
      void paypal.Buttons({
        style: { layout: 'horizontal', tagline: false, height: 40 },
        createOrder: async () => {
          const res = await growthApi.paypalOrder(orderRef.current);
          if (!res.orderId) { onPaid(); throw new Error('Nothing to pay'); }
          return res.orderId;
        },
        onApprove: async (data: { orderID: string }) => {
          try { await growthApi.paypalCapture(data.orderID); onPaid(); } catch (e) { onError(errorMessage(e, 'PayPal payment failed')); }
        },
        onError: (e: unknown) => onError(errorMessage(e, 'PayPal payment failed')),
      }).render(el).then(() => setReady(true));
    }).catch((e) => onError(errorMessage(e)));
    return () => { cancelled = true; };
    // One button per order kind; the latest coupon is read through orderRef.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config?.available, config?.clientId, order.purpose, order.packId, order.interviewId]);

  if (!config?.available) return null;
  return <div ref={ref} aria-busy={!ready} style={{ minHeight: 40 }} />;
}
