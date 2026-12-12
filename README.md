# West Ottawa swim & skate sheet

Black-and-white, letter-size printout (one week per page) of City of Ottawa drop-in swimming and skating
for Kanata, Stittsville, Carp, Bells Corners. One row per day; swims split into Morning / Afternoon / Evening, lane swims in their own am/pm columns, skating as one list per day.

## Making a sheet for new dates

1. `npm run fetch` — opens a visible Chrome window and saves each facility page to `snapshots/<today>/`
   (HTML, text, screenshot, `_manifest.json` with time saved + sha256). If a bot check appears,
   complete it in the window and press Enter in the terminal. (`-- --force` re-saves pages already saved today.)
2. `npm run parse` — reads the newest snapshot offline. Reports:
   - **NEW activity names** (not shown until you decide; decisions live in `config/activities.json`)
   - **notices outside the tables** (added/cancelled skates, closures). Each one that matters goes in
     `config/overrides.json` with a word-for-word quote; parse refuses any override whose quote isn't in the page.
   - **PROBLEMS** (unreadable times, weekday/date mismatches): exits non-zero.
3. `npm run verify -- --from 2027-01-04 --to 2027-02-07` — independent check of every session against the raw HTML.
4. `npm run render -- --from 2027-01-04 --to 2027-02-07` — writes `out/schedule.pdf` (+ page PNGs).
   Dates the City hasn't published yet print as "Not yet published: CODE" — never guessed.

`out/audit.md` lists every session with the exact table / row / column / cell it came from.

## Files
- `config/facilities.json` — the facilities you approved (from `npm run discover`).
- `config/activities.json` — your yes/no for each activity name, with when/why.
- `config/overrides.json` — quoted notices applied on top of the tables.

## Judgement calls (worth knowing)
- "Play Free" appears at the end of a table cell; every time in that cell is treated as free
  (matches the City's "free admission to drop-in swimming, skating ... on Saturdays").
- Back-to-back slots of the same activity at the same place are merged (11:15–12:15 + 12:15–1:15 → 11:15–1:15).
- A date-specific (holiday) table replaces the weekly tables for its dates.
