// Render data/sessions.json (from parse.mjs) as a printable timetable: ONE WEEK PER PAGE, letter portrait,
// designed for a black & white printer. Each day is a row split into Morning / Afternoon / Evening;
// swims (wave icon) then skates (skate icon) in each, in time order, with aligned columns.
// Usage: node scripts/render.mjs [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--out name]
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { sheetHtml, fitSheet, SHEET_CSS } from './sheet.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const FROM = arg('--from', '2026-12-12'), TO = arg('--to', '2027-01-03'), OUT = arg('--out', 'schedule');

// ---- validate dates before doing anything
for (const [k, v] of [['--from', FROM], ['--to', TO]])
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(new Date(v + 'T12:00:00Z'))) { console.error(`${k} ${v}: use YYYY-MM-DD, e.g. --from 2026-12-12 --to 2027-01-03`); process.exit(1); }
if (FROM > TO) { console.error(`--from ${FROM} is after --to ${TO}. Did you mean --from ${TO.slice(0, 4) < FROM.slice(0, 4) ? FROM.slice(0, 4) - 1 + FROM.slice(4) : TO} --to ${TO.slice(0, 4) < FROM.slice(0, 4) ? +FROM.slice(0, 4) + TO.slice(4) : FROM}?`); process.exit(1); }
if ((new Date(TO) - new Date(FROM)) / 864e5 > 62) { console.error(`${FROM} to ${TO} is more than 9 weeks. Try a shorter range.`); process.exit(1); }

const D = s => new Date(s + 'T12:00:00Z');
const iso = d => d.toISOString().slice(0, 10);
const wdi = s => (D(s).getUTCDay() + 6) % 7;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const md = s => `${MON[D(s).getUTCMonth()]} ${D(s).getUTCDate()}`;

const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'sessions.json'), 'utf8'));
const facilities = data.facilities;
if (!facilities.some(f => f.coverage.some(c => c.from <= TO && c.to >= FROM))) {
  console.error(`No saved schedule covers ${FROM} to ${TO} (snapshot ${data.snapshot}). Run \`npm run fetch\` and \`npm run parse\` first, or check the dates.`); process.exit(1); }
// staleness: the City posts cancellations and added sessions days ahead, so old snapshots go stale
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const AGE = Math.round((new Date(TODAY) - new Date(data.snapshot)) / 864e5);
const STALE = AGE > 5;
if (STALE) console.warn(`!! Schedules were saved ${AGE} days ago (${data.snapshot}). Run \`npm run fetch\` then \`npm run parse\` for current changes; the sheet will say it is out of date.`);

const LABEL = { 'Public (kids pool)': 'Kids pool' };

// ---- per-date view
const dates = []; for (let d = D(FROM); d <= D(TO); d = new Date(+d + 864e5)) dates.push(iso(d));
const kindsOf = f => new Set(f.coverage.map(c => c.kind));
const days = dates.map(date => {
  const out = { d: date, s: [], closed: {}, unknown: {} };
  for (const kind of ['pool', 'rink']) {
    const fs_ = facilities.filter(f => kindsOf(f).has(kind));
    const covered = f => f.coverage.some(c => c.kind === kind && c.from <= date && date <= c.to);
    out.s.push(...fs_.flatMap(f => f.sessions.filter(s => s.kind === kind && s.date === date).map(s => ({ ...s, f })))
      .sort((a, b) => a.start - b.start || a.end - b.end || a.f.code.localeCompare(b.f.code))
      // merge back-to-back slots of the same activity at the same place (11:15–12:15 + 12:15–1:15 → 11:15–1:15)
      .reduce((acc, s) => { const p = acc.find(q => q.f === s.f && q.label === s.label && q.end === s.start && q.free === s.free && q.reserve === s.reserve);
        if (p) p.end = s.end; else acc.push({ ...s }); return acc; }, [])
      .sort((a, b) => a.start - b.start || a.end - b.end || a.f.code.localeCompare(b.f.code))
      .map(s => ({ k: kind, l: LABEL[s.label] || s.label, a: s.start, b: s.end, f: s.f.code, fr: s.free, r: s.reserve === 'required', q: s.suspect })));
    out.closed[kind] = fs_.filter(f => f.coverage.some(c => c.kind === kind && c.closedDates?.includes(date))).map(f => f.code);
    out.unknown[kind] = fs_.filter(f => !covered(f)).map(f => f.code);
  }
  return out;
});
const weeks = []; for (const dd of days) { if (!weeks.length || wdi(dd.d) === 0) weeks.push([]); weeks.at(-1).push(dd); }

const body = sheetHtml({ snapshot: data.snapshot, age: AGE, days, kinds: { pool: true, rink: true }, filters: '',
  idle: 'nothing you picked is scheduled',
  places: facilities.map(f => ({ c: f.code, s: f.short, notes: [...new Set(f.coverage.filter(c => c.note).map(c => c.note))] })) });

const html = `<!doctype html><html><head><meta charset="utf-8"><title>Swim & Skate</title><style>
@page { size: letter; margin: 0.5in; }
${[['Regular',400],['Medium',500],['SemiBold',600],['Bold',700]].map(([n, w]) => `@font-face { font-family: "Barlow Condensed"; font-weight: ${w}; src: url("file://${path.join(ROOT, 'fonts', `BarlowCondensed-${n}.ttf`)}"); }`).join('\n')}
html, body { margin: 0; color: #000; }
${SHEET_CSS}</style></head><body>${body}</body></html>`;

const outHtml = path.join(ROOT, 'out', OUT + '.html');
fs.writeFileSync(outHtml, html);
const browser = await chromium.launch({ channel: 'chrome' });
const pg = await browser.newPage({ viewport: { width: 816, height: 1056 } });
await pg.emulateMedia({ media: 'print' });
await pg.goto('file://' + outHtml);
await pg.evaluate(() => document.fonts.ready);
// shrink each page's text only as much as needed to fit (never below 6.5pt)
const sizes = await pg.$$eval('.page', fitSheet);
await pg.pdf({ path: outHtml.replace('.html', '.pdf'), preferCSSPageSize: true, printBackground: true });
for (const f of fs.readdirSync(path.join(ROOT, 'out')).filter(f => f.startsWith(OUT + '-p') && f.endsWith('.png'))) fs.unlinkSync(path.join(ROOT, 'out', f));
const els = await pg.$$('.page');
for (let i = 0; i < els.length; i++) await els[i].screenshot({ path: outHtml.replace('.html', `-p${i + 1}.png`) });
await browser.close();
sizes.forEach((s, i) => console.log(`page ${i + 1} (${md(weeks[i][0].d)}–${md(weeks[i].at(-1).d)}): ${s.f}pt${s.fits ? '' : '  !! STILL OVERFLOWS'}`));
console.log('wrote', outHtml.replace('.html', '.pdf'));
