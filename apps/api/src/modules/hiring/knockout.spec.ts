import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { cleanAnswers, csvCell, evaluateKnockouts, type ScreeningQuestion } from './knockout';
import { normalizeScreening } from './screening-model';

const questions: ScreeningQuestion[] = [
  { question: 'Do you hold a valid HGV licence?', type: 'yes_no', options: [], knockout: true, idealAnswer: 'Yes' },
  { question: 'Years of welding experience?', type: 'number', options: [], knockout: false, idealAnswer: '3+' },
  { question: 'Which city?', type: 'short_text', options: [], knockout: false, idealAnswer: '' },
];

describe('evaluateKnockouts', () => {
  it('passes a candidate who meets every rule', () => {
    const answers = [{ question: 0, answer: 'yes' }, { question: 1, answer: '5' }];
    assert.deepEqual(evaluateKnockouts(questions, [{ question: 1, operator: 'min', value: '3' }], answers), []);
  });
  it('fails an implicit yes/no knockout and an explicit minimum', () => {
    const answers = [{ question: 0, answer: 'No' }, { question: 1, answer: '1' }];
    const failures = evaluateKnockouts(questions, [{ question: 1, operator: 'min', value: '3' }], answers);
    assert.deepEqual(failures.map((f) => [f.question, f.rule]), [[1, 'min 3'], [0, 'equals yes']]);
  });
  it('treats an unanswered knockout question as a failure', () => {
    assert.equal(evaluateKnockouts(questions, [], [])[0].rule, 'required');
  });
  it('ignores rules about questions that do not exist', () => {
    assert.deepEqual(evaluateKnockouts(questions, [{ question: 9, operator: 'equals', value: 'x' }], [{ question: 0, answer: 'y' }]), []);
  });
  it('matches text case-insensitively', () => {
    const answers = [{ question: 0, answer: 'yes' }, { question: 2, answer: ' Chennai ' }];
    assert.deepEqual(evaluateKnockouts(questions, [{ question: 2, operator: 'includes', value: 'chennai' }], answers), []);
  });
});

describe('cleanAnswers', () => {
  it('keeps one answer per real question, in order', () => {
    const out = cleanAnswers(questions, [
      { question: 2, answer: ' Pune ' }, { question: 0, answer: 'Yes' }, { question: 0, answer: 'No' }, { question: 7, answer: 'x' },
    ]);
    assert.deepEqual(out, [{ question: 0, answer: 'Yes' }, { question: 2, answer: 'Pune' }]);
  });
});

describe('csvCell', () => {
  it('quotes and defuses spreadsheet formulas', () => {
    assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
    assert.equal(csvCell(null), '""');
    assert.equal(csvCell(7), '"7"');
  });
});

describe('normalizeScreening', () => {
  it('clamps the score, fills a missing fit and defaults an unknown decision to hold', () => {
    const r = normalizeScreening({ score: 140, decision: 'hire' as never, strengths: ['a', 3 as never] });
    assert.equal(r.score, 100);
    assert.equal(r.fit, 'strong');
    assert.equal(r.decision, 'hold');
    assert.deepEqual(r.strengths, ['a']);
  });
});
