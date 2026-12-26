'use strict';
// Golden tests. Each case is a real failure from the 24-26 Dec 2026 runs (see logs),
// or a clean story that must pass. Run: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const C = require('../scripts/accuracy/checks');
const { checkStory } = require('../scripts/accuracy/gate');

const root = path.resolve(__dirname, '..');
const policy = JSON.parse(fs.readFileSync(path.join(root, 'config', 'accuracy-policy.json'), 'utf8'));
const devDomains = JSON.parse(fs.readFileSync(path.join(root, 'config', 'developer-domains.json'), 'utf8')).domains;
const newsDomains = JSON.parse(fs.readFileSync(path.join(root, 'config', 'authorized-sources.json'), 'utf8')).domains;

const codes = (findings, level) => findings.filter((f) => !level || f.level === level).map((f) => f.code);
const ctx = (ledger = [], runDate = '2026-12-26') => ({ policy, devDomains, newsDomains, ledger, runDate });

test('25 Dec: headline 16.67bn is not stated in the source and is a sum of its parts', () => {
  const src = ['Sales reached AED 6.96bn across 2,336 transactions.', 'Gifts were AED 6.38bn.', 'Mortgages totalled AED 3.31bn.'];
  const story = { title: 'Dubai transactions hit AED 16.67bn', bullets: ['Sales AED 6.96bn'], sources: [] };
  const f = C.checkNumbersInSource(story, src, policy);
  assert.ok(codes(f, 'fail').includes('number_not_in_source'), 'headline number must fail');
  assert.ok(codes(f, 'warn').includes('may_be_derived'), 'sum of parts must warn');
});

test('26 Dec: same Naia Island URL kept on 23 Dec with the same figures is a repeat and fails', () => {
  const ledger = [{ date: '2026-12-23', run: '2026-12-23', url: 'https://www.arabianbusiness.com/real-estate/shamals-naia-island-dubai-surpasses-3bn-in-sales', numbers: ['11', '4', '2027', '2030', '30', '40'], keywords_en: ['naia island'] }];
  const story = {
    url: 'https://www.arabianbusiness.com/real-estate/shamals-naia-island-dubai-surpasses-3bn-in-sales',
    title: 'Naia Island passes AED 11bn in sales', bullets: ['AED 11bn total'], keywords_en: ['naia island', 'shamal'],
  };
  const f = C.checkRepeats(story, ledger, '2026-12-26', policy);
  assert.ok(codes(f, 'fail').includes('repeat_same_url') || codes(f, 'fail').includes('repeat_needs_update_flag'));
});

test('a real follow-up with a new figure is allowed when marked as an update', () => {
  const ledger = [{ date: '2026-12-23', run: '2026-12-23', url: 'https://x.ae/a', numbers: ['11'], keywords_en: [] }];
  const story = { url: 'https://x.ae/a', title: 'Sales reach AED 12bn', bullets: ['New figure 12'], update: true, keywords_en: [] };
  assert.equal(codes(C.checkRepeats(story, ledger, '2026-12-26', policy), 'fail').length, 0);
});

test('overlapping topic from another outlet warns as a possible repeat', () => {
  const ledger = [{ date: '2026-12-25', run: '2026-12-25', url: 'https://www.arabianbusiness.com/x', numbers: [], keywords_en: ['al mustaqbal', 'difc', 'traffic'] }];
  const story = { url: 'https://www.thenationalnews.com/y', title: 't', bullets: [], keywords_en: ['al mustaqbal', 'difc'] };
  assert.ok(codes(C.checkRepeats(story, ledger, '2026-12-26', policy), 'warn').includes('possible_repeat'));
});

test('press-release copies from one developer are not an independent source', () => {
  const story = {
    sources: [
      { url: 'https://www.zawya.com/en/press-release/companies-news/mallside', domain: 'zawya.com' },
      { url: 'https://www.rdhuae.com/news/mallside', domain: 'rdhuae.com' },
    ],
  };
  assert.ok(codes(C.checkSources(story, policy, devDomains, newsDomains), 'fail').includes('no_independent_source'));
});

test('library photo of a place the story does not name is dropped', () => {
  const story = { visual: { type: 'photo', kind: 'library', source_domain: 'commons.wikimedia.org', place_confirmed: false } };
  assert.ok(codes(C.checkVisual(story, policy, newsDomains), 'fail').includes('library_photo_place_unconfirmed'));
});

test('CC BY photo is dropped under the current policy (decided 2026-12-27)', () => {
  const v = { visual: { type: 'photo', kind: 'library', source_domain: 'commons.wikimedia.org', place_confirmed: true, license: 'CC BY 3.0' } };
  assert.equal(policy.cc_by_policy, 'drop');
  assert.ok(codes(C.checkVisual(v, policy, newsDomains), 'fail').includes('cc_by_dropped'));
  const undecided = { ...policy, cc_by_policy: 'undecided' };
  assert.ok(codes(C.checkVisual(v, undecided, newsDomains), 'warn').includes('cc_by_decision_pending'));
});

test('a credit shown on the slide fails (25 Dec and 26 Dec logs disagree on this)', () => {
  const story = { visual: { type: 'photo', kind: 'article', source_domain: 'zawya.com', credit_read: 'Image Courtesy: Royal Development Holding', credit_on_slide: true } };
  assert.ok(codes(C.checkVisual(story, policy, newsDomains), 'fail').includes('credit_on_slide'));
});

test('a title that rounds a source figure fails unless the rounding is declared', () => {
  const src = ['Sales AED 6.96bn this week.'];
  const base = { title: 'Sales lead at AED 7bn', bullets: ['Sales AED 6.96bn'] };
  assert.ok(codes(C.checkNumbersInSource(base, src, policy), 'fail').includes('number_not_in_source'));
  const declared = { ...base, allow_numbers: ['7'] };
  assert.equal(codes(C.checkNumbersInSource(declared, src, policy), 'fail').length, 0);
});

test('Arabic-Indic digits match Western digits in the source', () => {
  const src = ['The project has 1575 units.'];
  const story = { title: 'مشروع فيه ١٥٧٥ وحدة', bullets: [] };
  assert.equal(codes(C.checkNumbersInSource(story, src, policy), 'fail').length, 0);
});

test('a figure the source gives only as a hypothetical example warns', () => {
  const src = ['For a hypothetical AED 1.5m loan at 4%, the monthly rise would be AED 209.'];
  const story = { title: 'AED 209 more each month', bullets: ['AED 209 a month'] };
  assert.ok(codes(C.checkExampleFigures(story, src, policy), 'warn').includes('example_figure'));
});

test('forbidden labels and the wrong Arabic spelling of a developer fail', () => {
  const story = { title: 'الميزة الأولى', bullets: ['ألدار تطلق مشروعا'] };
  const f = codes(C.checkForbidden(story, policy), 'fail');
  assert.ok(f.length >= 2);
});

test('clean story with two independent sources and matching numbers passes end to end', () => {
  const dir = fs.mkdtempSync('/tmp/gate-test-');
  fs.mkdirSync(path.join(dir, 'sources'));
  fs.writeFileSync(path.join(dir, 'sources', 'a.md'), 'Aldar sold 1,575 homes worth AED 5.5bn at The Grounds launch.');
  fs.writeFileSync(path.join(dir, 'sources', 'b.md'), 'The Grounds launch sold 1575 units, AED 5.5bn in sales.');
  const story = {
    url: 'https://www.zawya.com/en/business/aldar-grounds', title: 'Aldar sells 1575 homes at The Grounds',
    bullets: ['AED 5.5bn in sales at launch'], keywords_en: ['aldar', 'the grounds'],
    sources: [
      { url: 'https://www.zawya.com/en/business/aldar-grounds', domain: 'zawya.com', file: 'a.md' },
      { url: 'https://www.thenationalnews.com/business/aldar', domain: 'thenationalnews.com', file: 'b.md' },
    ],
    visual: { type: 'data' },
  };
  const r = checkStory(story, 0, { ...ctx(), runDir: dir });
  assert.equal(r.failed, false, JSON.stringify(r.findings));
  fs.rmSync(dir, { recursive: true, force: true });
});
