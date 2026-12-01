import type { Metadata } from 'next';
import { MagicLinkForm } from './MagicLinkForm';

export const metadata: Metadata = { title: 'Sign in with an email link', robots: { index: false } };

export default function MagicLinkPage() {
  return <MagicLinkForm />;
}
