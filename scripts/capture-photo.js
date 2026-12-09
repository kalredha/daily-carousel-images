#!/usr/bin/env node
// Fallback for an authorised article photo whose direct download the publisher refuses (e.g. HTTP 403).
// The run takes a screenshot of the article page (Firecrawl, viewport 1440x1400), finds the lead photo
// in it, and passes its box here. This script crops that box, upscales it 2x (a screenshot is lower
// quality than the original file) and points the slide's photo at the new local file, so build.js
// uses it instead of the refused URL. Run it after scripts/pick.js and before build.js.
// Usage: node scripts/capture-photo.js <stories.json> <slide-number> <screenshot.png> <x,y,w,h>
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const [file, slideArg, shot, boxArg] = process.argv.slice(2);
if (!file || !slideArg || !shot || !boxArg) {
  console.error('usage: node scripts/capture-photo.js <stories.json> <slide-number> <screenshot.png> <x,y,w,h>');
  process.exit(2);
}
const stories = JSON.parse(fs.readFileSync(file, 'utf8'));
const i = Number(slideArg) - 1;
const s = stories[i];
if (!s) { console.error(`no story at slide ${slideArg}`); process.exit(2); }

const host = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const d = host(s.url);
const authorised = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/authorized-sources.json'), 'utf8')).domains || [];
if (!authorised.some(a => d === a || d.endsWith('.' + a))) {
  console.error(`${d} is not in config/authorized-sources.json: article photos from it may not be used`);
  process.exit(1);
}
const [x, y, w, h] = boxArg.split(',').map(Number);
if (![x, y, w, h].every(Number.isFinite) || w < 200 || h < 120) {
  console.error('box must be x,y,w,h in screenshot pixels, at least 200x120');
  process.exit(2);
}

(async () => {
  const buf = fs.readFileSync(shot);
  const mime = buf[0] === 0x89 ? 'image/png' : 'image/jpeg';
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const out = await page.evaluate(async ({ src, x, y, w, h }) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    if (x < 0 || y < 0 || x + w > img.naturalWidth || y + h > img.naturalHeight) return { error: `box is outside the ${img.naturalWidth}x${img.naturalHeight} screenshot` };
    const c = document.createElement('canvas');
    c.width = w * 2; c.height = h * 2;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, x, y, w, h, 0, 0, w * 2, h * 2);
    return { data: c.toDataURL('image/jpeg', 0.95) };
  }, { src: `data:${mime};base64,${buf.toString('base64')}`, x, y, w, h });
  await browser.close();
  if (out.error) { console.error(out.error); process.exit(1); }

  const dir = path.join(path.dirname(path.resolve(file)), 'photos');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `slide-${String(i + 1).padStart(2, '0')}-page-capture.jpg`);
  fs.writeFileSync(dest, Buffer.from(out.data.split(',')[1], 'base64'));

  s.visual = 'photo';
  s.photo = {
    kind: 'article',
    file: path.relative(ROOT, dest),
    url: s.og_image || null,
    attribution: `Photo: ${d}`,
    licence_basis: 'Written permission on file (config/authorized-sources.json); captured from the article page, upscaled 2x',
    article_url: s.url,
  };
  s.photo_reason = 'authorised article photo (page capture, upscaled 2x)';
  fs.writeFileSync(file, JSON.stringify(stories, null, 2) + '\n');
  console.log(`slide ${i + 1}: ${d} photo captured ${w}x${h} -> ${w * 2}x${h * 2} at ${dest}`);
})().catch(e => { console.error(e.message); process.exit(1); });
