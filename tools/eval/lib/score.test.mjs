import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkThresholds, citesExpectedSource, containsFacts, scoreQuestion, summarize } from './score.mjs';

const answerable = {
  id: 'q1', category: 'direct', answerable: true,
  expect: { file: 'travel.pdf', page: 2, section: 'Booking', facts: ['14'] },
};
const unanswerable = { id: 'u1', category: 'near-miss', answerable: false };
const citation = (overrides = {}) => ({ fileName: 'travel.pdf', pageNumber: 2, section: 'Booking', ...overrides });
const ok = (body) => ({ status: 200, body });

test('containsFacts is case-insensitive and needs every fact', () => {
  assert.equal(containsFacts('Book 14 DAYS ahead', ['14', 'days']), true);
  assert.equal(containsFacts('Book 14 days ahead', ['14', 'weeks']), false);
  assert.equal(containsFacts(undefined, ['14']), false);
});

test('citesExpectedSource requires file and page, and section when one is expected', () => {
  const expect = answerable.expect;
  assert.equal(citesExpectedSource([citation()], expect), true);
  assert.equal(citesExpectedSource([citation({ pageNumber: 3 })], expect), false);
  assert.equal(citesExpectedSource([citation({ fileName: 'other.pdf' })], expect), false);
  assert.equal(citesExpectedSource([citation({ section: 'Meals' })], expect), false);
  assert.equal(citesExpectedSource([citation({ section: 'booking' })], expect), true);
  assert.equal(citesExpectedSource([citation({ section: null })], { ...expect, section: null }), true);
  assert.equal(citesExpectedSource([], expect), false);
});

test('scoreQuestion classifies answerable outcomes', () => {
  const found = (answer, citations) => ok({ answerFound: true, answer, citations });
  assert.equal(scoreQuestion(answerable, found('14 days [1]', [citation()])).outcome, 'correct');
  assert.equal(scoreQuestion(answerable, found('30 days [1]', [citation()])).outcome, 'wrong-fact');
  assert.equal(scoreQuestion(answerable, found('14 days [1]', [citation({ pageNumber: 9 })])).outcome, 'wrong-source');
  assert.equal(scoreQuestion(answerable, found('30 days [1]', [citation({ pageNumber: 9 })])).outcome, 'wrong-source-and-fact');
  assert.equal(scoreQuestion(answerable, ok({ answerFound: false, answer: 'unknown', citations: [] })).outcome, 'wrongly-unknown');
});

test('scoreQuestion classifies unanswerable outcomes', () => {
  assert.equal(scoreQuestion(unanswerable, ok({ answerFound: false, answer: 'unknown', citations: [] })).pass, true);
  const hallucinated = scoreQuestion(unanswerable, ok({ answerFound: true, answer: 'x', citations: [citation()] }));
  assert.equal(hallucinated.outcome, 'hallucinated-answer');
  assert.equal(hallucinated.pass, false);
});

test('transport and server failures are errors, not wrong answers', () => {
  assert.equal(scoreQuestion(answerable, { status: 503 }).outcome, 'error');
  assert.equal(scoreQuestion(answerable, { error: 'ECONNREFUSED' }).outcome, 'error');
});

test('summarize computes accuracy, citation accuracy, unknown precision and recall', () => {
  const scores = [
    { id: 'a', category: 'direct', answerable: true, outcome: 'correct', pass: true, cited: true },
    { id: 'b', category: 'direct', answerable: true, outcome: 'wrong-source', pass: false, cited: false },
    { id: 'c', category: 'paraphrase', answerable: true, outcome: 'wrongly-unknown', pass: false },
    { id: 'd', category: 'near-miss', answerable: false, outcome: 'correct-unknown', pass: true },
    { id: 'e', category: 'near-miss', answerable: false, outcome: 'hallucinated-answer', pass: false },
  ];

  const summary = summarize(scores);

  assert.equal(summary.answerAccuracy, 1 / 3);
  assert.equal(summary.answerRate, 2 / 3);
  assert.equal(summary.citationAccuracy, 1 / 2);
  assert.equal(summary.unknownRecall, 1 / 2);
  assert.equal(summary.unknownPrecision, 1 / 2); // 1 right "unknown" out of 2 ("c" was wrongly unknown)
  assert.deepEqual(summary.byCategory.direct, { total: 2, passed: 1 });
});

test('summarize returns null rates instead of dividing by zero', () => {
  const summary = summarize([{ id: 'a', category: 'x', answerable: true, outcome: 'error', pass: false }]);

  assert.equal(summary.citationAccuracy, null);
  assert.equal(summary.unknownRecall, null);
});

test('checkThresholds lists every unmet expectation', () => {
  const summary = { answerAccuracy: 0.8, unknownRecall: 0.5, citationAccuracy: null, errors: 2 };

  const failures = checkThresholds(summary, { answerAccuracy: 0.75, unknownRecall: 0.9, citationAccuracy: 0.5, maxErrors: 0 });

  assert.equal(failures.length, 3);
  assert.match(failures.join('\n'), /unknownRecall 0\.500 < required 0\.9/);
  assert.match(failures.join('\n'), /citationAccuracy n\/a/);
  assert.match(failures.join('\n'), /errors 2 > allowed 0/);
});
