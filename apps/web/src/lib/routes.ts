import type { UserRole } from '@asteai/types';

export const LOGIN_PATH = '/auth/login';
/** Lives here, not in a 'use client' module: Server Components importing a client module's
 *  constant get a client reference, which stringifies to "[object Object]". */
export const REGISTER_PATH = '/auth/register';

/**
 * A post-sign-in destination taken from `?next=`: only same-site paths, never the auth pages
 * themselves (no loops) and never protocol-relative or backslash tricks (`//evil`, `/\evil`).
 */
export function safeNext(next: string | null | undefined): string | null {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return null;
  if (next === '/auth' || next.startsWith('/auth/')) return null;
  return next.length <= 500 ? next : null;
}

/** Where each role lands after sign-in. Every target must be a built page. */
export const ROLE_HOME: Record<UserRole, string> = {
  Employer: '/platform/requisitions',
  Candidate: '/platform/applications',
  Freelancer: '/platform/passport',
  Buyer: '/platform/projects',
  Admin: '/platform/admin',
};

export interface NavItem {
  slug: string;
  label: string;
  /** False for sections whose page has not been built yet: shown, but not linked. */
  ready?: boolean;
}

export type NavSection = [group: string, items: NavItem[]];

const item = (slug: string, label: string, ready = true): NavItem => ({ slug, label, ready });

export const NAV: Record<UserRole, NavSection[]> = {
  Employer: [
    ['Hire & ATS', [
      item('hire', 'Hire Workspace'),
      item('requisitions', 'Requisitions'),
      item('pipeline', 'Applications Pipeline'),
      item('interviews', 'Interviews & Offers'),
      item('pools', 'Talent CRM'),
      item('outreach', 'Bulk Outreach'),
      item('hire/screening', 'AI Screening'),
      item('hire/social', 'Social Job Posting'),
    ]],
    ['Intelligence', [
      item('analytics', 'Analytics & Fairness'),
      item('integrity', 'Integrity Queue'),
    ]],
    ['Account', [
      item('messages', 'Messages'),
      item('billing', 'Billing & Credits'),
      item('rewards', 'Rewards'),
      item('team', 'Team & Roles'),
      item('verify', 'Verify a Passport'),
      item('support', 'Help & Support'),
      item('security', 'Security'),
    ]],
  ],
  Candidate: [
    ['Careers & AI Prep', [
      item('career', 'Career Command Center'),
      item('applications', 'My Applications'),
      item('assess', 'Take Assessment'),
      item('passport', 'Talent Passport'),
      item('certificates', 'Certificates'),
      item('studio', 'AI Interview Studio'),
      item('education', 'Education'),
    ]],
    ['Account', [
      item('messages', 'Messages'),
      item('rewards', 'Rewards'),
      item('privacy', 'Privacy & Consent'),
      item('verify', 'Verify a Passport'),
      item('support', 'Help & Support'),
      item('security', 'Security'),
    ]],
  ],
  Freelancer: [
    ['Marketplace', [
      item('sourcing/orders', 'Orders & Escrow'),
      item('vetting', 'Vetting Interview'),
      item('market', 'Find Projects'),
      item('matches', 'Suggested Opportunities'),
      item('proposals', 'My Proposals'),
      item('my-services', 'My Services'),
      item('products', 'My Products'),
      item('orders', 'Orders'),
      item('contracts', 'Escrow Contracts'),
      item('wallet', 'Wallet'),
      item('invoices', 'Invoices'),
      item('passport', 'Talent Passport'),
      item('career', 'Career Studio'),
      item('education', 'Education'),
    ]],
    ['Account', [
      item('messages', 'Messages'),
      item('rewards', 'Rewards'),
      item('profile', 'My Profile'),
      item('privacy', 'Privacy & Consent'),
      item('support', 'Help & Support'),
      item('security', 'Security'),
    ]],
  ],
  Buyer: [
    ['Talent Sourcing', [
      item('sourcing', 'Sourcing Workspace'),
      item('experts', 'Find Experts'),
      item('matches', 'Suggested Experts'),
      item('projects', 'My Projects'),
      item('services', 'Pre-Packaged Services'),
      item('orders', 'Orders'),
      item('contracts', 'Escrow Contracts'),
      item('wallet', 'Wallet'),
      item('invoices', 'Invoices'),
      item('disputes', 'Disputes'),
    ]],
    ['Account', [
      item('messages', 'Messages'),
      item('profile', 'Company Profile'),
      item('verify', 'Verify a Passport'),
      item('support', 'Help & Support'),
      item('security', 'Security'),
    ]],
  ],
  Admin: [
    ['Master Control', [
      item('admin', 'Master Control'),
      item('hire/approvals', 'Job Approvals'),
      item('ai-interviews', 'AI Interviews'),
      item('admin/expert-interviews', 'Expert Vetting'),
      item('admin/users', 'Users'),
      item('admin/education', 'Education Checks'),
      item('admin/coupons', 'Coupons'),
      item('admin/insights', 'LLM, Leaderboards & Enterprise'),
      item('assessment-sessions', 'Assessment Sessions'),
      item('expert-approvals', 'Expert Approvals'),
      item('service-approvals', 'Service Approvals'),
      item('product-approvals', 'Product Approvals'),
      item('support-queue', 'Support Queue'),
      item('payouts', 'Expert Payouts'),
      item('payments', 'Unapplied Payments'),
      item('invoices', 'Invoices'),
      item('tenants', 'Tenants & Plans'),
      item('integrity', 'Integrity Review'),
      item('trust', 'Trust & Safety'),
      item('disputes', 'Disputes & Appeals'),
      item('flags', 'Feature Flags'),
      item('auditlog', 'Audit Log'),
    ]],
    ['Growth & Marketing', [
      item('leads', 'Website Leads'),
      item('admin/posters', 'Welcome Posters'),
      item('mkt/studio', 'Ad Studio'),
      item('mkt/campaigns', 'Campaigns'),
      item('mkt/audiences', 'Audiences'),
      item('mkt/report', 'Performance'),
    ]],
    ['Account', [
      item('messages', 'Messages'),
      item('security', 'Security'),
    ]],
  ],
};
