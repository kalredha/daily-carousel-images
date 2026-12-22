#!/usr/bin/env node
// Plans the visual for every story across the whole batch, bound to each story's article URL
// (not its slide number), then assigns it. Visual types:
//   data  - a chart drawn by build.js from the story's own figures (story.chart)
//   photo - an approved library photo (or an article photo from an authorised source)
//   ai    - an AI illustration the run generated (story.ai_image: {url|file}), labelled on the slide
//   none  - the empty placeholder
// Balancing rules: at most 3 AI images per batch, no photo used twice, no two neighbouring
// slides of the same type when another type is available, and a chart beats a generic photo.
// Usage: node scripts/pick.js <stories.json>   (updates the file in place, prints a summary)
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const file = process.argv[2];
if (!file) { console.error('usage: node scripts/pick.js <stories.json>'); process.exit(2); }
const stories = JSON.parse(fs.readFileSync(file, 'utf8'));
const topics = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(ROOT, 'library/queries.json'), 'utf8')).map(q => [q.topic, q.keywords]));
// Matching keywords come from library/queries.json (one place to tune them), falling back to the manifest copy.
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
// Photos: matching keywords come from library/queries.json (one place to tune them), falling back to the manifest copy.
const library = manifest.filter(e => e.kind !== 'ai').map(e => ({ ...e, keywords: topics[e.topic] || e.keywords }));
// Reviewed AI illustrations stored in the repo (kind "ai"), matched on their own keywords.
const aiLibrary = manifest.filter(e => e.kind === 'ai');
const authorised = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/authorized-sources.json'), 'utf8')).domains || [];
// Generic skyline topics are never a specific match: a story that only mentions a city gets no library photo.
const SKYLINE = ['dubai-skyline', 'abu-dhabi', 'sharjah'];
const esc = k => k.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Whole-word / whole-phrase match, so "rent" does not match "current".
const has = (text, k) => new RegExp(`(^|[^a-z])${esc(k)}([^a-z]|$)`).test(text);
const hash = s => crypto.createHash('sha1').update(s).digest('hex');
const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

// Article photos come first. A photo is used only when it passes two checks:
//  1. its own caption or alt text names a specific place or project that the story also names
//     (cities, product types and generic market words do not count);
//  2. its credit is not an agency or stock credit (AFP, Reuters, Getty, WAM, ...).
// Agency credits (AFP, Reuters, Getty, ...) are blocked. WAM is permitted (wam.ae is on the list).
const AGENCY = /\b(afp|reuters|getty|shutterstock|alamy|epa|associated press|agence france-presse)\b/i;
// Cities and emirates alone never count as a match; every other keyword of the story does.
const CITY_ONLY = new Set(['dubai', 'abu dhabi', 'uae', 'sharjah', 'ras al khaimah', 'emirates']);
// A photo passes when its caption or alt text contains a keyword of the story's main topic.
function photoMatchesTopic(s) {
  if (!s.photo_alt) return false;
  const alt = ' ' + s.photo_alt.toLowerCase() + ' ';
  return (s.keywords_en || []).some(k => { const kw = String(k).toLowerCase(); return kw.length > 3 && !CITY_ONLY.has(kw) && has(alt, kw); });
}
// Two-week archive of permitted-outlet photos, used when the story's own article has no usable photo.
const ARCHIVE = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'library/news-archive.json'), 'utf8')); } catch { return { window_days: 14, items: [] }; } })();
function archiveMatch(s) {
  const now = Date.now(), win = (ARCHIVE.window_days || 14) * 864e5;
  const kw = (s.keywords_en || []).map(k => String(k).toLowerCase()).filter(k => k.length > 3 && !CITY_ONLY.has(k));
  return (ARCHIVE.items || []).find(a => now - Date.parse(a.date) <= win && !AGENCY.test(a.credit || '') && (a.topics || []).some(t => kw.includes(t.toLowerCase())));
}
const MAX_AI = 3;
const validChart = c => c && ((c.type === 'stat' && c.value) || (c.type === 'compare' && Array.isArray(c.items) && c.items.length >= 2 && c.items.every(i => Number.isFinite(+i.value))) || (c.type === 'share' && Number.isFinite(+c.value) && +c.value > 0 && +c.value < 100));
function bestPhoto(s, used) {
  const text = ' ' + [...(s.keywords_en || []), s.title_en || '', new URL(s.url).pathname.replace(/[-_/]+/g, ' ')].join(' ').toLowerCase() + ' ';
  const scored = library.filter(e => !used.has(e.id)).map(e => {
    return { e, score: e.keywords.reduce((n, k) => n + (has(text, k) ? 1 : 0), 0), tie: hash(s.url + e.id) };
  }).sort((a, b) => b.score - a.score || (a.tie < b.tie ? -1 : 1));
  const specific = scored.find(x => !SKYLINE.includes(x.e.topic) && x.score >= 1);
  return specific ? { ...specific, specific: true } : null;
}

function bestAi(s, used) {
  const text = ' ' + [...(s.keywords_en || []), s.title_en || ''].join(' ').toLowerCase() + ' ';
  const scored = aiLibrary.filter(e => !used.has(e.id)).map(e => ({ e, score: e.keywords.reduce((n, k) => n + (has(text, k) ? 1 : 0), 0), tie: hash(s.url + e.id) }))
    .filter(x => x.score >= 1).sort((a, b) => b.score - a.score || (a.tie < b.tie ? -1 : 1));
  return scored[0] || null;
}

const used = new Set();
let aiCount = 0, prev = null;
const mix = { data: 0, photo: 0, ai: 0, none: 0 };
for (const s of stories) {
  s.photo = null; s.visual = 'none';
  if (!s.url) { s.photo_reason = 'story has no url'; prev = 'none'; mix.none++; continue; }
  const d = host(s.url);
  const onAuthorisedDomain = authorised.some(a => d === a || d.endsWith('.' + a));
  const authorisedPhoto = !!(s.og_image && onAuthorisedDomain && !AGENCY.test(s.photo_credit || '') && photoMatchesTopic(s));
  delete s.photo_skip;
  if (s.og_image && !authorisedPhoto) s.photo_skip =!onAuthorisedDomain ? 'domain not authorised' : AGENCY.test(s.photo_credit || '') ? `agency credit: ${s.photo_credit}` : 'photo caption does not match the story topic';
  if (!authorisedPhoto) {
    const a = archiveMatch(s);
    if (a) {
      s.visual = 'photo';
      s.photo = { kind: 'archive', url: a.image_url, attribution: a.credit ? `${a.credit} (${a.outlet}, ${a.date})` : `Photo: ${a.outlet} (${a.date})`, licence_basis: 'Written permission on file (config/authorized-sources.json)', article_url: a.article_url, credit_note: a.credit ? null : "no credit shown: confirm it is the outlet's own before publishing", archive_id: a.id };
      s.photo_reason = `archive photo ${a.id} (${a.date})`;
      mix.photo++; prev = 'photo'; continue;
    }
  }
  // Last resort before charts: the story's own lead image from an authorised outlet, flagged for review.
  if (!authorisedPhoto && s.og_image && onAuthorisedDomain && !AGENCY.test(s.photo_credit || '') && !archiveMatch(s)) {
    s.visual = 'photo';
    s.photo = { kind: 'article', url: s.og_image, attribution: s.photo_credit || `Photo: ${d}`, licence_basis: 'Written permission on file (config/authorized-sources.json)', article_url: s.url, credit_note: 'lead image, caption not checked: review before publishing' };
    s.photo_reason = 'lead image fallback (caption not checked)';
    mix.photo++; prev = 'photo'; continue;
  }
  const bp = authorisedPhoto ? null : bestPhoto(s, used);
  const ba = s.ai_image ? null : bestAi(s, used);
  const can = {
    data: validChart(s.chart),
    ai: (!!(s.ai_image && (s.ai_image.url || s.ai_image.file)) || !!ba) && aiCount < MAX_AI,
    photo: authorisedPhoto || !!(bp && bp.specific),
    generic: false, // no generic skyline fallback: stories without a chart or a specific photo get a placeholder
  };
  // Preference: the run's own hint first, then chart, specific photo, AI, generic photo.
  const order = [...(authorisedPhoto ? ['photo'] : []), s.visual_hint, 'data', 'photo', 'ai', 'generic'].filter((t, i, a) => t && a.indexOf(t) === i && can[t]);
  // An authorised article photo always wins: the neighbour rule does not apply to it.
  const type = authorisedPhoto ? 'photo' : (order.find(t => (t === 'generic' ? 'photo' : t) !== prev) || order[0] || 'none');
  if (type === 'data') { s.visual = 'data'; s.photo_reason = 'chart from the article figures'; }
  else if (type === 'ai') {
    aiCount++; s.visual = 'ai';
    if (s.ai_image) s.photo = { kind: 'ai', url: s.ai_image.url || null, file: s.ai_image.file || null, attribution: s.ai_image.attribution || 'صورة توضيحية مولّدة بالذكاء الاصطناعي', article_url: s.url };
    else { used.add(ba.e.id); s.photo = { kind: 'ai', id: ba.e.id, file: ba.e.file, attribution: 'صورة توضيحية مولّدة بالذكاء الاصطناعي', article_url: s.url }; }
    s.photo_reason = `AI illustration ${aiCount} of max ${MAX_AI}${ba && !s.ai_image ? ` (library ${ba.e.id}, score ${ba.score})` : ''}`;
  } else if (type === 'photo' && authorisedPhoto) {
    s.visual = 'photo';
    s.photo = { kind: 'article', url: s.og_image, attribution: s.photo_credit || `Photo: ${d}`, licence_basis: 'Written permission on file (config/authorized-sources.json)', article_url: s.url, credit_note: s.photo_credit ? null : 'no credit shown: confirm it is the outlet\'s own before publishing' };
    s.photo_reason = s.photo.credit_note ? 'authorised article photo (no credit shown)' : 'authorised article photo';
  } else if (type === 'photo' || type === 'generic') {
    const e = bp.e; used.add(e.id); s.visual = 'photo';
    s.photo = { kind: 'library', id: e.id, file: e.file, attribution: e.attribution, licence_basis: e.licence_basis, source_url: e.source_url, article_url: s.url };
    s.photo_reason = bp.specific ? `matched topic ${e.topic} (score ${bp.score})` : `generic ${e.topic}`;
  } else s.photo_reason = 'no chart, photo or AI image available: placeholder';
  mix[s.visual]++; prev = s.visual;
}
fs.writeFileSync(file, JSON.stringify(stories, null, 2) + '\n');
for (const [i, s] of stories.entries()) console.log(`${String(i + 1).padStart(2, '0')} ${host(s.url)} -> ${s.visual}${s.photo ? ' ' + (s.photo.id || s.photo.url || s.photo.file) : ''} (${s.photo_reason})`);
console.log(`MIX data=${mix.data} photo=${mix.photo} ai=${mix.ai} placeholder=${mix.none}`);
