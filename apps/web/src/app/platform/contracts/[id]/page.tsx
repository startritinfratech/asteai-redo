import { ContractDetail } from '@/features/contracts';
import { TimeTracking } from '@/features/parity/TimeTracking';

export default function ContractPage({ params }: { params: { id: string } }) {
  const id = decodeURIComponent(params.id);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <ContractDetail id={id} />
      <TimeTracking contractId={id} />
    </div>
  );
}
