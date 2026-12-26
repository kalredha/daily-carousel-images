#!/usr/bin/env node
'use strict';
// Accuracy gate for one daily run.
//
// Usage:
//   node scripts/accuracy/gate.js <runDir> [--ledger ledger/ledger.jsonl] [--commit-ledger] [--check-branch]
//
// <runDir> is e.g. daily-carousel/2026-12-27 and must contain:
//   stories.json            array of stories (see README section "Story record")
//   sources/<file>.md       scraped article text, one file per source, named in story.sources[].file
//
// Outputs in <runDir>:
//   check-report.json       every finding per story, with pass/fail
//   review.md               one-page review sheet for the human approver
//   stories.kept.json       stories that passed (no 'fail' findings), in ranked order
//   manifest.json           sha256 of every file in the run folder, for the email self-check
//
// --commit-ledger writes kept stories to ledger-entries.jsonl in the run folder (see README).
// --check-branch confirms origin has the run/<date> branch (needs network and git).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const C = require('./checks');

const ROOT = path.resolve(__dirname, '..', '..');
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);

function readJson(p, d) {
  if (!fs.existsSync(p)) return d;
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function readLedger(p) {
  if (!fs.existsSync(p)) return [];
  return fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function walk(dir) {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

// Second-pass verifier output (config/verifier-prompt.md) saved as verifier/<index>.txt.
// A VERDICT: FAIL line drops the story. Missing output is a warning, so a skipped verifier is visible.
function verifierFindings(runDir, index) {
  const f = path.join(runDir, 'verifier', `${index}.txt`);
  if (!fs.existsSync(f)) return [{ level: 'warn', code: 'no_verifier_output', where: 'verifier', detail: 'second-pass verifier did not run for this story' }];
  const text = fs.readFileSync(f, 'utf8');
  const m = text.match(/VERDICT:\s*(PASS|FAIL)/i);
  if (!m) return [{ level: 'fail', code: 'verifier_no_verdict', where: 'verifier', detail: 'verifier file has no VERDICT line' }];
  if (m[1].toUpperCase() === 'FAIL') return [{ level: 'fail', code: 'verifier_fail', where: 'verifier', detail: (text.match(/VERDICT:.*$/m) || ['VERDICT: FAIL'])[0] }];
  return [];
}

function checkStory(story, idx, ctx) {
  const sourceTexts = (story.sources || []).map((s) => {
    const f = path.join(ctx.runDir, 'sources', s.file || '');
    return s.file && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
  });
  const missing = (story.sources || []).filter((s, i) => !sourceTexts[i]).map((s) => s.url);

  const findings = [
    ...(missing.length ? [{ level: 'fail', code: 'source_text_missing', where: 'sources', detail: missing.join(' ') }] : []),
    ...C.checkNumbersInSource(story, sourceTexts, ctx.policy),
    ...C.checkExampleFigures(story, sourceTexts, ctx.policy),
    ...C.checkForbidden(story, ctx.policy),
    ...C.checkSources(story, ctx.policy, ctx.devDomains, ctx.newsDomains),
    ...C.checkVisual(story, ctx.policy, ctx.newsDomains),
    ...C.checkRepeats(story, ctx.ledger, ctx.runDate, ctx.policy),
    ...verifierFindings(ctx.runDir, idx + 1),
  ];
  const failed = findings.some((f) => f.level === 'fail');
  return { index: idx + 1, title: story.title || '', url: story.url || '', failed, findings };
}

function reviewMarkdown(runDate, results, stories) {
  const lines = [`# Review sheet, ${runDate}`, ''];
  const kept = results.filter((r) => !r.failed).length;
  lines.push(`Kept ${kept} of ${results.length}. Nothing is posted until you approve this batch.`, '');
  lines.push('| # | Story | Result | Notes |', '|---|---|---|---|');
  for (const r of results) {
    const notes = r.findings.map((f) => `${f.level.toUpperCase()} ${f.code}: ${f.detail}`).join('; ') || 'clean';
    const res = r.failed ? 'DROPPED' : 'kept';
    lines.push(`| ${r.index} | ${r.title.replace(/\|/g, '/')} | ${res} | ${notes.replace(/\|/g, '/')} |`);
  }
  lines.push('', 'Source list per story:');
  results.forEach((r) => {
    const s = stories[r.index - 1];
    lines.push(`- ${r.index}. ${(s.sources || []).map((x) => `${x.domain} ${x.url}`).join(' | ')}`);
  });
  return lines.join('\n') + '\n';
}

function checkBranch(runDate) {
  try {
    const out = execFileSync('git', ['ls-remote', '--heads', 'origin', `run/${runDate}`], { cwd: ROOT, encoding: 'utf8' });
    return { ok: out.trim().length > 0, detail: out.trim() || 'branch not found on origin' };
  } catch (e) {
    return { ok: false, detail: String(e.message).split('\n')[0] };
  }
}

function main() {
  const runDir = path.resolve(args[0] || '');
  if (!args[0] || !fs.existsSync(path.join(runDir, 'stories.json'))) {
    console.error('usage: gate.js <runDir> (must contain stories.json)');
    process.exit(2);
  }
  const runDate = path.basename(runDir);
  const policy = readJson(path.join(ROOT, 'config', 'accuracy-policy.json'), {});
  const devDomains = readJson(path.join(ROOT, 'config', 'developer-domains.json'), { domains: [] }).domains;
  const newsDomains = readJson(path.join(ROOT, 'config', 'authorized-sources.json'), { domains: [] }).domains;
  const ledgerPath = path.resolve(ROOT, opt('--ledger', 'ledger/ledger.jsonl'));
  const ledger = readLedger(ledgerPath);
  const stories = readJson(path.join(runDir, 'stories.json'), []);

  const ctx = { runDir, runDate, policy, devDomains, newsDomains, ledger };
  const results = stories.map((s, i) => checkStory(s, i, ctx));
  const kept = stories.filter((_, i) => !results[i].failed);

  const report = { runDate, stories: results, kept: kept.length, dropped: results.length - kept.length };
  if (flag('--check-branch')) report.branch = checkBranch(runDate);

  fs.writeFileSync(path.join(runDir, 'check-report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(runDir, 'review.md'), reviewMarkdown(runDate, results, stories));
  fs.writeFileSync(path.join(runDir, 'stories.kept.json'), JSON.stringify(kept, null, 2));

  // --commit-ledger writes the kept stories to --ledger-out (default: <runDir>/ledger-entries.jsonl).
  // The input ledger (--ledger) is never written, so a run's history is built from main plus run branches.
  if (flag('--commit-ledger')) {
    const entries = kept.map((s) => ({
      date: runDate,
      run: runDate,
      url: s.url,
      numbers: [...new Set(C.numbers([s.title || '', ...(s.bullets || [])].join(' ')))],
      keywords_en: s.keywords_en || [],
    }));
    const outPath = path.resolve(opt('--ledger-out', path.join(runDir, 'ledger-entries.jsonl')));
    fs.writeFileSync(outPath, entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : ''));
    console.log(`ledger: wrote ${entries.length} entries to ${path.relative(ROOT, outPath)}`);
  }

  // Manifest is written last so it covers the report files too (manifest itself excluded).
  const manifest = {};
  for (const f of walk(runDir)) {
    if (path.basename(f) === 'manifest.json') continue;
    manifest[path.relative(runDir, f)] = sha256(f);
  }
  fs.writeFileSync(path.join(runDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  for (const r of results) {
    const tag = r.failed ? 'DROP' : 'KEEP';
    const fails = r.findings.filter((f) => f.level === 'fail').map((f) => f.code);
    console.log(`${tag} ${r.index}. ${r.title.slice(0, 60)}${fails.length ? '  [' + fails.join(', ') + ']' : ''}`);
  }
  console.log(`kept ${kept.length} of ${results.length}. Review: ${path.join(path.relative(ROOT, runDir), 'review.md')}`);
  if (kept.length === 0) process.exit(3);
}

if (require.main === module) main();

module.exports = { checkStory, reviewMarkdown };
