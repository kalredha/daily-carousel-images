#!/usr/bin/env node
'use strict';
// Daily image-trace dashboard.
// Usage: node scripts/accuracy/dashboard.js <runDir>
// Reads (in <runDir>): stories.json (all candidates, after pick.js), stories.kept.json (kept, after capture-photo.js),
// check-report.json (gate), feed/build-report.json and story/build-report.json (builders).
// Writes dashboard.html (self-contained) and dashboard.json (one row per candidate).

const fs = require('fs');
const path = require('path');

const runDir = path.resolve(process.argv[2] || '');
const read = (p, d) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : d);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Reason codes and the remediation each one points to. The remediation text is the
// starting point for a prompt or repo change, decided by you in chat.
const REMEDY = {
  domain_not_authorised: { label: 'Domain not authorised', fix: 'Add the domain only with written permission on file (config/authorized-sources.json and LICENSES.md), or skip it.' },
  caption_mismatch: { label: 'Caption does not match topic', fix: 'Read the on-page caption before accepting a photo (pick.js uses alt text today).' },
  no_lead_image: { label: 'No lead image in scrape', fix: 'Capture the page screenshot and crop the lead photo (capture-photo.js), per the prompt step 8.' },
  download_refused: { label: 'Photo download refused (HTTP 403/405)', fix: 'Confirm the screenshot capture step ran for this slide; if it did and failed, log the crop error.' },
  load_failed: { label: 'Photo failed to load in builder', fix: 'Check the file path and the builder log for this slide.' },
  no_visual_source: { label: 'No chart, photo or AI image', fix: 'Source gap: add a figure from the article, or pick a library image only if the place is named.' },
  dropped_by_gate: { label: 'Dropped by gate', fix: 'Not built. See the gate finding codes.' },
  other: { label: 'Other', fix: 'Investigate from the photo_reason field.' },
};

function classifySkip(skip) {
  if (!skip) return null;
  if (/domain not authorised/.test(skip)) return 'domain_not_authorised';
  if (/caption does not match/.test(skip)) return 'caption_mismatch';
  if (/agency credit/.test(skip)) return 'other';
  return 'other';
}

function buildRows() {
  const stories = read(path.join(runDir, 'stories.json'), []);
  const kept = read(path.join(runDir, 'stories.kept.json'), []);
  const keptFile = read(path.join(runDir, 'stories-kept.json'), kept); // post-capture state
  const gate = read(path.join(runDir, 'check-report.json'), { stories: [] });
  const feed = read(path.join(runDir, 'feed', 'build-report.json'), []);
  const story = read(path.join(runDir, 'story', 'build-report.json'), []);
  const date = path.basename(runDir);

  const keptUrls = new Set(keptFile.map((s) => s.url));
  // Gate results are indexed by position in stories.json.
  const gateByUrl = new Map();
  gate.stories.forEach((g) => gateByUrl.set(g.url, g));
  const keptIndex = new Map(keptFile.map((s, i) => [s.url, i]));

  return stories.map((s, i) => {
    const id = `${date}-S${String(i + 1).padStart(2, '0')}`;
    const g = gateByUrl.get(s.url);
    const gateCodes = g ? g.findings.filter((f) => f.level === 'fail').map((f) => f.code) : [];
    const row = {
      id, rank: i + 1, title: s.title || '', domain: s.domain || '', url: s.url || '',
      gate: keptUrls.has(s.url) ? 'kept' : 'dropped', gate_codes: gateCodes,
      candidate_photo: s.og_image || null,
      photo_reason: s.photo_reason || '',
      retrieval: 'not_attempted', portrayed: 'no', visual_shown: null,
      reason_code: null, reason: '', remedy: null, placeholder: false,
    };

    if (row.gate === 'dropped') {
      row.retrieval = 'dropped';
      row.portrayed = 'n/a';
      row.reason_code = 'dropped_by_gate';
      row.reason = gateCodes.length ? `Dropped before build: ${gateCodes.join(', ')}` : 'Dropped before build';
      row.remedy = REMEDY.dropped_by_gate;
      row.placeholder = false;
      return row;
    }

    const k = keptIndex.get(s.url);
    const kStory = k !== undefined ? keptFile[k] : s;
    const fRow = k !== undefined ? feed[k] : null;
    const shown = fRow ? (fRow.visual === 'data' ? 'chart' : fRow.visual) : (kStory.visual || null);
    row.visual_shown = shown;

    if (shown === 'photo') {
      row.retrieval = 'ok';
      row.portrayed = 'yes';
      row.reason = `Photo retrieved and shown: ${kStory.photo_reason || 'authorised article photo'}`;
    } else if (shown === 'ai') {
      row.retrieval = 'not_needed';
      row.portrayed = 'illustration';
      row.reason = 'Repo AI illustration shown (no photo was used)';
    } else {
      // Not portrayed as a photo. Work out why.
      const err = fRow && fRow.photo_error;
      const skip = kStory.photo_skip || s.photo_skip;
      if (fRow && fRow.fallback_from === 'photo') {
        row.retrieval = 'failed';
        row.reason_code = err && /40[35]/.test(err) ? 'download_refused' : 'load_failed';
        row.reason = `Photo was planned but failed: ${err || 'unknown error'}. Chart shown instead.`;
      } else if (skip) {
        row.retrieval = s.og_image ? 'skipped' : 'no_candidate';
        row.reason_code = classifySkip(skip) || 'other';
        row.reason = `Photo skipped: ${skip}.`;
      } else if (!s.og_image) {
        row.retrieval = 'no_candidate';
        row.reason_code = 'no_lead_image';
        row.reason = 'No lead image found in the scrape, and no archive or library photo matched.';
      } else {
        row.retrieval = 'skipped';
        row.reason_code = 'no_visual_source';
        row.reason = `No photo was used: ${kStory.photo_reason || 'picker made no photo choice'}.`;
      }
      if (shown === 'placeholder') {
        row.reason_code = row.reason_code || 'no_visual_source';
        row.reason += ' Placeholder shown.';
        row.placeholder = true;
      }
    }
    if (row.reason_code) row.remedy = REMEDY[row.reason_code] || REMEDY.other;
    if (shown === 'placeholder') row.placeholder = true;
    if (shown === 'chart' && row.retrieval !== 'ok') row.placeholder = false;
    return row;
  });
}

function summary(rows) {
  const count = (fn) => rows.filter(fn).length;
  const kept = rows.filter((r) => r.gate === 'kept');
  return {
    candidates: rows.length,
    kept: kept.length,
    dropped: rows.length - kept.length,
    photo_ok: count((r) => r.retrieval === 'ok'),
    photo_failed: count((r) => r.retrieval === 'failed'),
    portrayed_as_photo: count((r) => r.portrayed === 'yes'),
    charts: count((r) => r.gate === 'kept' && r.visual_shown === 'chart'),
    placeholders: count((r) => r.placeholder),
    reasons: rows.reduce((acc, r) => { if (r.reason_code) acc[r.reason_code] = (acc[r.reason_code] || 0) + 1; return acc; }, {}),
  };
}

function svgMap(rows) {
  const W = 1000, rowH = 56, top = 60;
  const H = top + Math.max(rows.length, 1) * rowH + 20;
  const colour = (r) => r.gate === 'dropped' ? '#9AA0A6' : r.portrayed === 'yes' ? '#2E7D4F' : r.portrayed === 'illustration' ? '#4A6FA5' : r.retrieval === 'failed' ? '#B23A3A' : '#C98A1B';
  const lines = [], nodes = [];
  rows.forEach((r, i) => {
    const y = top + i * rowH + 18;
    const c = colour(r);
    lines.push(`<line x1="430" y1="${y}" x2="600" y2="${y}" stroke="${c}" stroke-width="3"/>`);
    nodes.push(`<text x="10" y="${y + 5}" font-size="14" fill="#222">${i + 1}. ${esc(r.title.slice(0, 48))}</text>`);
    nodes.push(`<rect x="600" y="${y - 12}" width="380" height="24" rx="4" fill="#fff" stroke="${c}"/>`);
    nodes.push(`<text x="610" y="${y + 5}" font-size="13" fill="#222">${esc(r.domain)} | ${esc(r.visual_shown || r.retrieval)} | ${esc(r.portrayed)}</text>`);
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Story to article map">
  <text x="10" y="32" font-size="13" fill="#555">STORY</text><text x="600" y="32" font-size="13" fill="#555">ARTICLE SOURCE | VISUAL | PORTRAYED</text>
  ${lines.join('\n')}${nodes.join('\n')}</svg>`;
}

function html(date, rows, s) {
  const badge = (r) => {
    const map = { yes: ['Portrayed', '#2E7D4F'], illustration: ['Illustration', '#4A6FA5'], no: ['Not portrayed', '#C98A1B'], 'n/a': ['Dropped', '#9AA0A6'] };
    const [t, c] = map[r.portrayed] || [r.portrayed, '#555'];
    return `<span style="background:${c};color:#fff;padding:2px 8px;border-radius:10px;font-size:12px">${t}</span>`;
  };
  const trs = rows.map((r) => `<tr${r.placeholder ? ' style="background:#FFF4D6"' : ''}>
    <td>${esc(r.id)}</td><td>${r.rank}</td><td><b>${esc(r.title)}</b><br><a href="${esc(r.url)}">${esc(r.domain)}</a></td>
    <td>${esc(r.gate)}${r.gate_codes.length ? `<br><small>${esc(r.gate_codes.join(', '))}</small>` : ''}</td>
    <td>${esc(r.retrieval)}</td><td>${badge(r)}<br><small>${esc(r.visual_shown || '')}</small></td>
    <td>${esc(r.reason)}${r.placeholder ? '<br><b>PLACEHOLDER: investigate</b>' : ''}</td>
    <td>${r.remedy ? `<b>${esc(r.remedy.label)}</b><br><small>${esc(r.remedy.fix)}</small>` : ''}</td>
    <td><small>Investigate: ____</small></td></tr>`).join('\n');
  const reasons = Object.entries(s.reasons).map(([k, v]) => `<li>${esc(REMEDY[k]?.label || k)}: ${v}</li>`).join('') || '<li>None</li>';
  return `<!doctype html><html><head><meta charset="utf-8"><title>Image trace ${esc(date)}</title>
<style>body{font-family:system-ui,Arial,sans-serif;margin:24px;color:#222}table{border-collapse:collapse;width:100%;font-size:13px}td,th{border:1px solid #ddd;padding:6px;vertical-align:top}th{background:#F3ECE0;text-align:left}.cards{display:flex;gap:12px;flex-wrap:wrap;margin:12px 0}.card{border:1px solid #ddd;border-radius:8px;padding:10px 14px;min-width:130px}.card b{font-size:22px;display:block}</style></head><body>
<h2>Image trace, ${esc(date)}</h2>
<div class="cards">
<div class="card"><b>${s.candidates}</b>candidates</div>
<div class="card"><b>${s.kept}</b>kept by gate</div>
<div class="card"><b>${s.photo_ok}</b>photos retrieved</div>
<div class="card"><b>${s.portrayed_as_photo}</b>photos portrayed</div>
<div class="card"><b>${s.photo_failed}</b>photo failures</div>
<div class="card"><b>${s.charts}</b>charts used</div>
<div class="card"><b>${s.placeholders}</b>placeholders</div>
</div>
<h3>Story to article map</h3>
<p>Green: photo portrayed. Blue: AI illustration. Amber: not portrayed (chart, placeholder or skipped). Red: photo failed to load. Grey: dropped by the gate.</p>
${svgMap(rows)}
<h3>Why photos were not portrayed</h3><ul>${reasons}</ul>
<h3>Per story</h3>
<table><tr><th>ID</th><th>Rank</th><th>Story and source</th><th>Gate</th><th>Retrieval</th><th>Portrayed and visual</th><th>Reason</th><th>Remediation to decide</th><th>Notes</th></tr>
${trs}</table>
<p><small>Placeholder rows (yellow) are for investigation. Reply in chat with the ID and the decision (for example "PH-2026-12-27-S03: change the picker") and the prompt or repo change follows.</small></p>
</body></html>`;
}

function main() {
  const rows = buildRows();
  const s = summary(rows);
  const date = path.basename(runDir);
  fs.writeFileSync(path.join(runDir, 'dashboard.json'), JSON.stringify({ date, summary: s, rows }, null, 2));
  fs.writeFileSync(path.join(runDir, 'dashboard.html'), html(date, rows, s));
  console.log(`dashboard: ${s.candidates} candidates, ${s.photo_ok} photos retrieved, ${s.portrayed_as_photo} portrayed, ${s.placeholders} placeholders`);
}

if (require.main === module) main();
module.exports = { buildRows, summary, REMEDY };
