# Evaluation

Tests prove the mechanics (a citation maps to a retrieved chunk). They do not prove answers are *right*.
The evaluation answers that: it asks a fixed set of questions about a fixed set of documents and scores
what comes back.

```bash
scripts/eval.sh
```

That starts the API and the mock model provider, ingests `eval/corpus`, asks every question in
`eval/questions.json`, prints a report and exits non-zero when a metric drops below
`eval/thresholds-mock.json`.

## What is in it

| File | Contents |
|---|---|
| `eval/corpus/*.json` | Five invented company documents (travel, remote work, expenses, IT security, HR benefits), 2–3 pages each, in the ingestion request format |
| `eval/questions.json` | 32 questions: 24 answerable, 8 not |
| `eval/thresholds-mock.json` | Minimum metrics for the mock stack (a regression gate) |
| `tools/eval/lib/score.mjs` | Scoring, with unit tests (`node --test "tools/eval/**/*.test.mjs"`) |
| `tools/eval/run.mjs` | Ingests, asks, scores, reports |

Question categories: `direct` (wording close to the document), `paraphrase` (different wording),
`reasoning` (needs a comparison, e.g. which approval level a 3,000 euro claim falls into), `unrelated`
(nothing to do with the documents) and `near-miss` (sounds covered but is not: "notice period *after*
probation" when only the period *during* probation is written down). Near-misses are the hard cases for
any grounded assistant.

## Metrics

| Metric | Definition | Reads as |
|---|---|---|
| answer accuracy | answerable questions that were answered, cited the expected file, page and section, and contained every expected fact | the headline number |
| answer rate | answerable questions that were answered at all | low means the assistant is too cautious |
| citation accuracy | answered questions that cite the expected source | whether a reader can verify the answer |
| unknown recall | unanswerable questions that got the fixed "not enough information" reply | 100% minus the hallucination rate |
| unknown precision | "unknown" replies that were correct | low means answers are being withheld |
| errors | requests that failed (HTTP or network) | not scored as right or wrong |

Answer correctness is checked by looking for expected facts (`"14"`, `"department head"`) in the answer,
not by judging prose. That is deliberately simple and reproducible; it can miss a correct answer phrased
unexpectedly, so read the failures list, not only the percentages.

## Baseline on the mock provider

| Metric | Value |
|---|---|
| answer accuracy | 88% (21 of 24) |
| answer rate | 92% |
| citation accuracy | 100% |
| unknown recall | 75% (6 of 8) |
| unknown precision | 75% |

**These numbers describe the mock, not a model.** `tools/mock-llm` embeds text as hashed words and answers
by quoting the best-matching sentence, so it cannot handle wording it has no overlap with and answers
near-misses whenever the words line up. What the baseline *is* good for: it is deterministic (two runs give
identical results), so any change to chunking, retrieval, the prompt builder or the validation that moves
these numbers is a real effect of that change. CI runs it as a regression gate.

## Running against a real provider

1. Start the API with your provider settings (see the README, "Using a real model").
2. Create a Contributor token for a tenant used only for evaluation: the corpus is ingested into it.
3. Run:

```bash
EVAL_API=http://localhost:5080 EVAL_TOKEN=<token> scripts/eval.sh --report eval-report.json
```

The per-user rate limit (`RateLimiting:ModelRequestsPerMinute`, default 60) applies: the run is about 40
model-backed calls, and the runner backs off and retries on 429.

Expect different numbers from the mock, in both directions. Then:

- Tune `Retrieval:MinScore` first. It decides when a question gets "unknown" without calling the model, and
  its right value depends on the embedding model. Rerun after each change.
- Write thresholds for that provider in your own file and pass `--thresholds`. Do not reuse
  `thresholds-mock.json`.
- Add questions that reflect your real documents. 32 questions is enough to catch regressions, not to
  claim a quality level.

## Extending the set

Add a document to `eval/corpus` and questions to `eval/questions.json`; each answerable question names the
file, page, section and facts that must appear. Keep facts unique to one place in the corpus so a wrong
source cannot give a right answer by accident. Run `scripts/eval.sh --verbose` to see every result.
