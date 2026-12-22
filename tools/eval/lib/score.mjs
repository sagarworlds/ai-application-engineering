// Pure scoring for the RAG evaluation. No I/O: easy to test, and the same code scores every provider.

/** True when the answer text contains every expected fact (case-insensitive). */
export function containsFacts(answer, facts) {
  const haystack = String(answer ?? '').toLowerCase();
  return facts.every((fact) => haystack.includes(fact.toLowerCase()));
}

/**
 * True when some citation points at the expected file and page and, when the question names one,
 * the expected section. Matching on page (not just file) is what makes a citation useful to a reader.
 */
export function citesExpectedSource(citations, expect) {
  return (citations ?? []).some((citation) =>
    citation.fileName === expect.file &&
    citation.pageNumber === expect.page &&
    (expect.section == null || (citation.section ?? '').toLowerCase() === expect.section.toLowerCase()));
}

/**
 * Scores one question against one API result.
 * @param question an entry of questions.json
 * @param result   { status, body, error } where body is the /questions response
 */
export function scoreQuestion(question, result) {
  const base = { id: question.id, category: question.category, answerable: question.answerable };

  if (result.error || result.status !== 200) {
    // A transport or server failure is neither a right nor a wrong answer: report it separately.
    return { ...base, outcome: 'error', pass: false, detail: result.error ?? `HTTP ${result.status}` };
  }

  const { answerFound, answer, citations } = result.body;

  if (!question.answerable) {
    const correct = answerFound === false && citations.length === 0;
    return { ...base, outcome: correct ? 'correct-unknown' : 'hallucinated-answer', pass: correct, answer };
  }

  if (!answerFound) {
    return { ...base, outcome: 'wrongly-unknown', pass: false, answer };
  }

  const cited = citesExpectedSource(citations, question.expect);
  const factsOk = containsFacts(answer, question.expect.facts);
  const outcome = cited && factsOk ? 'correct' : !cited && !factsOk ? 'wrong-source-and-fact' : !cited ? 'wrong-source' : 'wrong-fact';
  return { ...base, outcome, pass: cited && factsOk, cited, factsOk, answer, citations };
}

const rate = (numerator, denominator) => (denominator === 0 ? null : numerator / denominator);

/** Aggregates per-question scores into the headline numbers. */
export function summarize(scores) {
  const answerable = scores.filter((s) => s.answerable);
  const unanswerable = scores.filter((s) => !s.answerable);
  const errors = scores.filter((s) => s.outcome === 'error');
  const answered = answerable.filter((s) => s.outcome !== 'wrongly-unknown' && s.outcome !== 'error');
  const correctUnknown = unanswerable.filter((s) => s.outcome === 'correct-unknown');
  const unknownTotal = correctUnknown.length + answerable.filter((s) => s.outcome === 'wrongly-unknown').length;

  const byCategory = {};
  for (const score of scores) {
    const bucket = (byCategory[score.category] ??= { total: 0, passed: 0 });
    bucket.total += 1;
    if (score.pass) bucket.passed += 1;
  }

  return {
    questions: scores.length,
    errors: errors.length,
    // Of the answerable questions: fully right (answered, correct source, correct fact).
    answerAccuracy: rate(answerable.filter((s) => s.pass).length, answerable.length),
    // Of the answerable questions the system answered: how often it cited the right place.
    citationAccuracy: rate(answered.filter((s) => s.cited).length, answered.length),
    // Of the answerable questions: how often it answered at all (the rest are wrongly "unknown").
    answerRate: rate(answered.length, answerable.length),
    // Of the unanswerable questions: how often it correctly refused (1 - hallucination rate).
    unknownRecall: rate(correctUnknown.length, unanswerable.length),
    // Of the times it said "unknown": how often that was right (the rest were answerable questions).
    unknownPrecision: rate(correctUnknown.length, unknownTotal),
    byCategory,
  };
}

/** Compares a summary with minimum thresholds; returns the list of failed expectations. */
export function checkThresholds(summary, thresholds) {
  const failures = [];
  for (const [metric, minimum] of Object.entries(thresholds)) {
    if (metric === 'maxErrors') {
      if (summary.errors > minimum) failures.push(`errors ${summary.errors} > allowed ${minimum}`);
      continue;
    }
    const value = summary[metric];
    if (value == null || value < minimum) failures.push(`${metric} ${value == null ? 'n/a' : value.toFixed(3)} < required ${minimum}`);
  }
  return failures;
}
