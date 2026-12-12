// Render data/sessions.json (from parse.mjs) as a printable timetable: ONE WEEK PER PAGE, letter portrait,
// designed for a black & white printer. Each day is a row split into Morning / Afternoon / Evening;
// swims (wave icon) then skates (skate icon) in each, in time order, with aligned columns.
// Usage: node scripts/render.mjs [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--out name]
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const FROM = arg('--from', '2026-12-12'), TO = arg('--to', '2027-01-03'), OUT = arg('--out', 'schedule');

// ---- validate dates before doing anything
for (const [k, v] of [['--from', FROM], ['--to', TO]])
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(new Date(v + 'T12:00:00Z'))) { console.error(`${k} ${v}: use YYYY-MM-DD, e.g. --from 2026-12-12 --to 2027-01-03`); process.exit(1); }
if (FROM > TO) { console.error(`--from ${FROM} is after --to ${TO}. Did you mean --from ${TO.slice(0, 4) < FROM.slice(0, 4) ? FROM.slice(0, 4) - 1 + FROM.slice(4) : TO} --to ${TO.slice(0, 4) < FROM.slice(0, 4) ? +FROM.slice(0, 4) + TO.slice(4) : FROM}?`); process.exit(1); }
if ((new Date(TO) - new Date(FROM)) / 864e5 > 62) { console.error(`${FROM} to ${TO} is more than 9 weeks. Try a shorter range.`); process.exit(1); }

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MON = MONTHS.map(m => m.slice(0, 3));
const D = s => new Date(s + 'T12:00:00Z');
const iso = d => d.toISOString().slice(0, 10);
const wdi = s => (D(s).getUTCDay() + 6) % 7;
const wd = s => DAYS[wdi(s)];
const md = s => `${MON[D(s).getUTCMonth()]} ${D(s).getUTCDate()}`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'sessions.json'), 'utf8'));
const facilities = data.facilities;
if (!facilities.some(f => f.coverage.some(c => c.from <= TO && c.to >= FROM))) {
  console.error(`No saved schedule covers ${FROM} to ${TO} (snapshot ${data.snapshot}). Run \`npm run fetch\` and \`npm run parse\` first, or check the dates.`); process.exit(1); }
// staleness: the City posts cancellations and added sessions days ahead, so old snapshots go stale
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const AGE = Math.round((new Date(TODAY) - new Date(data.snapshot)) / 864e5);
const STALE = AGE > 5;
if (STALE) console.warn(`!! Schedules were saved ${AGE} days ago (${data.snapshot}). Run \`npm run fetch\` then \`npm run parse\` for current changes; the sheet will say it is out of date.`);
const nameOf = code => facilities.find(f => f.code === code)?.short || code;

// ---- times: the column says morning/afternoon/evening, so no am/pm
const hm = m => { const h = Math.floor(m / 60) % 12 || 12, mm = m % 60; return h + (mm ? ':' + String(mm).padStart(2, '0') : ''); };
const ampm = m => (m < 720 ? 'am' : 'pm');
const span = s => `${hm(s.start)}–${hm(s.end)}`;
const spanFull = s => ampm(s.start) === ampm(s.end) ? `${hm(s.start)}–${hm(s.end)} ${ampm(s.end)}` : `${hm(s.start)} ${ampm(s.start)}–${hm(s.end)} ${ampm(s.end)}`;
const BANDS = [['Morning', 'before noon', 0, 720], ['Afternoon', 'noon to 5', 720, 1020], ['Evening', 'after 5', 1020, 1440]];
const LABEL = { 'Public (kids pool)': 'Kids pool' };
const lab = s => LABEL[s.label] || s.label;

// ---- per-date view
const dates = []; for (let d = D(FROM); d <= D(TO); d = new Date(+d + 864e5)) dates.push(iso(d));
const kindsOf = f => new Set(f.coverage.map(c => c.kind));
const day = dates.map(date => {
  const out = { date };
  for (const kind of ['pool', 'rink']) {
    const fs_ = facilities.filter(f => kindsOf(f).has(kind));
    const covered = f => f.coverage.some(c => c.kind === kind && c.from <= date && date <= c.to);
    out[kind] = {
      sessions: fs_.flatMap(f => f.sessions.filter(s => s.kind === kind && s.date === date).map(s => ({ ...s, f })))
        .sort((a, b) => a.start - b.start || a.end - b.end || a.f.code.localeCompare(b.f.code))
        // merge back-to-back slots of the same activity at the same place (11:15–12:15 + 12:15–1:15 → 11:15–1:15)
        .reduce((acc, s) => { const p = acc.find(q => q.f === s.f && q.label === s.label && q.end === s.start && q.free === s.free && q.reserve === s.reserve);
          if (p) p.end = s.end; else acc.push({ ...s }); return acc; }, [])
        .sort((a, b) => a.start - b.start || a.end - b.end || a.f.code.localeCompare(b.f.code)),
      closed: fs_.filter(f => f.coverage.some(c => c.kind === kind && c.closedDates?.includes(date))).map(f => f.code),
      unknown: fs_.filter(f => !covered(f)).map(f => f.code),
    };
  }
  return out;
});

// ---- icons (solid black, print-safe)
const ICON = {
  pool: '<svg class="ic" viewBox="0 0 16 12"><path d="M1 3.5c1.7-1.8 3.3 1.8 5 0s3.3 1.8 5 0 2.8 1.6 4 0M1 8.5c1.7-1.8 3.3 1.8 5 0s3.3 1.8 5 0 2.8 1.6 4 0" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  rink: '<svg class="ic" viewBox="0 0 16 13"><path d="M3.2 1h3.6v4.6l4.6 1.3c1.6.5 2.3 1.4 2.3 2.6v.6H3.2z" fill="currentColor"/><path d="M2 12h12.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
};

// ---- html pieces
const entry = s => `<div class="e${s.free ? ' free' : ''}${/Kids pool|Preschool/.test(lab(s)) ? ' kid' : ''}">${ICON[s.kind]}<span class="t">${span(s)}${s.suspect ? ' pm?' : ''}</span><span class="a">${esc(lab(s))}${s.free ? '<b>★</b>' : ''}</span><span class="p${s.cont ? ' ditto' : ''}">${s.cont ? '″' : esc(s.f.short)}${s.reserve === 'required' ? '<i>†</i>' : ''}</span></div>`;
// Keep a place's back-to-back sessions together (e.g. skates split by a Zamboni break): sessions at the same
// facility with a gap of <= 20 min form a group; groups are ordered by their first start, rows within by time.
const GROUP_GAP = 20;
const grouped = list => {
  const groups = [];
  for (const s of list) {
    const g = groups.find(g => g[0].f === s.f && s.start - g.at(-1).end <= GROUP_GAP && s.start >= g.at(-1).start);
    if (g) g.push(s); else groups.push([s]);
  }
  return groups.sort((a, b) => a[0].start - b[0].start || a[0].f.code.localeCompare(b[0].f.code))
    .flatMap(g => g.map((s, i) => ({ ...s, cont: i > 0 })));
};
const band = (dd, lo, hi) => {
  const pick = k => dd[k].sessions.filter(s => s.start >= lo && s.start < hi);
  const sw = pick('pool'), sk = pick('rink');
  return `<td class="band"><div class="g">${grouped(sw).map(entry).join('')}${sw.length && sk.length ? '<div class="gap"></div>' : ''}${grouped(sk).map(entry).join('')}</div></td>`;
};
const noteText = (x, what) => [
  x.closed.length && `${what} closed: ${x.closed.map(nameOf).join(', ')}`,
  x.unknown.length && `${what} not posted yet: ${x.unknown.map(nameOf).join(', ')}`].filter(Boolean);
const row = dd => {
  const n = [...noteText(dd.pool, 'Swim'), ...noteText(dd.rink, 'Skate')];
  const we = wdi(dd.date) >= 5;
  return `<tbody class="day${we ? ' we' : ''}"><tr>
    <th class="dt" rowspan="${n.length ? 2 : 1}"><span class="w">${wd(dd.date)}</span><span class="n">${D(dd.date).getUTCDate()}</span><span class="m">${MON[D(dd.date).getUTCMonth()]}</span></th>
    ${BANDS.map(([, , lo, hi]) => band(dd, lo, hi)).join('')}</tr>
    ${n.length ? `<tr class="nt"><td colspan="3">${n.map(esc).join('<span class="sep">·</span>')}</td></tr>` : ''}</tbody>`;
};

// group dates into Mon–Sun weeks (partial weeks at the ends keep only the requested days)
const weeks = []; for (const dd of day) { if (!weeks.length || wdi(dd.date) === 0) weeks.push([]); weeks.at(-1).push(dd); }

const places = facilities.map(f => `<div class="pl"><b>${esc(f.short)}</b> ${esc(f.name)}${f.address ? `, ${esc(f.address.split(',')[0])}` : ''}</div>`).join('');
const fnotes = facilities.flatMap(f => [...new Set(f.coverage.filter(c => c.note).map(c => `${f.short}: ${c.note}`))]);
const idle = facilities.filter(f => !f.sessions.some(s => s.date >= FROM && s.date <= TO));
if (idle.length) fnotes.push(`${idle.map(f => f.short).join(', ')}: nothing you picked is scheduled`);

const checksFor = wk => { const all = wk.flatMap(d => [...d.pool.sessions, ...d.rink.sessions]);
  return all.length ? [0.15, 0.5, 0.85].map(p => all[Math.floor(p * (all.length - 1))]) : []; };
const rangeTitle = wk => { const a = D(wk[0].date), b = D(wk.at(-1).date);
  return a.getUTCMonth() === b.getUTCMonth() ? `${MONTHS[a.getUTCMonth()]} ${a.getUTCDate()}–${b.getUTCDate()}`
    : `${MON[a.getUTCMonth()]} ${a.getUTCDate()} – ${MON[b.getUTCMonth()]} ${b.getUTCDate()}`; };

const page = wk => {
  const allWeek = k => [...new Set(wk[0][k].unknown)].filter(c => wk.every(d => d[k].unknown.includes(c)));
  const wkUnknown = [...new Set([...allWeek('pool'), ...allWeek('rink')])];
  const sus = wk.flatMap(d => [...d.pool.sessions, ...d.rink.sessions].filter(s => s.suspect).map(s => `${wd(s.date)} ${md(s.date)} · ${s.f.short} · ${lab(s)}: ${s.suspect}.`));
  const days = wk.map(d => ({ ...d, pool: { ...d.pool, unknown: d.pool.unknown.filter(c => !wkUnknown.includes(c)) },
                                     rink: { ...d.rink, unknown: d.rink.unknown.filter(c => !wkUnknown.includes(c)) } }));
  return `<div class="page">
<header>
  <div class="ttl"><span class="h">Swim &amp; Skate</span><span class="r">${rangeTitle(wk)}, ${D(wk.at(-1).date).getUTCFullYear()}</span></div>
  <div class="sub">City of Ottawa drop-ins · Kanata · Stittsville · Carp · Bells Corners<br>Schedules saved ${esc(data.snapshot)} · they change, so check ottawa.ca before you go</div>
</header>
${STALE ? `<div class="stale">These schedules were saved ${AGE} days before printing (${esc(data.snapshot)}). Recent cancellations may be missing.</div>` : ''}
<div class="key">
  <span>${ICON.pool} Swim</span><span>${ICON.rink} Skate</span>
  <span class="kfree"><b>★</b> Free with kids (Play Free)</span><span><i>†</i> Reserve a spot online</span>
  ${wkUnknown.length ? `<span class="kun">Not posted yet for this week: ${wkUnknown.map(nameOf).join(', ')}</span>` : ''}
</div>
<table>
<colgroup><col class="c0"><col><col><col></colgroup>
<thead><tr><th></th>${BANDS.map(([a, b]) => `<th><span>${a}</span> ${b}</th>`).join('')}</tr></thead>
${days.map(row).join('')}
</table>
<footer>
  <div class="box places"><h4>Places</h4><div class="cols">${places}</div>${fnotes.length ? `<div class="fn">${fnotes.map(esc).join(' · ')}</div>` : ''}${sus.length ? `<div class="sus"><b>? Check:</b> ${sus.map(esc).join(' ')}</div>` : ''}</div>
  <div class="box"><h4>★ Free with kids</h4>Play Free: “free drop-in activities for children and youth (aged 17 and under), and accompanying adults.” Saturdays, or Sundays at arenas with no Saturday public or family skate. Wave swim not included.
    <h4 class="ck">Spot-check on ottawa.ca</h4>${checksFor(wk).map(s => `<div>☐ ${wd(s.date)} ${md(s.date)} · ${esc(s.f.short)} · ${esc(lab(s))} ${s.kind === 'rink' ? 'skate' : 'swim'} ${spanFull(s)}${s.free ? ' ★' : ''}</div>`).join('')}</div>
</footer></div>`;
};

const html = `<!doctype html><html><head><meta charset="utf-8"><title>Swim & Skate</title><style>
@page { size: letter; margin: 0.5in; }
${[['Regular',400],['Medium',500],['SemiBold',600],['Bold',700]].map(([n, w]) => `@font-face { font-family: "Barlow Condensed"; font-weight: ${w}; src: url("file://${path.join(ROOT, 'fonts', `BarlowCondensed-${n}.ttf`)}"); }`).join('\n')}
* { box-sizing: border-box; }
html, body { margin: 0; color: #000; }
body { font-family: "Avenir Next Condensed", "Barlow Condensed", sans-serif; font-weight: 500; }
.page { width: 7.5in; height: 9.9in; overflow: hidden; display: flex; flex-direction: column; font-size: 10pt; line-height: 1.22; }
.page + .page { break-before: page; }

header { display: flex; justify-content: space-between; align-items: flex-end; padding-bottom: .35em; border-bottom: 3px solid #000; }
.ttl { display: flex; align-items: baseline; gap: .45em; white-space: nowrap; }
.ttl .h { font: 700 2.9em/1 "DIN Condensed", "Avenir Next Condensed", "Barlow Condensed", sans-serif; letter-spacing: .01em; text-transform: uppercase; }
.ttl .r { font-size: 2em; font-weight: 400; }
.sub { text-align: right; font-size: .78em; line-height: 1.35; color: #222; }

.stale { margin-top: .35em; padding: .2em .5em; border: 2px solid #000; font-weight: 700; font-size: .9em; }
.key { display: flex; flex-wrap: wrap; gap: .2em 1.4em; align-items: center; font-size: .85em; padding: .45em 0 .5em; }
.key span { display: inline-flex; align-items: center; gap: .3em; }
.key .kfree { background: #e3e3e3; padding: 0 .4em; }
.key .kun { margin-left: auto; font-weight: 700; }
.key i, .e i { font-style: normal; font-weight: 700; }
.ic { width: 1.05em; height: .85em; flex: 0 0 auto; }

table { width: 100%; border-collapse: collapse; table-layout: fixed; flex-shrink: 0; }
col.c0 { width: 3.4em; }
thead th { text-align: left; font-size: .78em; font-weight: 500; padding: 0 .5em .25em; color: #333; }
thead th span { font-weight: 700; text-transform: uppercase; letter-spacing: .08em; color: #000; margin-right: .3em; }
tbody.day { border-top: 1px solid #000; }
tbody.day.we { border-top: 2.5px solid #000; }
tbody.day:last-of-type { border-bottom: 1px solid #000; }
th.dt { vertical-align: top; text-align: left; padding: .35em .3em .3em 0; }
th.dt .w { display: block; font-size: .78em; font-weight: 700; text-transform: uppercase; letter-spacing: .1em; }
th.dt .n { display: block; font: 700 2.3em/.95 "DIN Condensed", "Barlow Condensed", sans-serif; }
th.dt .m { display: block; font-size: .72em; text-transform: uppercase; letter-spacing: .08em; }
tbody.we th.dt .w { background: #000; color: #fff; display: inline-block; padding: 0 .25em; }
td.band { vertical-align: top; padding: .45em .45em .4em; border-left: 1px solid #bbb; }
.gap { height: .3em; grid-column: 1 / -1; }

/* one session per grid row: icon | time | activity | place. Each cell sizes its columns to its longest entry. */
.g { display: grid; grid-template-columns: 1.7em max-content max-content 1fr; align-items: baseline; margin: 0 -.2em; }
.e { display: contents; }
.e > * { padding: .05em .35em .05em 0; }
.e > .ic { padding: 0; margin: .2em .45em 0 .2em; align-self: start; width: 1.05em; height: .85em; }
.e > .p { padding-right: .2em; } .e > .p.ditto { padding-left: 1.2em; }
.e.free > * { background: #e3e3e3; }
.e.free > svg { box-shadow: -.2em 0 0 .2em #e3e3e3, .45em 0 0 .2em #e3e3e3; }
.e .t { font-variant-numeric: tabular-nums; font-weight: 600; white-space: nowrap; }
.e .a { font-weight: 700; white-space: nowrap; }
.e.kid .a { font-style: italic; }
.e .p { white-space: normal; }
.e .a b { margin-left: .2em; }
.e .p i { margin-left: .1em; font-size: .9em; }
.e.free { background: #e3e3e3; }

tr.nt td { font-size: .76em; font-style: italic; padding: 0 .55em .35em; color: #222; }
tr.nt .sep { margin: 0 .5em; }

footer { flex-shrink: 0; margin-top: auto; padding-top: .55em; display: grid; grid-template-columns: 1.5fr 1fr; gap: .7em; font-size: .74em; line-height: 1.32; }
footer .box { border-top: 2px solid #000; padding-top: .25em; }
footer h4 { margin: 0 0 .15em; font-size: 1.1em; text-transform: uppercase; letter-spacing: .06em; }
footer .ck { margin-top: .45em; }
.places .cols { columns: 2; column-gap: 1.2em; }
.sus { margin-top: .3em; font-weight: 600; } .pl { break-inside: avoid; } .pl b { font-weight: 700; } .fn { margin-top: .3em; font-style: italic; }
</style></head><body>${weeks.map(page).join('')}</body></html>`;

const outHtml = path.join(ROOT, 'out', OUT + '.html');
fs.writeFileSync(outHtml, html);
const browser = await chromium.launch({ channel: 'chrome' });
const pg = await browser.newPage({ viewport: { width: 816, height: 1056 } });
await pg.emulateMedia({ media: 'print' });
await pg.goto('file://' + outHtml);
await pg.evaluate(() => document.fonts.ready);
// shrink each page's text only as much as needed to fit (never below 6.5pt)
const sizes = await pg.$$eval('.page', ps => ps.map(p => { let f = 10;
  while (p.scrollHeight > p.clientHeight + 1 && f > 6.5) { f -= 0.1; p.style.fontSize = f.toFixed(1) + 'pt'; }
  return { f: +f.toFixed(1), fits: p.scrollHeight <= p.clientHeight + 1 }; }));
await pg.pdf({ path: outHtml.replace('.html', '.pdf'), preferCSSPageSize: true, printBackground: true });
for (const f of fs.readdirSync(path.join(ROOT, 'out')).filter(f => f.startsWith(OUT + '-p') && f.endsWith('.png'))) fs.unlinkSync(path.join(ROOT, 'out', f));
const els = await pg.$$('.page');
for (let i = 0; i < els.length; i++) await els[i].screenshot({ path: outHtml.replace('.html', `-p${i + 1}.png`) });
await browser.close();
sizes.forEach((s, i) => console.log(`page ${i + 1} (${md(weeks[i][0].date)}–${md(weeks[i].at(-1).date)}): ${s.f}pt${s.fits ? '' : '  !! STILL OVERFLOWS'}`));
console.log('wrote', outHtml.replace('.html', '.pdf'));
