# West Ottawa swim & skate sheet

Black-and-white, letter-size printout (one week per page) of City of Ottawa drop-in swimming and skating
for Kanata, Stittsville, Carp, Bells Corners. One row per day; swims split into Morning / Afternoon / Evening, lane swims in their own am/pm columns, skating as one list per day.

## Where the data comes from

[ottrec](https://ottrec.ca) by Patrick Gaskin reads every City of Ottawa recreation page and publishes the result at
[data.ottrec.ca](https://data.ottrec.ca). `scripts/pull.mjs` downloads it (only when it has changed) and saves our
facilities as a dated snapshot. Its attribution text must be shown wherever the data is used, so it is on the web page and the printout.

ottrec gives the City's tables and notices as written. This repo still does the rest:
- **Holidays:** a holiday table replaces the weekly one on its dates.
- **Notices:** added skates, cancellations and closures are applied. ottrec leaves out the heading above a facility's notice
  (e.g. "Holiday skates added"), so a dated session listed there counts as added if it isn't in the tables. If it is
  in the tables, they are kept and the notice is shown.
- **Play Free:** ottrec leaves out the City's marks, so the City's published rule is used (Saturdays, or Sundays at arenas with no
  Saturday public or family skate; not wave or adult-only sessions). If the marks ever appear in the data, they are used instead.

**Fallback:** `npm run update -- --scrape` (or tick "scrape" when running the workflow by hand) reads the City's own pages
in Chrome as before. The next run goes back to ottrec once its data is from a later day.

## On GitHub (automatic)

`.github/workflows/pages.yml` runs four times a day (and on demand from the Actions tab).
It runs `scripts/update.sh` (below) on a GitHub runner, commits the new snapshot and data to `main`, and
deploys `site/` to GitHub Pages.

- If anything fails (ottrec can't be read, a check fails), nothing is committed and the last good data
  is deployed. If the saved schedules get more than 5 days old, it opens an issue (closed once fresh data lands).
- On a push to `main` (e.g. you edited `config/`), it doesn't fetch: it re-verifies the committed data,
  rebuilds the page and deploys.
- The job commits to `main` most days, so `git pull` before you edit anything.

## One command: `npm run update`

`scripts/update.sh` does everything and only publishes if every check passes. The GitHub job runs it; you can
also run it yourself:

1. `pull` gets the ottrec data. If it can't, or a facility is missing or out of date, it **stops** (exit code 3).
   With `--scrape`, `fetch --unattended` saves the City pages instead; if one doesn't load normally it stops too:
   run `npm run fetch` yourself, sort it out in the window, then `npm run update -- --no-fetch`.
2. `parse`, then **`autodecide`**: new activity names are decided at once using the rules in
   `config/activities.json` → `_rules` (no lane, aquafit, women-only, 50+/seniors, therapeutic, figure skating,
   hockey/ice sports, hot tub, lessons). Anything else is **shown**, marked `"auto": true`. To remove one, set `"show": false`.
3. `accept` applies **every** override suggested from City notices (added skates, cancellations, closures);
   each is still checked word for word against the snapshot by `parse`. It also **removes** overrides whose notice the City has
   taken down or reworded (a reworded one is suggested again). To undo one, delete it from `config/overrides.json`.
4. `parse` again (must be clean), `verify` for the next 35 days (nothing invented, nothing missing).
5. Web page → `site/index.html` (print it from there: see below).
6. `git commit`, `git pull --rebase`, `git push`.

Options: `--scrape`, `--no-fetch`, `--no-push`, `--days 42`.

The printout uses Avenir Next Condensed / DIN Condensed where installed (Macs) and otherwise the bundled
Barlow Condensed in `fonts/` (SIL Open Font License), which fits the pages the same way.

## Step by step (what update does)

1. `npm run pull` — saves the ottrec data to `snapshots/<day it was read>/`: a rebuilt page per facility, plus
   `_ottrec.json` with ottrec's own parsed dates and times, which `verify` compares with ours.
   Or, as the fallback, `npm run fetch` — opens a visible Chrome window and saves each facility page to `snapshots/<today>/`
   (HTML, text, screenshot, `_manifest.json` with time saved + sha256). If a page doesn't load normally, sort it
   out in the window and press Enter in the terminal. `npm run fetch -- --force` re-saves pages already saved today.
2. `npm run parse` — reads the newest snapshot offline and reports:
   - **Changes since the last snapshot** (sessions added/removed, newly posted tables, new notices) → `out/changes.md`
   - **Suggested overrides** read from notices outside the tables (added skates, cancellations, closures),
     each with a word-for-word quote → `out/suggested-overrides.json`. Review, then `npm run accept`
     (or `npm run accept -- --list`, `npm run accept -- 1 3`) and run `npm run parse` again.
   - **NEW activity names** awaiting your yes/no (`config/activities.json`)
   - **SUSPICIOUS times** (before 6am / after 10pm): printed on the sheet with "?" and a note, never silently fixed
   - **PROBLEMS** (unreadable times, weekday/date mismatches, notice dates that don't add up): exits non-zero
3. `npm run verify -- --from 2027-01-04 --to 2027-01-31` — two independent checks against the snapshot:
   nothing invented (every printed session's cell/row/column/date is really on the page) and
   nothing missing (every wanted session on the page is in the data).
4. `npm run web` — writes `site/index.html`, an interactive page for phones and desktops that also prints
   the sheet (see below).
5. `git add -A && git commit` — keeps a dated record of what the City said and every decision.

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
`data/sessions.json`, merging back-to-back slots and keeping a place's sessions together.

- **Print or save as PDF** prints the black-and-white sheet, one week per page, for the next 5 weeks, with the
  filters you have on (the sheet says what was left out). Ctrl/Cmd+P does the same. The sheet's layout is
  `scripts/sheet.mjs`; it shrinks a crowded week's text to fit and says so if the schedules are over 5 days old. Macs print in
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
