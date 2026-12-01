import { ContractDetail } from '@/features/contracts';
import { TimeTracking } from '@/features/parity/TimeTracking';

export default async function ContractPage({ params }: { params: Promise<{ id: string }> }) {
  const id = decodeURIComponent((await params).id);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <ContractDetail id={id} />
      <TimeTracking contractId={id} />
    </div>
  );
}
