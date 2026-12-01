/**
 * Calls for the features brought over from deeptech: expert vetting interviews and their
 * paid certificates, job-applicant AI interviews, hiring extras, rewards, PayPal, external
 * matches, education, time tracking and the admin tools.
 */
import { api, apiRequest } from '@/lib/api';
import type { Connection } from '@/lib/interviews';

// ── Expert vetting interviews ──

export interface ExpertInterview {
  id: string;
  status: 'in_progress' | 'completed' | 'abandoned';
  language: string;
  skills: string[];
  domains: string[];
  turn_count: number;
  ended_reason: string | null;
  started_at: string;
  completed_at: string | null;
  has_certificate: boolean;
  certificate_unlocked?: boolean;
}

export interface CertificateStatus {
  interviewId: string;
  unlocked: boolean;
  reason: 'paid' | 'admin_free' | 'admin' | 'locked';
  priceMinor: number;
  creditsPrice: number;
  paymentsAvailable: boolean;
}

export interface ExpertInterviewDetail extends ExpertInterview {
  conversation: { role: string; content: { text: string }[] }[];
  part_one: { status: string; eq_score?: string | null; resilience_score?: string | null; grit_score?: string | null };
  certificate: CertificateStatus;
}

export interface PriceQuote { baseMinor: number; discountMinor: number; finalMinor: number; couponCode: string | null }

export const expertApi = {
  list: () => api.get<ExpertInterview[]>('/expert-interviews'),
  start: (language: string) =>
    api.post<{ interview: ExpertInterview; connection: Connection; creditsCharged: number }>('/expert-interviews', { language }),
  detail: (id: string) => api.get<ExpertInterviewDetail>(`/expert-interviews/${id}`),
  session: (id: string) => api.post<Connection>(`/expert-interviews/${id}/session`),
  status: (id: string) => api.get<CertificateStatus>(`/expert-interviews/${id}/certificate/status`),
  preview: (id: string, couponCode?: string) => api.post<PriceQuote>(`/expert-interviews/${id}/certificate/preview`, { couponCode }),
  order: (id: string, couponCode?: string) =>
    api.post<{ status: 'paid' } | ({ status: 'pending'; orderId: string; keyId: string; amountMinor: number; currency: 'INR' } & PriceQuote)>(
      `/expert-interviews/${id}/certificate/razorpay/order`, { couponCode }),
  verify: (id: string, body: { orderId: string; paymentId: string; signature: string }) =>
    api.post<CertificateStatus>(`/expert-interviews/${id}/certificate/razorpay/verify`, body),
  payWithCredits: (id: string) => api.post<CertificateStatus>(`/expert-interviews/${id}/certificate/credits`),
  certificates: () => api.get<{ id: string; title: string | null; started_at: string; verifyUrl: string }[]>('/expert-interviews/certificates'),
  // Admin
  adminList: (status?: string) => api.get<any[]>('/admin/expert-interviews', { status, limit: 100 }),
  waive: (id: string) => api.post(`/admin/expert-interviews/${id}/certificate/waive`),
  regenerate: (id: string) => api.post(`/admin/expert-interviews/${id}/certificate/regenerate`),
};

export async function downloadBlob(path: string, fileName: string): Promise<void> {
  const res = await apiRequest(path);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ── Job-applicant AI interviews ──

export interface ApplicantInterview {
  id: string;
  applicationId: string;
  requisitionId?: string;
  status: 'scheduled' | 'in_progress' | 'completed' | 'cancelled' | 'expired';
  language: string;
  expiresAt: string;
  requireDocument: boolean;
  completedAt: string | null;
  technicalScore?: number | null;
  communicationScore?: number | null;
  confidenceScore?: number | null;
  recommendation?: string | null;
  candidateName?: string;
  candidateEmail?: string;
  partOne?: { eq: number | null; resilience: number | null; grit: number | null };
  jobTitle?: string;
  companyName?: string;
  documentVerified?: boolean | null;
}

export const applicantInterviewApi = {
  schedule: (appId: string, body: { language?: string; requireDocument?: boolean; expiresInDays?: number }) =>
    api.post<ApplicantInterview>(`/applications/${appId}/interview`, body),
  forApplication: (appId: string) => api.get<ApplicantInterview[]>(`/applications/${appId}/interviews`),
  forRequisition: (reqId: string) => api.get<ApplicantInterview[]>(`/requisitions/${reqId}/interviews`),
  cancel: (id: string, reason?: string) => api.patch<ApplicantInterview>(`/application-interviews/${id}/cancel`, { reason }),
  report: (id: string) => api.get<any>(`/application-interviews/${id}/report`),
  mine: () => api.get<ApplicantInterview[]>('/application-interviews/mine'),
  detail: (id: string) => api.get<ApplicantInterview>(`/application-interviews/${id}`),
  start: (id: string) => api.post<{ interviewId: string; connection: Connection }>(`/application-interviews/${id}/start`),
  async verifyDocument(id: string, file: File, dob?: string) {
    const form = new FormData();
    form.append('document', file);
    if (dob) form.append('dob', dob);
    const res = await apiRequest(`/application-interviews/${id}/verify-document`, { method: 'POST', body: form });
    const json = await res.json();
    return (json?.data ?? json) as { verified: boolean; docType: string | null };
  },
};

// ── Hiring extras ──

export const hiringApi = {
  reviewers: (reqId: string) => api.get<{ id: string; email: string; name: string }[]>(`/requisitions/${reqId}/reviewers`),
  addReviewer: (reqId: string, userId: string) => api.post(`/requisitions/${reqId}/reviewers`, { userId }),
  removeReviewer: (reqId: string, userId: string) => api.delete(`/requisitions/${reqId}/reviewers/${userId}`),
  reviews: (appId: string) => api.get<{ averageRating: number | null; reviews: any[] }>(`/applications/${appId}/reviews`),
  review: (appId: string, body: { rating: number; recommendation: string; comment?: string }) =>
    api.post(`/applications/${appId}/reviews`, body),
  screeningQuestions: (appId: string) =>
    api.get<{ questions: { index: number; question: string; type: string; options: string[] }[]; answers: any[]; answeredAt: string | null }>(
      `/applications/${appId}/screening-questions`),
  answerScreening: (appId: string, answers: { question: number; answer: string }[]) =>
    api.post(`/applications/${appId}/screening-answers`, { answers }),
  respondToOffer: (appId: string, response: 'accept' | 'decline', note?: string) =>
    api.patch(`/applications/${appId}/offer-response`, { response, note }),
  knockoutRules: (reqId: string) => api.get<{ questions: any[]; rules: any[] }>(`/requisitions/${reqId}/knockout-rules`),
  setKnockoutRules: (reqId: string, rules: { question: number; operator: string; value: string }[]) =>
    api.put(`/requisitions/${reqId}/knockout-rules`, { rules }),
  screen: (appId: string) => api.post(`/applications/${appId}/screen`),
  screenBatch: (reqId: string) => api.post<{ screened: number; results: any[] }>(`/requisitions/${reqId}/screen`, {}),
  screenings: (reqId: string) => api.get<any[]>(`/requisitions/${reqId}/screenings`),
  decide: (id: string, decision: 'advance' | 'hold' | 'reject') => api.post(`/screenings/${id}/decision`, { decision }),
  exportCandidates: (reqId: string) => downloadBlob(`/requisitions/${reqId}/candidates/export`, `candidates-${reqId}.csv`),
  platforms: () => api.get<{ platform: string; available: boolean }[]>('/hire/social/platforms'),
  accounts: () => api.get<{ id: string; platform: string; display_name: string }[]>('/hire/social/accounts'),
  connect: (platform: string) => api.get<{ url: string }>(`/hire/social/connect/${platform}`),
  disconnect: (id: string) => api.delete(`/hire/social/accounts/${id}`),
  share: (reqId: string, accountIds: string[], message?: string) => api.post<any[]>(`/requisitions/${reqId}/share`, { accountIds, message }),
  shares: (reqId: string) => api.get<any[]>(`/requisitions/${reqId}/shares`),
};

// ── Rewards, matches, education, PayPal ──

export const growthApi = {
  referrals: () => api.get<{ code: string; link: string; bonusCredits: number; maxRewarded: number; rewarded: number; referrals: any[] }>('/referrals/me'),
  claimReferral: (code: string) => api.post('/referrals/claim', { code }),
  checkinStatus: () => api.get<{ day: number; checkedInToday: boolean; streakBroken: boolean; rewards: number[]; nextReward: number }>('/checkin/status'),
  checkin: () => api.post<{ day: number; creditsAwarded: number; balance: number | null }>('/checkin'),
  matches: () => api.get<any[]>('/matches/external'),
  dismissMatch: (id: string) => api.post(`/matches/external/${id}/dismiss`),
  seenMatch: (id: string) => api.post(`/matches/external/${id}/seen`),
  optOut: (optOut: boolean) => api.post('/matches/external-optout', { optOut }),
  education: () => api.get<any[]>('/education'),
  addEducation: (body: Record<string, unknown>) => api.post('/education', body),
  removeEducation: (id: string) => api.delete(`/education/${id}`),
  educationUploadUrl: (contentType: string, sizeBytes: number) =>
    api.post<{ uploadId: string; url: string; headers: Record<string, string> }>('/education/upload-url', { contentType, sizeBytes }),
  offers: () => api.get<{ id: string; kind: string; percentOff: number; label: string; claimed: boolean }[]>('/credits/offers'),
  claimOffer: (id: string) => api.post(`/credits/offers/${id}/claim`),
  validateCoupon: (code: string, purpose: 'certificate' | 'credit_pack', amountMinor: number) =>
    api.post<{ code: string; discountMinor: number; finalMinor: number }>('/coupons/validate', { code, purpose, amountMinor }),
  paypalConfig: () => api.get<{ available: boolean; clientId: string | null }>('/paypal/config'),
  paypalOrder: (body: { purpose: 'credit_topup' | 'certificate'; packId?: string; interviewId?: string; couponCode?: string }) =>
    api.post<{ orderId: string | null; status?: string }>('/paypal/orders', body),
  paypalCapture: (orderId: string) => api.post<{ status: string }>(`/paypal/orders/${orderId}/capture`),
};

// ── Contract time tracking ──

export const worklogApi = {
  entries: (contractId: string) => api.get<any[]>(`/contracts/${contractId}/time-entries`),
  summary: (contractId: string) => api.get<{ byStatus: Record<string, { entries: number; hours: number }> }>(`/contracts/${contractId}/time-entries/summary`),
  log: (contractId: string, body: { workDate: string; minutes: number; description: string }) => api.post(`/contracts/${contractId}/time-entries`, body),
  submit: (id: string) => api.post(`/time-entries/${id}/submit`),
  approve: (id: string) => api.post(`/time-entries/${id}/approve`, {}),
  reject: (id: string, note: string) => api.post(`/time-entries/${id}/reject`, { note }),
  logs: (contractId: string) => api.get<any[]>(`/contracts/${contractId}/work-logs`),
  createLog: (contractId: string, body: { title: string; summary?: string; sprintStart?: string; sprintEnd?: string }) =>
    api.post(`/contracts/${contractId}/work-logs`, body),
  finish: (id: string) => api.patch(`/work-logs/${id}/finish-sprint`, {}),
};

// ── Admin ──

export const adminApi = {
  users: (q: { q?: string; role?: string; status?: string; page?: number }) => api.get<{ total: number; users: any[] }>('/admin/users', q),
  user: (id: string) => api.get<any>(`/admin/users/${id}`),
  ban: (id: string, reason: string) => api.post(`/admin/users/${id}/ban`, { reason }),
  unban: (id: string) => api.post(`/admin/users/${id}/unban`),
  verifyEmail: (id: string) => api.post(`/admin/users/${id}/verify-email`),
  recalc: (id: string) => api.post(`/admin/experts/${id}/recalc-score`),
  leaderboards: () => api.get<Record<string, any[]>>('/admin/leaderboards'),
  posterExperts: () => api.get<any[]>('/admin/image-generation/experts'),
  llmUsage: (days: number) => api.get<{ totals: any[]; recent: any[] }>('/admin/llm-usage', { days }),
  companies: () => api.get<any[]>('/admin/enterprise/companies'),
  company: (id: string) => api.get<any>(`/admin/enterprise/companies/${id}`),
  grantTenantCredits: (id: string, amount: number) => api.post(`/tenants/${id}/credits`, { amount }),
  education: (status: string) => api.get<any[]>('/admin/education', { status }),
  educationCertificate: (id: string) => api.get<{ url: string }>(`/admin/education/${id}/certificate`),
  verifyEducation: (id: string, note?: string) => api.post(`/admin/education/${id}/verify`, { note }),
  rejectEducation: (id: string, note: string) => api.post(`/admin/education/${id}/reject`, { note }),
  coupons: () => api.get<any[]>('/admin/coupons'),
  createCoupon: (body: Record<string, unknown>) => api.post('/admin/coupons', body),
  setCouponActive: (code: string, active: boolean) => api.patch(`/admin/coupons/${code}`, { active }),
};

export const inr = (minor: number) => `₹${(minor / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const when = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
