'use client';

import type { ReactNode } from 'react';
import type { UserRole } from '@asteai/types';
import { useAuthHydrated, useAuthStore } from '@/store/auth';
import { Empty, PageHeader } from '@/components/ui';

/**
 * Renders a platform page only for the roles its API allows, so opening it by URL in
 * another role shows a clear message instead of a page of failed (403) requests.
 * The API still enforces the same rule; this is presentation only.
 */
export function RoleGate({ roles, title, children }: { roles: readonly UserRole[]; title: string; children: ReactNode }) {
  const hydrated = useAuthHydrated();
  const role = useAuthStore((s) => s.user?.role);
  if (!hydrated || !role) return null;
  if (!roles.includes(role)) {
    return (
      <div>
        <PageHeader eyebrow="Not available" title={title} />
        <Empty message={`This page isn't available for ${role} accounts.`} />
      </div>
    );
  }
  return <>{children}</>;
}
