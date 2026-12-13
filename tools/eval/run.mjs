#!/usr/bin/env node
// Runs the RAG evaluation against a running Knowledge Assistant API.
//
//   1. ingests every document in eval/corpus (an already-ingested document is fine: 409 is ignored)
//   2. asks every question in eval/questions.json in its own conversation
//   3. scores the answers (tools/eval/lib/score.mjs), prints a report and writes JSON
//
// Usage:  EVAL_API=http://localhost:5080 EVAL_TOKEN=<contributor token> node tools/eval/run.mjs [options]
//   --thresholds <file>   fail (exit 1) when a metric is below the minimum in this JSON file
//   --report <file>       write the full JSON report here
//   --questions <file>    default eval/questions.json
//   --corpus <dir>        default eval/corpus
//   --verbose             print every question, not only failures
//
// Use a token for a tenant dedicated to evaluation: the corpus is ingested into that tenant, and
// the token needs Knowledge.Contributor (ingest) which also allows asking questions.

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkThresholds, scoreQuestion, summarize } from './lib/score.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : fallback;
};

const api = (process.env.EVAL_API ?? '').replace(/\/$/, '');
const token = process.env.EVAL_TOKEN ?? '';
if (!api || !token) {
  console.error('Set EVAL_API (base URL) and EVAL_TOKEN (Contributor token).');
  process.exit(2);
}

const corpusDir = resolve(option('--corpus', join(root, 'eval/corpus')));
const questionsFile = resolve(option('--questions', join(root, 'eval/questions.json')));
const verbose = args.includes('--verbose');

async function call(method, path, body) {
  // Retry briefly on 429 so a per-user rate limit slows the run instead of failing it.
  for (let attempt = 0; ; attempt++) {
    const started = performance.now();
    try {
      const response = await fetch(`${api}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (response.status === 429 && attempt < 5) {
        await new Promise((done) => setTimeout(done, 2000 * (attempt + 1)));
        continue;
      }
      const text = await response.text();
      return { status: response.status, body: text ? JSON.parse(text) : null, ms: performance.now() - started };
    } catch (error) {
      return { error: String(error.cause ?? error), ms: performance.now() - started };
    }
  }
}

// 1. Ingest
const documents = readdirSync(corpusDir).filter((name) => name.endsWith('.json')).sort();
for (const name of documents) {
  const result = await call('POST', '/api/v1/documents', JSON.parse(readFileSync(join(corpusDir, name), 'utf8')));
  if (result.error || ![201, 409].includes(result.status)) {
    console.error(`Ingesting ${name} failed: ${result.error ?? `HTTP ${result.status}`} ${JSON.stringify(result.body)}`);
    process.exit(2);
  }
  console.log(`ingested ${name.padEnd(30)} ${result.status === 201 ? `${result.body.chunkCount} chunks` : 'already present'}`);
}

// 2. Ask
const { questions } = JSON.parse(readFileSync(questionsFile, 'utf8'));
const scores = [];
for (const question of questions) {
  const result = await call('POST', '/api/v1/questions', { question: question.question });
  scores.push({ ...scoreQuestion(question, result), question: question.question, ms: Math.round(result.ms) });
}

// 3. Report
const summary = summarize(scores);
const percent = (value) => (value == null ? '  n/a' : `${(value * 100).toFixed(0).padStart(4)}%`);

console.log('\nQuestion results');
for (const score of scores) {
  if (score.pass && !verbose) continue;
  const mark = score.pass ? 'PASS' : 'FAIL';
  console.log(`  ${mark}  ${score.id.padEnd(12)} ${score.outcome.padEnd(22)} ${score.question}`);
  if (!score.pass && score.answer) console.log(`        answer: ${String(score.answer).slice(0, 110).replaceAll('\n', ' ')}`);
  if (score.detail) console.log(`        ${score.detail}`);
}

console.log('\nSummary');
console.log(`  answer accuracy      ${percent(summary.answerAccuracy)}   answerable questions answered correctly, with the right citation`);
console.log(`  answer rate          ${percent(summary.answerRate)}   answerable questions answered at all`);
console.log(`  citation accuracy    ${percent(summary.citationAccuracy)}   answered questions that cite the right file, page and section`);
console.log(`  unknown recall       ${percent(summary.unknownRecall)}   unanswerable questions correctly refused (100% - hallucination rate)`);
console.log(`  unknown precision    ${percent(summary.unknownPrecision)}   "unknown" replies that were right (the rest hid an answer)`);
console.log(`  errors               ${String(summary.errors).padStart(4)}   requests that failed (HTTP/network), not scored as answers`);
console.log('\nBy category');
for (const [category, { total, passed }] of Object.entries(summary.byCategory)) {
  console.log(`  ${category.padEnd(12)} ${passed}/${total}`);
}

const reportPath = option('--report');
if (reportPath) {
  writeFileSync(reportPath, JSON.stringify({ ranAt: new Date().toISOString(), api, summary, scores }, null, 2));
  console.log(`\nreport written to ${reportPath}`);
}

const thresholdsPath = option('--thresholds');
if (thresholdsPath) {
  const failures = checkThresholds(summary, JSON.parse(readFileSync(thresholdsPath, 'utf8')));
  if (failures.length > 0) {
    console.error(`\nBelow thresholds (${thresholdsPath}):\n  ${failures.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`\nAll thresholds met (${thresholdsPath}).`);
}
