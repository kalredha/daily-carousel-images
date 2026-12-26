# daily-carousel-images

Photo store and slide builder for the @khaled.estates daily news Story pipeline.

## Rights rule

**Only images with confirmed redistribution rights may be stored here.** This repository is public, so every file in it is openly downloadable.

- **Library photos** (`images/library/`) come from Wikimedia Commons and are limited to CC0, public domain and CC BY licences. No share-alike, no non-commercial, and nothing with a restriction flag. Every one has its source, licence and attribution in `manifest.json` and `LICENSES.md`, and the attribution is printed under the photo on the slide.
- **Article photos** from news sites are used only for domains listed in `config/authorized-sources.json`, which you add only with written permission on file. The list is empty by default, so no article photos are used.
- If no approved photo fits, the slide keeps the empty placeholder. A missing photo never holds up the batch.

## How it works

1. `.github/workflows/library.yml` (GitHub Actions, free for public repos) adds photos when `library/queries.json` changes or when run by hand (Actions tab → Refresh photo library → Run workflow). It never runs on a timer, so no unreviewed photo reaches a slide without a commit you can see; review new photos before the next daily run and add rejects to `library/excluded.json`. It commits with the repository's own token. `library/excluded.json` lists photos reviewed and rejected, which are never re-added.
2. The daily 07:00 Dubai routine clones this repo (read-only), writes the ranked stories to `stories.json`, and runs:
   ```
   npm ci
   node scripts/pick.js stories.json
   node build.js stories.json out/
   ```
   `pick.js` binds each photo to the story's **article URL**, so re-ranking moves the photo with its story. `build.js` renders 1080×1350 PNGs with Playwright and writes `build-report.json`, which lists the photo, its SHA-256 and the attribution for each slide.

   If an authorised publisher refuses the direct download of an article photo (for example HTTP 403), the run screenshots the article page, finds the lead photo in it, and runs this between `pick.js` and `build.js`:
   ```
   node scripts/capture-photo.js stories.json <slide-number> <screenshot.png> <x,y,w,h>
   ```
   It crops that box, upscales it 2x (screenshots are lower quality than the original file), saves it under `photos/` next to `stories.json` and points the slide at it. It refuses domains that are not in `config/authorized-sources.json`.

## Layout

```
images/library/         approved photos (commons-<pageid>.jpg)
manifest.json           one entry per photo: file, topic, keywords, source URL, licence basis, attribution, date added
LICENSES.md             table of image source, licence basis, attribution text (generated)
library/queries.json    topics, search terms and matching keywords
library/excluded.json   reviewed and rejected photos
config/authorized-sources.json   news domains whose article photos may be used (empty)
scripts/fetch-library.mjs        library refresh (runs in Actions)
scripts/pick.js         photo-to-story matching
scripts/capture-photo.js        page-capture fallback for refused article photo downloads (crop + 2x)
build.js                slide renderer
```

## Accuracy gate (daily run)

Run after the slides are built and before anything is emailed:

    node scripts/accuracy/gate.js daily-carousel/<YYYY-MM-DD>

It writes check-report.json, review.md (the review sheet), stories.kept.json and manifest.json. Only stories with no FAIL findings are kept. Add `--commit-ledger` to write the kept stories to `ledger-entries.jsonl` in the run folder. The run commits that file to its run branch. Repeat history is built from `ledger/ledger.jsonl` on main plus every `runs/<date>/ledger-entries.jsonl` from the last 14 days on origin's run branches. Concatenate them into one file and pass it with `--ledger`. Add `--check-branch` to confirm origin has run/<date>.

Tests: `node --test test/accuracy.test.js`. Each golden case is a real failure from the 24–26 Dec 2026 runs.

### Story record (stories.json)

Each story needs: `url`, `domain`, `title`, `bullets`, `keywords_en`, `sources` (each `{url, domain, file}`, with the scraped text saved as `sources/<file>`), and `visual` (`{type, kind, source_domain, credit_read, credit_on_slide, license, place_confirmed}`). Optional: `allow_numbers` (a title figure that rounds a source figure, with the reason in the log), `update` (true for a follow-up with new figures), `chart`.

Policy values (repeat window, independence rules, CC BY policy: drop, decided 2026-12-27) live in `config/accuracy-policy.json` and `config/developer-domains.json`. Verifier instructions are in `config/verifier-prompt.md`.
