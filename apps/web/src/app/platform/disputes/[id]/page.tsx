import { DisputeDetail } from '@/features/disputes';

export default async function DisputePage({ params }: { params: Promise<{ id: string }> }) {
  return <DisputeDetail id={decodeURIComponent((await params).id)} />;
}
