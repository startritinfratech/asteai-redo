/**
 * Knockout screening (deeptech POST /hr/knockout-rules): hard requirements checked against
 * the applicant's answers to the job's screening questions. Pure, so it is unit-tested.
 */

export interface ScreeningQuestion {
  question: string;
  type: 'yes_no' | 'short_text' | 'multiple_choice' | 'number';
  options: string[];
  knockout: boolean;
  idealAnswer: string;
}

export interface ScreeningAnswer { question: number; answer: string }

export const KNOCKOUT_OPERATORS = ['equals', 'not_equals', 'min', 'max', 'includes'] as const;
export type KnockoutOperator = typeof KNOCKOUT_OPERATORS[number];

export interface KnockoutRule { question: number; operator: KnockoutOperator; value: string }

export interface KnockoutFailure { question: number; questionText: string; answer: string | null; rule: string }

const norm = (s: unknown) => String(s ?? '').trim().toLowerCase();

/** yes/no answers come as yes, y, true, 1 … */
function yesNo(s: unknown): 'yes' | 'no' | null {
  const v = norm(s);
  if (['yes', 'y', 'true', '1'].includes(v)) return 'yes';
  if (['no', 'n', 'false', '0'].includes(v)) return 'no';
  return null;
}

/**
 * Explicit rules, plus an implicit one for each knockout yes/no question without a rule:
 * the answer must match its ideal answer. A knockout question left unanswered fails.
 */
export function evaluateKnockouts(
  questions: ScreeningQuestion[], rules: KnockoutRule[], answers: ScreeningAnswer[],
): KnockoutFailure[] {
  const answerOf = (i: number) => answers.find((a) => a.question === i)?.answer ?? null;
  const failures: KnockoutFailure[] = [];
  const ruled = new Set(rules.map((r) => r.question));

  for (const rule of rules) {
    const q = questions[rule.question];
    if (!q) continue;
    const answer = answerOf(rule.question);
    if (!passes(rule, answer, q.type)) {
      failures.push({ question: rule.question, questionText: q.question, answer, rule: `${rule.operator} ${rule.value}` });
    }
  }
  questions.forEach((q, i) => {
    if (!q.knockout || ruled.has(i)) return;
    const answer = answerOf(i);
    if (answer === null || answer.trim() === '') {
      failures.push({ question: i, questionText: q.question, answer, rule: 'required' });
      return;
    }
    if (q.type === 'yes_no') {
      const ideal = yesNo(q.idealAnswer);
      if (ideal && yesNo(answer) !== ideal) {
        failures.push({ question: i, questionText: q.question, answer, rule: `equals ${ideal}` });
      }
    }
  });
  return failures;
}

export function passes(rule: KnockoutRule, answer: string | null, type: ScreeningQuestion['type']): boolean {
  if (answer === null || answer.trim() === '') return false;
  switch (rule.operator) {
    case 'equals':
      return type === 'yes_no' ? yesNo(answer) === yesNo(rule.value) : norm(answer) === norm(rule.value);
    case 'not_equals':
      return type === 'yes_no' ? yesNo(answer) !== yesNo(rule.value) : norm(answer) !== norm(rule.value);
    case 'min':
    case 'max': {
      const a = Number(answer);
      const v = Number(rule.value);
      if (!Number.isFinite(a) || !Number.isFinite(v)) return false;
      return rule.operator === 'min' ? a >= v : a <= v;
    }
    case 'includes':
      return norm(answer).includes(norm(rule.value));
    default:
      return false;
  }
}

/** Answers checked against the questions: one per question index, trimmed, ≤ 2000 chars. */
export function cleanAnswers(questions: ScreeningQuestion[], answers: ScreeningAnswer[]): ScreeningAnswer[] {
  const seen = new Set<number>();
  const out: ScreeningAnswer[] = [];
  for (const a of answers) {
    if (!Number.isInteger(a.question) || a.question < 0 || a.question >= questions.length || seen.has(a.question)) continue;
    seen.add(a.question);
    out.push({ question: a.question, answer: String(a.answer ?? '').trim().slice(0, 2000) });
  }
  return out.sort((x, y) => x.question - y.question);
}

/** CSV cell: quoted, and neutralised against spreadsheet formula injection. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}
