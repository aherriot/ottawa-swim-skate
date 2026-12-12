# West Ottawa swim & skate sheet

Black-and-white, letter-size printout (one week per page) of City of Ottawa drop-in swimming and skating
for Kanata, Stittsville, Carp, Bells Corners. One row per day; swims split into Morning / Afternoon / Evening, lane swims in their own am/pm columns, skating as one list per day.

## Daily on GitHub (automatic)

`.github/workflows/pages.yml` runs every day at 5:15 am Ottawa time (and on demand from the Actions tab).
It runs `scripts/update.sh` (below) on a GitHub runner, commits the new snapshot and data to `main`, and
deploys `site/` to GitHub Pages. ottawa.ca refuses headless browsers, so Chrome runs with a window on a
virtual screen (`xvfb-run`). Screenshots of each fetched page are kept with the run for 90 days, not committed.

- If anything fails (a City page doesn't load, a check fails), nothing is committed and the last good data
  is deployed. If the saved schedules get more than 5 days old, it opens an issue (closed once fresh data lands).
- On a push to `main` (e.g. you edited `config/`), it doesn't fetch: it re-verifies the committed data,
  rebuilds the page and deploys.
- The job commits to `main` daily, so `git pull` before you edit anything.

## One command: `npm run update`

`scripts/update.sh` does everything and only publishes if every check passes. The daily job runs it; you can
also run it yourself (e.g. if ottawa.ca starts refusing the GitHub runner):

1. `fetch --unattended` saves the City pages. If a page doesn't load normally it **stops** (exit code 3);
   run `npm run fetch` yourself, sort it out in the window, then `npm run update -- --no-fetch`.
2. `parse`, then **`autodecide`**: new activity names are decided at once using the rules in
   `config/activities.json` → `_rules` (no lane, aquafit, women-only, 50+/seniors, therapeutic, figure skating,
   hockey/ice sports, hot tub, lessons). Anything else is **shown**, marked `"auto": true`. To remove one, set `"show": false`.
3. `accept` applies **every** override suggested from City notices (added skates, cancellations, closures);
   each is still checked word for word against the page by `parse`. To undo one, delete it from `config/overrides.json`.
4. `parse` again (must be clean), `verify` for the next 35 days (nothing invented, nothing missing).
5. PDF for the next 35 days → `site/schedule.pdf`; web page → `site/index.html`.
6. `git commit`, `git pull --rebase`, `git push`.

Options: `--no-fetch`, `--no-push`, `--days 42`.

The PDF (and the web page's printout) uses Avenir Next Condensed / DIN Condensed where installed (Macs) and otherwise the bundled
Barlow Condensed in `fonts/` (SIL Open Font License), which fits the pages the same way.

## Step by step (what update does)

1. `npm run fetch` — opens a visible Chrome window and saves each facility page to `snapshots/<today>/`
   (HTML, text, screenshot, `_manifest.json` with time saved + sha256). If a page doesn't load normally, sort it
   out in the window and press Enter in the terminal. `npm run fetch -- --force` re-saves pages already saved today.
2. `npm run parse` — reads the newest snapshot offline and reports:
   - **Changes since the last snapshot** (sessions added/removed, newly posted tables, new notices) → `out/changes.md`
   - **Suggested overrides** read from notices outside the tables (added skates, cancellations, closures),
     each with a word-for-word quote → `out/suggested-overrides.json`. Review, then `npm run accept`
     (or `npm run accept -- --list`, `npm run accept -- 1 3`) and run `npm run parse` again.
   - **NEW activity names** awaiting your yes/no (`config/activities.json`)
   - **SUSPICIOUS times** (before 6am / after 10pm): printed on the sheet with "?" and a note, never silently fixed
   - **PROBLEMS** (unreadable times, weekday/date mismatches, override quotes not found): exits non-zero
3. `npm run verify -- --from 2027-01-04 --to 2027-01-31` — two independent checks against the raw HTML:
   nothing invented (every printed session's cell/row/column/date is really on the page) and
   nothing missing (every wanted session on the page is in the data).
4. `npm run render -- --from 2027-01-04 --to 2027-01-31` — `out/schedule.pdf`, one week per page.
   If the snapshot is more than 5 days old the sheet says so in a box at the top.
5. `npm run web` — writes `site/index.html`, an interactive page for phones and desktops (see below).
6. `git add -A && git commit` — keeps a dated record of what the City said and every decision.

`out/audit.md` lists every session with the exact table / row / column / cell it came from.

## Files
- `config/facilities.json` — the facilities you approved (from `npm run discover`).
- `config/activities.json` — your yes/no for each activity name, with when/why.
- `config/overrides.json` — quoted notices applied on top of the tables (accepted from suggestions or written by hand).
- `data/history/<date>.json` — parsed data per snapshot, used for the change report.

## Judgement calls (worth knowing)
- "Play Free" appears at the end of a table cell; every time in that cell is treated as free
  (matches the City's "free admission to drop-in swimming, skating ... on Saturdays").
- Back-to-back slots of the same activity at the same place are merged (11:15–12:15 + 12:15–1:15 → 11:15–1:15),
  and a place's sessions within 20 minutes of each other (Zamboni breaks) are kept together with a ditto mark.
- Notices about activities you've hidden (e.g. hockey cancellations) are not suggested as overrides.
- A date-specific (holiday) table replaces the weekly tables for its dates.

## Web version (`site/index.html`)

`npm run web` builds one HTML file with no external scripts or requests, so it can be hosted anywhere static
(GitHub Pages, Netlify, Cloudflare Pages, any web server) or opened from disk. It uses the same
`data/sessions.json` and the same merging/grouping rules as the PDF.

- **Print or save as PDF** prints the same one-week-per-page sheet as `schedule.pdf`, for the next 5 weeks,
  with the filters you have on (the sheet says what was left out). Ctrl/Cmd+P does the same. Both use
  `scripts/sheet.mjs`, so a layout change there changes the PDF and the printout together. Macs print in
  Avenir Next Condensed; elsewhere the page loads Barlow Condensed from `site/fonts/` (copied by `npm run web`).

- City notices (closures, cancellations, added skates) appear word for word on the days they apply to.
- Opens on today (Ottawa time); past days are hidden, finished sessions today are greyed, current ones say "ON NOW".
- Filters: Swim / Skate, ★ Free only, Kids-friendly (hides adult-only skates), Hide finished, and per place.
  Remembered on that device.
- Day strip with session counts (yellow dot = something free that day); tap to jump. `#d-2026-12-21` links to a day.
- Tap a session for the address, directions, the City page, and the exact table cell it came from.
- Shows how old the saved schedules are, with a warning after 5 days.

Range defaults to the snapshot date through the last date any schedule covers; override with
`npm run web -- --from 2027-01-04 --to 2027-02-28`.
