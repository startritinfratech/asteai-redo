import type { Metadata } from 'next';
import { VerifyCredential } from './VerifyCredential';

/** Where a signed credential's code (AST-XXXX-XXXX-XXXX) is checked. Shareable, not indexed. */
export const metadata: Metadata = {
  title: 'Credential check',
  description: 'Check that a signed ASTEAI credential is genuine.',
  robots: { index: false, follow: false },
};

export default function VerifyCredentialPage() {
  return <VerifyCredential />;
}
