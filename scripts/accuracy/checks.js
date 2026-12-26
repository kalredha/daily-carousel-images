'use strict';
// Pure check functions. Each returns an array of findings:
//   { level: 'fail' | 'warn', code: string, where: string, detail: string }
// A story with any 'fail' is dropped by gate.js. 'warn' goes to the review sheet.

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

function normDigits(s) {
  return String(s).replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
}

// Canonical numeric tokens: "1,575" -> "1575", "6.96bn" -> "6.96", "+27%" -> "27".
function numbers(text) {
  const t = normDigits(text);
  const out = [];
  const re = /\d[\d,]*(?:\.\d+)?/g;
  let m;
  while ((m = re.exec(t))) out.push(m[0].replace(/,/g, ''));
  return out;
}

function chartText(chart) {
  if (!chart) return '';
  const parts = [];
  const walk = (v) => {
    if (v == null) return;
    if (typeof v === 'object') Object.values(v).forEach(walk);
    else parts.push(String(v));
  };
  walk(chart);
  return parts.join(' ');
}

// 1. Every number in the title, bullets and chart must appear in the source text.
//    Titles may round a source figure only when story.allow_numbers lists it, with a reason.
function checkNumbersInSource(story, sourceTexts, policy) {
  const findings = [];
  const srcFull = sourceTexts.join('\n');
  const srcSet = new Set(numbers(srcFull));
  const allowed = new Set(story.allow_numbers || []);

  const fields = [
    ['title', story.title || ''],
    ...(story.bullets || []).map((b, i) => [`bullet ${i + 1}`, b]),
    ['chart', chartText(story.chart)],
  ];
  for (const [where, text] of fields) {
    for (const n of numbers(text)) {
      if (srcSet.has(n) || allowed.has(n)) continue;
      findings.push({ level: 'fail', code: 'number_not_in_source', where, detail: `"${n}" not found in any source text` });
    }
  }

  // Warn when a number that is not in the source appears to be a derived figure
  // (sum, difference, or ratio of two source figures). Derived numbers break "never compute".
  const srcNums = [...srcSet].map(Number).filter((x) => Number.isFinite(x) && x !== 0).slice(0, 40);
  const tol = policy.computed_check_tolerance ?? 0.5;
  // Candidate derived values: pair differences and ratios, and sums of up to three figures.
  const derived = [];
  for (let i = 0; i < srcNums.length; i++) {
    for (let j = 0; j < srcNums.length; j++) {
      if (i === j) continue;
      derived.push({ v: srcNums[i] + srcNums[j], how: `sum of ${srcNums[i]} and ${srcNums[j]}` });
      derived.push({ v: srcNums[i] - srcNums[j], how: `difference of ${srcNums[i]} and ${srcNums[j]}` });
      derived.push({ v: (srcNums[i] / srcNums[j]) * 100, how: `ratio of ${srcNums[i]} to ${srcNums[j]}` });
    }
  }
  for (let i = 0; i < srcNums.length; i++) {
    for (let j = i + 1; j < srcNums.length; j++) {
      for (let k = j + 1; k < srcNums.length; k++) {
        derived.push({ v: srcNums[i] + srcNums[j] + srcNums[k], how: `sum of ${srcNums[i]}, ${srcNums[j]} and ${srcNums[k]}` });
      }
    }
  }
  for (const [where, text] of fields) {
    for (const n of numbers(text)) {
      if (srcSet.has(n) || allowed.has(n)) continue;
      const target = Number(n);
      const hit = derived.find((d) => Math.abs(d.v - target) <= tol);
      if (hit) findings.push({ level: 'warn', code: 'may_be_derived', where, detail: `"${n}" is close to a ${hit.how}; confirm the article states it` });
    }
  }
  return findings;
}

// 2. A figure stated only as an example in the source (e.g. "hypothetical" mortgage) must not be reported as fact.
function checkExampleFigures(story, sourceTexts, policy) {
  const findings = [];
  const words = (policy.example_words || []).map((w) => w.toLowerCase());
  const win = policy.example_window_chars ?? 150;
  const bulletsAndTitle = [story.title || '', ...(story.bullets || [])].join(' ');
  for (const n of new Set(numbers(bulletsAndTitle))) {
    for (const src of sourceTexts) {
      const norm = normDigits(src);
      let idx = norm.indexOf(n);
      while (idx !== -1) {
        const around = norm.slice(Math.max(0, idx - win), idx + n.length + win).toLowerCase();
        if (words.some((w) => around.includes(w))) {
          findings.push({ level: 'warn', code: 'example_figure', where: n, detail: `"${n}" appears near example wording in the source; confirm it is a stated fact` });
          return findings;
        }
        idx = norm.indexOf(n, idx + 1);
      }
    }
  }
  return findings;
}

// 3. Forbidden labels, forms and currencies.
function checkForbidden(story, policy) {
  const findings = [];
  const text = [story.title || '', ...(story.bullets || [])].join(' ');
  for (const term of policy.forbidden_terms || []) {
    if (text.includes(term)) findings.push({ level: 'fail', code: 'forbidden_term', where: 'text', detail: `contains "${term}"` });
  }
  return findings;
}

// 4. Sources: authorised domain, enough sources, at least one independent (non-developer) source.
function checkSources(story, policy, devDomains, newsDomains) {
  const findings = [];
  const sources = story.sources || [];
  if (sources.length < (policy.min_total_sources ?? 2)) {
    findings.push({ level: 'fail', code: 'too_few_sources', where: 'sources', detail: `${sources.length} source(s); need ${policy.min_total_sources ?? 2}` });
  }
  const isDeveloper = (s) => {
    const d = (s.domain || '').toLowerCase();
    return devDomains.some((x) => d === x || d.endsWith('.' + x)) || /press-release/i.test(s.url || '');
  };
  for (const s of sources) {
    const d = (s.domain || '').toLowerCase();
    if (!newsDomains.some((x) => d === x || d.endsWith('.' + x))) {
      findings.push({ level: 'fail', code: 'domain_not_authorised', where: s.url || d, detail: `${d} is not on the news list` });
    }
  }
  const independent = sources.filter((s) => !isDeveloper(s));
  if (independent.length < (policy.min_independent_sources ?? 1)) {
    findings.push({ level: 'fail', code: 'no_independent_source', where: 'sources', detail: 'all sources are developer or press-release copies' });
  }
  const dupDomains = new Set(sources.map((s) => (s.domain || '').toLowerCase()));
  if (sources.length > 1 && dupDomains.size === 1) {
    findings.push({ level: 'warn', code: 'same_outlet_only', where: 'sources', detail: 'all sources are from one domain' });
  }
  return findings;
}

// 5. Photo and visual rules.
function checkVisual(story, policy, newsDomains) {
  const findings = [];
  const v = story.visual || {};
  if (v.credit_on_slide) {
    findings.push({ level: 'fail', code: 'credit_on_slide', where: 'visual', detail: 'credit line is shown on the slide; credits go in the log only' });
  }
  if (v.type === 'photo') {
    const d = (v.source_domain || '').toLowerCase();
    if (!newsDomains.some((x) => d === x || d.endsWith('.' + x))) {
      findings.push({ level: 'fail', code: 'photo_domain_not_authorised', where: 'visual', detail: `${d || 'no domain'}` });
    }
    if (v.kind === 'library' && v.place_confirmed !== true) {
      findings.push({ level: 'fail', code: 'library_photo_place_unconfirmed', where: 'visual', detail: 'library photo of a place the story does not name' });
    }
    if (v.kind === 'article' && !v.credit_read) {
      findings.push({ level: 'warn', code: 'no_credit_read', where: 'visual', detail: 'no credit line read from the article; log must say "no credit shown"' });
    }
    if (/CC BY/i.test(v.license || '')) {
      const pol = policy.cc_by_policy || 'undecided';
      if (pol === 'undecided') {
        findings.push({ level: 'warn', code: 'cc_by_decision_pending', where: 'visual', detail: 'CC BY needs attribution; policy not yet decided' });
      } else if (pol === 'drop') {
        findings.push({ level: 'fail', code: 'cc_by_dropped', where: 'visual', detail: 'CC BY photos are not used under current policy' });
      } else if (pol === 'require_on_slide' && !v.credit_on_slide) {
        findings.push({ level: 'fail', code: 'cc_by_credit_missing', where: 'visual', detail: 'CC BY credit must appear on the slide under current policy' });
      }
    }
  }
  return findings;
}

// 6. Repeats against the ledger of kept stories.
//    Hard fail: same URL already kept inside the window with no new figure.
//    Warn: entity keywords overlap with a recent kept story (possible repeat of the same news).
function checkRepeats(story, ledger, runDate, policy) {
  const findings = [];
  const start = shiftDays(runDate, -(policy.repeat_window_days ?? 14));
  const recent = ledger.filter((e) => e.date >= start && e.date <= runDate);
  const url = normUrl(story.url || '');
  const nums = new Set(numbers([story.title || '', ...(story.bullets || [])].join(' ')));
  for (const e of recent) {
    if (normUrl(e.url) === url) {
      const newNums = [...nums].filter((n) => !(e.numbers || []).includes(n));
      if (newNums.length === 0) {
        findings.push({ level: 'fail', code: 'repeat_same_url', where: 'story', detail: `same URL kept on ${e.date} (run ${e.run}) with no new figure` });
      } else if (!story.update) {
        findings.push({ level: 'fail', code: 'repeat_needs_update_flag', where: 'story', detail: `same URL kept on ${e.date}; mark as update and list what is new: ${newNums.join(', ')}` });
      }
      continue;
    }
    const overlap = (story.keywords_en || []).filter((k) => (e.keywords_en || []).includes(k));
    if (overlap.length >= (policy.entity_overlap_min ?? 2)) {
      findings.push({ level: 'warn', code: 'possible_repeat', where: 'story', detail: `shares ${overlap.join(', ')} with ${e.url} (${e.date})` });
    }
  }
  return findings;
}

function normUrl(u) {
  return String(u).trim().replace(/^https?:\/\/(www\.)?/i, '').replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
}

function shiftDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

module.exports = {
  normDigits, numbers, chartText,
  checkNumbersInSource, checkExampleFigures, checkForbidden,
  checkSources, checkVisual, checkRepeats, normUrl, shiftDays,
};
