'use client';

import { use } from 'react';
import { OrderDetail } from '@/features/gigs';

export default function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  return <OrderDetail id={decodeURIComponent(use(params).id)} />;
}
