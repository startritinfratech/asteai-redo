// pdfkit is `module.exports = PDFDocument` (see certificates/certificate-pdf.ts).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const PDFDocument = require('pdfkit');

export interface InterviewReport {
  interviewId: string;
  candidateName: string;
  candidateEmail: string;
  jobTitle: string;
  companyName: string;
  status: string;
  completedAt: string | null;
  technicalScore: number | null;
  communicationScore: number | null;
  confidenceScore: number | null;
  partOne: { eq: number | null; resilience: number | null; grit: number | null } | null;
  assessment: Record<string, unknown> | null;
  faceVerification: Record<string, unknown> | null;
  documentVerified: boolean | null;
  conversation: { role: string; text: string }[];
}

const text = (v: unknown) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(text).filter(Boolean) : []);
/** Interview scores are stored on 0-100; older results used 0-10, which never exceed 10. */
const score = (v: number | null, max = v !== null && v > 10 ? 100 : 10) => (v === null ? '—' : `${Math.round(v * 10) / 10} / ${max}`);

/** The employer's interview report (deeptech GET /hire/interviews/:id/report/pdf). Plain, printable. */
export function renderInterviewReport(r: InterviewReport): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, info: { Title: `Interview report – ${r.candidateName}` } });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const h = (t: string) => doc.moveDown(0.8).font('Helvetica-Bold').fontSize(13).fillColor('#1f2340').text(t).moveDown(0.3);
    const p = (t: string) => doc.font('Helvetica').fontSize(10.5).fillColor('#333').text(t, { lineGap: 2 });
    const kv = (k: string, v: string) => doc.font('Helvetica-Bold').fontSize(10.5).fillColor('#333').text(`${k}: `, { continued: true })
      .font('Helvetica').text(v);

    doc.font('Helvetica-Bold').fontSize(20).fillColor('#1f2340').text('AI Interview Report');
    doc.font('Helvetica').fontSize(11).fillColor('#666').text(`${r.jobTitle} · ${r.companyName}`);
    doc.moveDown();
    kv('Candidate', `${r.candidateName} <${r.candidateEmail}>`);
    kv('Status', r.status);
    kv('Completed', r.completedAt ? new Date(r.completedAt).toLocaleString('en-IN') : '—');
    kv('Interview ID', r.interviewId);

    h('Scores');
    kv('Technical', score(r.technicalScore));
    kv('Communication', score(r.communicationScore));
    kv('Confidence', r.confidenceScore === null ? '—' : `${Math.round(r.confidenceScore * 100)}%`);
    if (r.partOne) {
      kv('EQ', score(r.partOne.eq, 100));
      kv('Resilience', score(r.partOne.resilience, 100));
      kv('Grit', score(r.partOne.grit, 100));
    }

    const a = r.assessment ?? {};
    const summary = text(a.summary ?? a.overall_summary ?? a.feedback);
    if (summary) { h('Summary'); p(summary); }
    const strengths = list(a.strengths);
    if (strengths.length) { h('Strengths'); strengths.forEach((s) => p(`•  ${s}`)); }
    const gaps = list(a.weaknesses ?? a.areas_to_improve ?? a.improvements);
    if (gaps.length) { h('Areas to improve'); gaps.forEach((s) => p(`•  ${s}`)); }
    const rec = text(a.recommendation ?? a.hiring_recommendation);
    if (rec) { h('Recommendation'); p(rec); }

    h('Integrity');
    kv('Identity document', r.documentVerified === null ? 'Not required' : r.documentVerified ? 'Verified' : 'Not verified');
    const fv = r.faceVerification ?? {};
    kv('Face match', fv.match === undefined ? '—' : fv.match ? 'Matched' : 'Not matched');

    if (r.conversation.length) {
      doc.addPage();
      h('Transcript');
      for (const turn of r.conversation) {
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor(turn.role === 'assistant' ? '#4a4f8a' : '#1f6b4a')
          .text(turn.role === 'assistant' ? 'Interviewer' : 'Candidate');
        doc.font('Helvetica').fontSize(9.5).fillColor('#333').text(turn.text, { lineGap: 1.5 }).moveDown(0.4);
      }
    }
    doc.end();
  });
}

/** deeptech_ai's conversation shape ({role, content: [{text}]}) as plain turns. */
export function plainTurns(conversation: unknown): { role: string; text: string }[] {
  if (!Array.isArray(conversation)) return [];
  return conversation.flatMap((t) => {
    if (!t || typeof t !== 'object') return [];
    const role = text((t as { role?: unknown }).role) || 'user';
    const content = (t as { content?: unknown }).content;
    const body = Array.isArray(content)
      ? content.map((c) => text((c as { text?: unknown })?.text)).filter(Boolean).join(' ')
      : text(content);
    return body ? [{ role, text: body }] : [];
  });
}
