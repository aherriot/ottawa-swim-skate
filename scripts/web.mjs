// Build an interactive, self-contained web page (site/index.html) from data/sessions.json.
// Mobile first, works on desktop. No external scripts or requests; its Print button lays out the printable sheet
// (scripts/sheet.mjs) with the viewer's filters, using site/fonts/ only where Avenir Next Condensed is missing.
// Usage: node scripts/web.mjs [--from YYYY-MM-DD] [--to YYYY-MM-DD]
//   default range: snapshot date through the last date any saved schedule covers (max 9 weeks).
//   The page itself hides days before "today" (Ottawa time) when it is opened.
import fs from 'node:fs';
import path from 'node:path';
import { sheetHtml, fitSheet, SHEET_CSS } from './sheet.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'sessions.json'), 'utf8'));
const facilities = data.facilities;
const D = s => new Date(s + 'T12:00:00Z');
const iso = d => d.toISOString().slice(0, 10);
const addDays = (s, n) => iso(new Date(+D(s) + n * 864e5));
const lastCovered = facilities.flatMap(f => f.coverage.map(c => c.to)).sort().at(-1);
const FROM = arg('--from', data.snapshot);
let TO = arg('--to', lastCovered);
for (const [k, v] of [['--from', FROM], ['--to', TO]])
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(D(v))) { console.error(`${k} ${v}: use YYYY-MM-DD`); process.exit(1); }
if (FROM > TO) { console.error(`--from ${FROM} is after --to ${TO}`); process.exit(1); }
if (TO > addDays(FROM, 62)) TO = addDays(FROM, 62);

const LABEL = { 'Public (kids pool)': 'Kids pool' };
const kindsOf = f => new Set(f.coverage.map(c => c.kind));
const dates = []; for (let d = FROM; d <= TO; d = addDays(d, 1)) dates.push(d);

// Same rules as the printed sheet: merge back-to-back slots of the same activity at the same place.
const days = dates.map(date => {
  const out = { d: date, s: [], n: [] };
  for (const kind of ['pool', 'rink']) {
    const fs_ = facilities.filter(f => kindsOf(f).has(kind));
    const list = fs_.flatMap(f => f.sessions.filter(s => s.kind === kind && s.date === date).map(s => ({ ...s, f })))
      .sort((a, b) => a.start - b.start || a.end - b.end || a.f.code.localeCompare(b.f.code))
      .reduce((acc, s) => { const p = acc.find(q => q.f === s.f && q.label === s.label && q.end === s.start && q.free === s.free && q.reserve === s.reserve);
        if (p) { p.end = s.end; p.srcs.push(s.src); } else acc.push({ ...s, srcs: [s.src] }); return acc; }, [])
      .sort((a, b) => a.start - b.start || a.end - b.end || a.f.code.localeCompare(b.f.code));
    for (const s of list) out.s.push({ k: kind, l: LABEL[s.label] || s.label, a: s.start, b: s.end, f: s.f.code,
      ...(s.free ? { fr: 1 } : {}), ...(s.reserve === 'required' ? { r: 1 } : {}), ...(s.suspect ? { q: s.suspect } : {}) });
    const closed = fs_.filter(f => f.coverage.some(c => c.kind === kind && c.closedDates?.includes(date))).map(f => f.code);
    const unknown = fs_.filter(f => !f.coverage.some(c => c.kind === kind && c.from <= date && date <= c.to)).map(f => f.code);
    if (closed.length) out.n.push({ k: kind, x: 'closed', f: closed });
    if (unknown.length) out.n.push({ k: kind, x: 'unknown', f: unknown });
  }
  out.s.sort((x, y) => x.a - y.a || x.b - y.b);
  return out;
});

// City notices outside the tables (added/cancelled sessions, closures), shown word for word on each day they mention.
const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const toIso = (mon, d) => { const m = MONTHS.indexOf(mon.toLowerCase()), y0 = +data.snapshot.slice(0, 4);
  return [y0 - 1, y0, y0 + 1].map(y => `${y}-${String(m + 1).padStart(2, '0')}-${String(+d).padStart(2, '0')}`)
    .sort((a, b) => Math.abs(D(a) - D(data.snapshot)) - Math.abs(D(b) - D(data.snapshot)))[0]; };
const DRE = /(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday),?\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})/gi;
const datesOf = line => { const ds = [...line.matchAll(DRE)].map(m => toIso(m[1], m[2])), out = [];
  if (/ to /i.test(line) && ds.length === 2) { for (let d = ds[0]; d <= ds[1]; d = addDays(d, 1)) out.push(d); return out; }
  if (/^until\b/i.test(line) && ds.length === 1) { for (let d = data.snapshot; d <= ds[0]; d = addDays(d, 1)) out.push(d); return out; }
  return ds; };
// split a notice block into per-date pieces: [heading] date line + the detail lines under it
const segments = text => { const L = text.split(' | ').map(x => x.trim()).filter(Boolean), segs = []; let head = '', cur = null;
  L.forEach((line, i) => { const ds = datesOf(line);
    if (ds.length) { cur = { head, dates: ds, line, detail: [] }; segs.push(cur); head = ''; }
    else if (i + 1 < L.length && datesOf(L[i + 1]).length) head = line;
    else if (cur) cur.detail.push(line); else head = line; });
  return segs; };
const ACT = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'activities.json'), 'utf8'));
const HIDDEN = Object.entries(ACT).filter(([k, v]) => !k.startsWith('_') && !v.show).map(([k]) => k.toLowerCase());
const MD = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}\b/gi;
const tidy = x => x.replace(DRE, '').replace(MD, '').replace(/^(?:[\s,.:–-]+|to\b|and\b|until\b)+/i, '').replace(/[\s,]+$/, '').trim();
const HOURS = /^\d{1,2}(:\d\d)?\s*(am|pm)?\s*(to|–|-)\s*\d{1,2}(:\d\d)?\s*(am|pm)$/i;   // building opening hours, not drop-ins
for (const f of facilities) { const seen = new Set();
  for (const text of f.notices || []) for (const g of segments(text)) {
    const detail = tidy(g.detail.join(' ').trim() || g.line);
    if (!detail || HOURS.test(detail) || /please see|see the|for more information/i.test(detail)) continue;
    if (HIDDEN.some(h => detail.toLowerCase().startsWith(h))) continue;           // about an activity you hid
    const head = g.head === 'City notice' ? '' : tidy(g.head);   // that one is pull.mjs's stand-in, not the City's words
    const useHead = head && !/\d/.test(head) && !detail.toLowerCase().startsWith(head.toLowerCase().replace(/,.*/, ''));
    const msg = (useHead ? head + ': ' : '') + detail.charAt(0).toUpperCase() + detail.slice(1);
    for (const d of g.dates) { const key = d + '|' + detail.toLowerCase(); if (seen.has(key)) continue; seen.add(key);
      const day = days.find(x => x.d === d); if (day) (day.c ||= []).push({ f: f.code, t: msg }); } } }

const places = facilities.map(f => ({ c: f.code, s: f.short, n: f.name, ad: f.address || '', u: f.url || '',
  k: [...kindsOf(f)].filter(k => f.sessions.some(s => s.kind === k)),
  notes: [...new Set(f.coverage.filter(c => c.note).map(c => c.note))] }));
// Credit the ottrec dataset with its own attribution text (required by its licence) plus a link to ottrec.ca.
// Its address line is left out because we don't use its addresses (ours are in config/facilities.json).
const attribution = (data.source?.attribution || []).filter(t => !/^address data/i.test(t));
const escH = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const link = (u, t) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`;
const creditHtml = `<p class="credit">Created by <b>Andrew Herriot</b> · ${link('https://aherriot.com', 'aherriot.com')}</p>` + (attribution.length ? `
 <p class="credit data">Schedule data from ${link('https://ottrec.ca/', 'ottrec.ca')}. ${
  attribution.map(t => escH(t).replace(/https:\/\/\S+/g, u => link(u, u.replace('https://', '')))).join('<br>')}</p>` : '');
const payload = { ...(attribution.length ? { credit: attribution } : {}), snapshot: data.snapshot, built: new Date().toISOString(), from: FROM, to: TO, places, days };
const json = JSON.stringify(payload).replace(/</g, '\\u003c');

const html = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Swim &amp; Skate · Kanata area</title>
<meta name="description" content="City of Ottawa drop-in public swimming and skating in Kanata, Stittsville, Carp and Bells Corners, by day, with free (Play Free) sessions marked.">
<meta name="theme-color" content="#f0f6f7" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0c1416" media="(prefers-color-scheme: dark)">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Swim & Skate">
<style>
${[['Regular',400],['Medium',500],['SemiBold',600],['Bold',700]].map(([n, w]) => `@font-face{font-family:"Barlow Condensed";font-weight:${w};font-display:swap;src:url("fonts/BarlowCondensed-${n}.ttf") format("truetype")}`).join('\n')}
:root{color-scheme:light dark;
 --paper:light-dark(#f0f6f7,#0c1416);--ink:light-dark(#102a33,#e4eef0);--mute:light-dark(#5a6873,#8d9ba6);
 --hair:light-dark(#d3dce2,#26313a);--wash:light-dark(#e6ecf0,#17212a);
 --accent:light-dark(#e4572e,#ff8a66);--hl:light-dark(#fff1b0,#3a3312);
 --brand:light-dark(#1d2a5c,#c9d2ff);--on:light-dark(#fff,#0b1218);
 --swim:light-dark(#007a85,#4fd1dc);--skate:light-dark(#3f3d9e,#9f9cf2);
 --body:"Avenir Next Condensed","Barlow Condensed","Arial Narrow",system-ui,sans-serif;
 --disp:"DIN Condensed","Barlow Condensed","Avenir Next Condensed","Arial Narrow",sans-serif;
 --pad:max(18px,env(safe-area-inset-left))}
*{box-sizing:border-box;min-width:0}
html{scroll-padding-top:var(--sp,150px);-webkit-text-size-adjust:100%}
body{margin:0;background:var(--paper);color:var(--ink);font:500 17px/1.35 var(--body);overflow-x:clip;font-synthesis:none}
button{font:inherit;color:inherit}
a{color:inherit;text-decoration-thickness:1px;text-underline-offset:3px}
.wrap{max-width:1280px;margin:0 auto;padding-left:var(--pad);padding-right:max(18px,env(safe-area-inset-right))}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.hidden{display:none!important}

/* masthead: the printed sheet's header */
header.top{padding-top:calc(18px + env(safe-area-inset-top))}
.mast{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:6px 24px;padding-bottom:8px;border-bottom:3px solid var(--brand)}
h1{margin:0;color:var(--brand);font:700 clamp(44px,10vw,76px)/.86 var(--disp);text-transform:uppercase;letter-spacing:.005em;padding-top:.08em}
.sub{margin:0;font-size:15px;line-height:1.3;color:var(--mute)}
@media(min-width:700px){.sub{text-align:right}}
.meta{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 20px;padding:9px 0;font-size:15px;color:var(--mute)}
.print{display:flex;align-items:center;gap:12px}
.pbtn{display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 13px;border:1.5px solid var(--ink);border-radius:2px;background:none;font-weight:700;font-size:14px;letter-spacing:.07em;text-transform:uppercase;cursor:pointer}
.pbtn:hover{background:var(--ink);color:var(--paper)}
.pbtn svg{width:16px;height:16px}
.stale{margin:0 0 10px;border:2px solid var(--accent);color:var(--accent);padding:6px 10px;font-weight:700}

/* sticky controls */
.bar{position:sticky;top:0;z-index:5;background:color-mix(in srgb,var(--paper) 94%,transparent);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);border-bottom:1px solid var(--ink)}
.filters,.strip{display:flex;overflow-x:auto;scrollbar-width:none}
.filters::-webkit-scrollbar,.strip::-webkit-scrollbar{display:none}
.filters{gap:6px;padding:10px 0;border-top:1px solid var(--hair)}
.chip{flex:none;display:inline-flex;align-items:center;gap:6px;height:34px;padding:0 12px;border:1px solid var(--hair);border-radius:2px;background:none;font-size:14px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;white-space:nowrap;cursor:pointer}
.chip svg{width:15px;height:12px}
.chip:hover{border-color:var(--ink)}
.chip[aria-pressed=true]{background:var(--ink);border-color:var(--ink);color:var(--paper)}
#f-pool[aria-pressed=true]{background:var(--swim);border-color:var(--swim);color:var(--on)}
#f-rink[aria-pressed=true]{background:var(--skate);border-color:var(--skate);color:var(--on)}
#f-pool[aria-pressed=false] svg{color:var(--swim)}#f-rink[aria-pressed=false] svg{color:var(--skate)}
.chip.free[aria-pressed=true]{background:var(--hl);color:var(--ink)}
.chip.place{text-transform:none;letter-spacing:0;font-size:16px;font-weight:500}
.chip.place[aria-pressed=true]{background:none;color:var(--ink);border-color:var(--hair)}
.chip.place[aria-pressed=true]:hover{border-color:var(--ink)}
.chip.place[aria-pressed=false]{color:var(--mute);text-decoration:line-through;border-style:dashed}
.sep{flex:none;width:1px;background:var(--hair);margin:4px 6px}
.strip{border-top:1px solid var(--hair)}
.day-btn{flex:none;width:52px;padding:6px 0 5px;border:0;border-right:1px solid var(--hair);background:none;text-align:center;cursor:pointer;line-height:1}
.day-btn:first-child{border-left:1px solid var(--hair)}
.day-btn .w{display:inline-block;font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;padding:2px 3px 1px}
.day-btn.we .w{background:var(--brand);color:var(--on)}
.day-btn .n{display:block;font:700 25px/1 var(--disp);margin-top:3px}
.day-btn .c{display:block;font-size:12px;color:var(--mute);margin-top:2px;font-variant-numeric:tabular-nums}
.day-btn .c b{color:var(--ink);font-weight:700;margin-left:2px}
.day-btn:hover{background:var(--wash)}
.day-btn.on{background:var(--brand);color:var(--on)}
.day-btn.on .c,.day-btn.on .c b{color:inherit}
.day-btn.on.we .w{background:var(--on);color:var(--brand)}

/* days: a timetable, one ruled row per day, like the printed sheet */
main{padding-top:6px;padding-bottom:48px}
.grid{display:block}
.colhd{display:none}
section.day{display:grid;grid-template-columns:66px minmax(0,1fr);border-top:1px solid var(--brand)}
section.day.we{border-top-width:3px}
.dh{position:sticky;top:calc(var(--sp,150px) - 6px);align-self:start;padding:12px 0 12px;line-height:1}
.dh .w{display:inline-block;font-size:13px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;padding:2px 4px 1px;margin-left:-4px}
section.we .dh .w{background:var(--brand);color:var(--on);margin-left:0}
.dh .n{display:block;font:700 46px/.9 var(--disp);margin-top:5px;font-variant-numeric:tabular-nums}
.dh .m{display:block;font-size:13px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;margin-top:2px}
.dh .tag{display:block;margin-top:8px;font-size:11px;font-weight:700;letter-spacing:.05em;text-transform:uppercase;color:var(--accent)}
.body{padding-bottom:6px}
.band{padding-top:10px}
.band h3{margin:0 0 2px;font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--mute)}
.band.none{display:none}
.empty{padding:14px 0;color:var(--mute);font-style:italic;margin:0}
@media(min-width:960px){
 section.day{grid-template-columns:96px repeat(3,minmax(0,1fr))}
 .body{display:contents}
 .band{padding:12px 14px 10px;border-left:1px solid var(--hair)}
 .band.none{display:block}
 .band.none::after{content:"—";color:var(--hair)}
 .band h3{display:none}
 .colhd{display:grid;grid-template-columns:96px repeat(3,minmax(0,1fr));padding:7px 0 6px;border-top:1px solid var(--hair);font-size:13px;color:var(--mute)}
 .colhd span{padding:0 14px}.colhd b{color:var(--ink);letter-spacing:.12em;text-transform:uppercase;margin-right:6px}
 .xtra{grid-column:2/-1}
 .empty{grid-column:2/-1;padding:14px}
}

/* one session */
details.s+details.s summary{border-top:1px solid var(--hair)}
summary{list-style:none;cursor:pointer;display:grid;grid-template-columns:20px 6.6em minmax(0,1fr) auto;align-items:start;gap:0 6px;padding:8px 6px 8px 4px;margin:0 -6px 0 -4px}
summary::-webkit-details-marker{display:none}
summary:hover{background:var(--wash)}
.ic{display:flex;align-items:center;width:16px;height:1.2em}
.k-pool .ic,.k-pool .tm{color:var(--swim)}.k-rink .ic,.k-rink .tm{color:var(--skate)}
.ic svg{width:16px;height:13px}
.tm{font-weight:600;font-variant-numeric:tabular-nums;line-height:1.2}.tm span{white-space:nowrap}
.tm small{font-size:.78em;font-weight:500;color:var(--mute)}
.tm .to{font-style:normal;font-weight:400;padding:0 .06em}.tm .to.wide{padding:0 0 0 .2em}
.what{line-height:1.2}.what b{font-weight:700}
.what .pl{display:block;color:var(--mute);font-size:15px;margin-top:1px}
.badges{display:flex;gap:6px;align-items:baseline;line-height:1.7;font-size:12px;font-weight:700;letter-spacing:.07em;text-transform:uppercase}
.fr{white-space:nowrap}
.rs{color:var(--mute);white-space:nowrap}
.q{color:var(--accent)}
details.s.free summary{background:var(--hl)}
details.s.free+details.s.free summary{border-top-color:color-mix(in srgb,var(--ink) 12%,var(--hl))}
details.s.past summary{opacity:.38}
details.s.now summary{box-shadow:inset 3px 0 var(--accent)}
.nowtag{font-size:12px;font-weight:700;letter-spacing:.08em;color:var(--accent);margin-left:6px}
details[open] summary{background:var(--wash)}
details.s.free[open] summary{background:var(--hl)}
.more{padding:6px 0 14px calc(20px + 6.6em + 12px);font-size:15px;color:var(--mute)}
@media(max-width:420px){.more{padding-left:26px}}
.more p{margin:4px 0}
.more b{color:var(--ink)}
.more .links{display:flex;flex-wrap:wrap;gap:4px 18px;margin:8px 0}
.more .links a,.spot .links a{font-weight:700;font-size:14px;letter-spacing:.07em;text-transform:uppercase;text-decoration:none;border-bottom:1.5px solid var(--ink);color:var(--ink);padding-bottom:1px}
.xtra,.empty{grid-column:2/-1}
.xtra{border-top:1px dashed var(--hair);padding:8px 0 10px;font-size:15px}
.cn{margin:0 0 3px}.cn b{font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--accent);margin-right:6px}
.notes{margin:0;font-style:italic;color:var(--mute)}
@media(min-width:960px){.xtra{padding-left:14px;padding-right:14px}}

/* places + about */
.places,.about{margin-top:44px}
.places h2,.about h2{margin:0 0 14px;padding-bottom:6px;border-bottom:3px solid var(--brand);color:var(--brand);font:700 32px/1 var(--disp);text-transform:uppercase}
.pgrid{display:grid;gap:0 28px;grid-template-columns:repeat(auto-fill,minmax(min(100%,280px),1fr))}
.spot{border-top:1px solid var(--hair);padding:10px 0 14px;font-size:15px;color:var(--mute)}
.spot b{font-size:19px;color:var(--ink)}
.spot .kd{font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;margin-left:8px;color:var(--mute)}
.spot .nt{color:var(--accent);font-weight:600;margin-top:4px}
.spot .links{display:flex;gap:18px;margin-top:8px}
.about .cols{columns:2 300px;column-gap:28px;color:var(--mute);font-size:16px}
.about p{margin:0 0 10px;break-inside:avoid}.about .credit{margin:14px 0 0;font-size:20px}.about .credit.data{margin-top:6px;font-size:16px;line-height:1.45;color:var(--ink);overflow-wrap:anywhere}.about .credit a{color:inherit}.about p b{color:var(--ink)}

#sheet{position:absolute;left:-10000px;top:0;color-scheme:light}
@page{size:letter;margin:.5in}
@media print{:root{color-scheme:light}html,body{background:#fff}body>:not(#sheet){display:none!important}#sheet{position:static}}
@media(prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}
</style>
</head>
<body>
<header class="top"><div class="wrap">
 <div class="mast">
  <h1>Swim &amp; Skate</h1>
  <p class="sub">City of Ottawa drop-ins<br>Kanata · Stittsville · Carp · Bells Corners</p>
 </div>
 <div class="meta"><span id="saved"></span>
  <span class="print"><span class="pn" id="pnote"></span><button class="pbtn" id="print" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M6 9V3h12v6M6 18H4a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-2"/><path d="M6 14h12v7H6z"/></svg>Print</button></span></div>
 <div class="stale hidden" id="stale"></div>
</div></header>
<div class="bar"><div class="wrap">
 <div class="filters" role="toolbar" aria-label="Filters">
  <button class="chip swim" id="f-pool" aria-pressed="true"><svg viewBox="0 0 16 12" aria-hidden="true"><path d="M1 3.5c1.7-1.8 3.3 1.8 5 0s3.3 1.8 5 0 2.8 1.6 4 0M1 8.5c1.7-1.8 3.3 1.8 5 0s3.3 1.8 5 0 2.8 1.6 4 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>Swim</button>
  <button class="chip skate" id="f-rink" aria-pressed="true"><svg viewBox="0 0 16 13" aria-hidden="true"><path d="M3.2 1h3.6v4.6l4.6 1.3c1.6.5 2.3 1.4 2.3 2.6v.6H3.2z" fill="currentColor"/><path d="M2 12h12.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>Skate</button>
  <button class="chip free" id="f-free" aria-pressed="false">★ Free only</button>
  <button class="chip plain" id="f-kids" aria-pressed="false">Kids-friendly</button>
  <button class="chip plain" id="f-later" aria-pressed="false">Hide finished</button>
  <span class="sep" aria-hidden="true"></span><span id="pchips" style="display:contents"></span>
 </div>
 <nav class="strip" id="strip" aria-label="Days"></nav>
 <div class="colhd" aria-hidden="true"><span></span><span><b>Morning</b>before noon</span><span><b>Afternoon</b>noon to 5</span><span><b>Evening</b>after 5</span></div>
</div></div>
<main class="wrap">
 <div class="grid" id="days"></div>
 <section class="places"><h2>Places</h2><div class="pgrid" id="places"></div></section>
 <section class="about"><h2>About</h2><div class="cols">
  <p><b>★ Free</b> is the City's Play Free: “free drop-in activities for children and youth (aged 17 and under), and accompanying adults.” Saturdays, or Sundays at arenas with no Saturday public or family skate. Wave swim is not included.${data.source?.freeByRule ? ' Sessions are marked free using that rule, so check the City page for exceptions.' : ''}</p>
  <p><b>Reserve</b> means the City asks you to book a spot online.</p>
  <p>Built from the City's facility pages as saved on the date at the top. Schedules change, so check the facility page before you go. Tap any session for directions and the City page.</p>
 </div>${creditHtml}</section>
</main>
<script>
{
const DATA = ${json};
const PLACE = Object.fromEntries(DATA.places.map(p => [p.c, p]));
const ICON = {
 pool: '<svg viewBox="0 0 16 12"><path d="M1 3.5c1.7-1.8 3.3 1.8 5 0s3.3 1.8 5 0 2.8 1.6 4 0M1 8.5c1.7-1.8 3.3 1.8 5 0s3.3 1.8 5 0 2.8 1.6 4 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
 rink: '<svg viewBox="0 0 16 13"><path d="M3.2 1h3.6v4.6l4.6 1.3c1.6.5 2.3 1.4 2.3 2.6v.6H3.2z" fill="currentColor"/><path d="M2 12h12.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' };
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WD = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const MO = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const dt = s => { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d, 12)); };
const hm = m => { const h = Math.floor(m / 60) % 12 || 12, mm = m % 60; return h + (mm ? ':' + String(mm).padStart(2, '0') : ''); };
const ap = m => m < 720 ? 'am' : 'pm';
// "9–10 am" when both ends share am/pm; else "11 am – 1 pm", which may wrap after the dash
const span = s => ap(s.a) === ap(s.b) ? '<span>' + hm(s.a) + '<i class="to">–</i>' + hm(s.b) + ' <small>' + ap(s.b) + '</small></span>' : '<span>' + hm(s.a) + ' <small>' + ap(s.a) + '</small><i class="to wide">–</i></span> <span>' + hm(s.b) + ' <small>' + ap(s.b) + '</small></span>';

// "now" in Ottawa, whatever the viewer's device timezone
const nowParts = () => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
 return { date: p.year + '-' + p.month + '-' + p.day, min: +p.hour * 60 + +p.minute }; };

// filters, remembered on this device only
const KEY = 'swimskate-filters-v1';
const st = { pool: true, rink: true, free: false, kids: false, later: false, off: [] };
try { Object.assign(st, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch (e) {}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} };
const KIDS_NO = /^adult/i; // adult-only skates hidden by "Kids-friendly"

const pass = s => st[s.k] && (!st.free || s.fr) && !st.off.includes(s.f) && (!st.kids || !KIDS_NO.test(s.l));

// same grouping as the printed sheet: a place's sessions within 20 min of each other stay together
const grouped = list => { const g = [];
 for (const s of list) { const x = g.find(x => x[0].f === s.f && x[0].k === s.k && s.a - x.at(-1).b <= 20 && s.a >= x.at(-1).a); x ? x.push(s) : g.push([s]); }
 return g.sort((a, b) => a[0].a - b[0].a).flat(); };

const BANDS = [['Morning', 0, 720], ['Afternoon', 720, 1020], ['Evening', 1020, 1440]];
// Directions to the street address the City lists, not the building's name: a name can match several Google
// listings (Carp's arena has two, at 3832 and 3882 Carp Rd), an address goes to one spot.
const mapUrl = p => 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(p.ad + ', Ottawa, ON');

const row = (s, now, isToday) => { const p = PLACE[s.f];
 const past = isToday && s.b <= now.min, on = isToday && s.a <= now.min && now.min < s.b;
 return '<details class="s k-' + s.k + (s.fr ? ' free' : '') + (past ? ' past' : '') + (on ? ' now' : '') + '"><summary>' +
  '<span class="ic" aria-label="' + (s.k === 'pool' ? 'Swim' : 'Skate') + '">' + ICON[s.k] + '</span>' +
  '<span class="tm">' + span(s) + '</span>' +
  '<span class="what"><b>' + esc(s.l) + '</b> ' + (s.k === 'pool' ? 'swim' : 'skate') + (on ? '<span class="nowtag">Now</span>' : '') + '<span class="pl">' + esc(p.s) + '</span></span>' +
  '<span class="badges">' + (s.q ? '<span class="q" title="' + esc(s.q) + '">Check</span>' : '') + (s.r ? '<span class="rs">Reserve</span>' : '') + (s.fr ? '<span class="fr">★ Free</span>' : '') + '</span>' +
  '</summary><div class="more">' +
  (s.q ? '<p style="color:var(--accent);font-weight:600">' + esc(s.q) + '.</p>' : '') +
  '<p><b>' + esc(p.n) + '</b><br>' + esc(p.ad) + '</p>' +
  (s.r ? '<p>Reservations required: book a spot online.</p>' : '') +
  '<div class="links"><a href="' + esc(mapUrl(p)) + '" target="_blank" rel="noopener">Directions</a>' + (p.u ? '<a href="' + esc(p.u) + '" target="_blank" rel="noopener">City page</a>' : '') + '</div>' +
  '</div></details>'; };

const label = d => { const x = dt(d); return { w: WD[x.getUTCDay()], n: x.getUTCDate(), m: MO[x.getUTCMonth()], we: x.getUTCDay() % 6 === 0 }; };

function render() {
 const now = nowParts();
 const days = DATA.days.filter(d => d.d >= now.date);
 document.getElementById('f-pool').setAttribute('aria-pressed', st.pool);
 document.getElementById('f-rink').setAttribute('aria-pressed', st.rink);
 document.getElementById('f-free').setAttribute('aria-pressed', st.free);
 document.getElementById('f-kids').setAttribute('aria-pressed', st.kids);
 document.getElementById('f-later').setAttribute('aria-pressed', st.later);
 document.querySelectorAll('[data-place]').forEach(b => b.setAttribute('aria-pressed', !st.off.includes(b.dataset.place)));
 if (!days.length) { document.getElementById('days').innerHTML = '<p class="empty">No saved schedule covers today or later. Re-run the fetch and rebuild this page.</p>'; document.getElementById('strip').innerHTML = ''; return; }

 document.getElementById('strip').innerHTML = days.map(d => { const l = label(d.d), ss = d.s.filter(pass);
  return '<button class="day-btn' + (l.we ? ' we' : '') + '" data-go="' + d.d + '"><span class="w">' + (d.d === now.date ? 'Today' : l.w.slice(0, 3)) + '</span><span class="n">' + l.n + '</span><span class="c">' + ss.length + (ss.some(s => s.fr) ? '<b>★</b>' : '') + '</span></button>'; }).join('');

 document.getElementById('days').innerHTML = days.map(d => { const l = label(d.d), isToday = d.d === now.date;
  let ss = d.s.filter(pass); if (isToday && st.later) ss = ss.filter(s => s.b > now.min);
  const body = BANDS.map(([name, lo, hi]) => { const b = grouped(ss.filter(s => s.a >= lo && s.a < hi));
   return '<div class="band' + (b.length ? '' : ' none') + '"><h3>' + name + '</h3>' + b.map(s => row(s, now, isToday)).join('') + '</div>'; }).join('');
  const notes = d.n.filter(n => n.f.some(c => !st.off.includes(c)) && st[n.k])
   .map(n => (n.k === 'pool' ? 'Swim' : 'Skate') + (n.x === 'closed' ? ' closed: ' : ' not posted yet: ') + n.f.filter(c => !st.off.includes(c)).map(c => PLACE[c].s).join(', '));
  const cns = (d.c || []).filter(n => !st.off.includes(n.f)).map(n => '<p class="cn"><b>Notice · ' + esc(PLACE[n.f].s) + '</b>' + esc(n.t) + '</p>').join('');
  const tag = isToday ? 'Today' : d.d === nextDay(now.date) ? 'Tomorrow' : '';
  return '<section class="day' + (isToday ? ' today' : '') + (l.we ? ' we' : '') + '" id="d-' + d.d + '"><header class="dh"><span class="w">' + l.w.slice(0, 3) + '</span><span class="n">' + l.n + '</span><span class="m">' + l.m + '</span>' + (tag ? '<span class="tag">' + tag + '</span>' : '') + '</header>' +
   (ss.length ? '<div class="body">' + body + '</div>' : '<p class="empty">Nothing matches your filters.</p>') +
   (cns || notes.length ? '<div class="xtra">' + cns + (notes.length ? '<p class="notes">' + notes.map(esc).join(' · ') + '</p>' : '') + '</div>' : '') + '</section>'; }).join('');
 spy();
}
const nextDay = (d, n = 1) => { const x = dt(d); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

// place chips + place cards
document.getElementById('pchips').innerHTML = DATA.places.filter(p => p.k.length).map(p => '<button class="chip place" data-place="' + esc(p.c) + '" aria-pressed="true">' + esc(p.s) + '</button>').join('');
document.getElementById('places').innerHTML = DATA.places.map(p => '<div class="spot"><b>' + esc(p.s) + '</b><span class="kd">' + [p.k.includes('pool') && 'Swim', p.k.includes('rink') && 'Skate'].filter(Boolean).join(' · ') + '</span>' +
 '<div class="nm">' + esc(p.n) + '<br>' + esc(p.ad) + '</div>' + p.notes.map(n => '<div class="nt">' + esc(n) + '</div>').join('') + (p.k.length ? '' : '<div class="nm">Nothing you picked is scheduled here.</div>') +
 '<div class="links"><a href="' + esc(mapUrl(p)) + '" target="_blank" rel="noopener">Directions</a>' + (p.u ? '<a href="' + esc(p.u) + '" target="_blank" rel="noopener">City page</a>' : '') + '</div></div>').join('');

const age = Math.round((dt(nowParts().date) - dt(DATA.snapshot)) / 864e5);
document.getElementById('saved').textContent = 'Schedules saved ' + DATA.snapshot + (age > 0 ? ' (' + age + ' day' + (age > 1 ? 's' : '') + ' ago)' : ' (today)') + ' · check the City page before you go';
if (age > 5) { const e = document.getElementById('stale'); e.textContent = 'These schedules are ' + age + ' days old. Recent cancellations may be missing.'; e.classList.remove('hidden'); }

// highlight the day button for the first day in view (top-left card on desktop)
let lastOn = '';
function spy() {
 const bar = document.querySelector('.bar').getBoundingClientRect().bottom + 24;
 const sec = [...document.querySelectorAll('section.day')].find(x => x.getBoundingClientRect().bottom > bar);
 const id = sec ? sec.id.slice(2) : '';
 if (id === lastOn && document.querySelector('.day-btn.on')) return; lastOn = id;
 document.querySelectorAll('.day-btn').forEach(b => { const on = b.dataset.go === id; b.classList.toggle('on', on);
  if (on) { const sp = b.parentElement; sp.scrollTo({ left: b.offsetLeft - sp.clientWidth / 2 + b.offsetWidth / 2, behavior: 'smooth' }); } });
}
let tick = 0; addEventListener('scroll', () => { if (!tick) tick = requestAnimationFrame(() => { tick = 0; spy(); }); }, { passive: true });
addEventListener('resize', spy);

document.addEventListener('click', e => {
 const t = e.target.closest('button'); if (!t) return;
 if (t.dataset.go) { document.getElementById('d-' + t.dataset.go)?.scrollIntoView(); history.replaceState(null, '', '#d-' + t.dataset.go); return; }
 if (t.dataset.place) { const c = t.dataset.place; st.off = st.off.includes(c) ? st.off.filter(x => x !== c) : [...st.off, c]; }
 else if (t.id === 'f-pool') { st.pool = !st.pool; if (!st.pool && !st.rink) st.rink = true; }
 else if (t.id === 'f-rink') { st.rink = !st.rink; if (!st.pool && !st.rink) st.pool = true; }
 else if (t.id === 'f-free') st.free = !st.free;
 else if (t.id === 'f-kids') st.kids = !st.kids;
 else if (t.id === 'f-later') st.later = !st.later;
 else return;
 save(); render();
});
document.addEventListener('keydown', e => {
 if (!e.target.closest('.strip') || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
 const bs = [...document.querySelectorAll('.day-btn')], i = bs.indexOf(document.activeElement);
 bs[Math.max(0, Math.min(bs.length - 1, i + (e.key === 'ArrowRight' ? 1 : -1)))]?.focus();
});

// ---- Print: the one-week-per-page sheet (scripts/sheet.mjs), with the filters above
const sheetHtml = ${sheetHtml.toString()};
const fitSheet = ${fitSheet.toString()};
const SHEET_CSS = ${JSON.stringify(SHEET_CSS).replace(/</g, '\\u003c')};
const PRINT_DAYS = 35;
const filterText = now => { const t = [];
 if (!st.pool) t.push('Skating only'); if (!st.rink) t.push('Swimming only');
 if (st.free) t.push('Free (★) only'); if (st.kids) t.push('No adult-only sessions');
 if (st.later) t.push('Sessions finished before ' + hm(now.min) + ' ' + ap(now.min) + ' today left out');
 const off = DATA.places.filter(p => p.k.length && st.off.includes(p.c)).map(p => p.s);
 if (off.length) t.push('Not showing ' + off.join(', '));
 return t.length ? 'Filtered: ' + t.join(' · ') : ''; };
function sheetModel() {
 const now = nowParts(), last = nextDay(now.date, PRINT_DAYS - 1);
 const keep = (d, k, x) => st[k] ? (d.n.find(n => n.k === k && n.x === x)?.f || []).filter(c => !st.off.includes(c)) : [];
 const filters = filterText(now);
 return { snapshot: DATA.snapshot, credit: DATA.credit || [], age: Math.round((dt(now.date) - dt(DATA.snapshot)) / 864e5), kinds: { pool: st.pool, rink: st.rink }, filters,
  idle: filters ? 'nothing matches these filters' : 'nothing you picked is scheduled',
  places: DATA.places.filter(p => !st.off.includes(p.c) && (!p.k.length || p.k.some(k => st[k]))).map(p => ({ c: p.c, s: p.s, notes: p.notes })),
  days: DATA.days.filter(d => d.d >= now.date && d.d <= last).map(d => ({ d: d.d,
   s: d.s.filter(s => pass(s) && !(st.later && d.d === now.date && s.b <= now.min)),
   closed: { pool: keep(d, 'pool', 'closed'), rink: keep(d, 'rink', 'closed') }, unknown: { pool: keep(d, 'pool', 'unknown'), rink: keep(d, 'rink', 'unknown') } })) };
}
let sheet = null;
function buildSheet() {
 sheet?.remove();
 const M = sheetModel(); if (!M.days.length) return null;
 sheet = document.createElement('div'); sheet.id = 'sheet';
 const root = sheet.attachShadow({ mode: 'open' });   // keeps this page's styles and the sheet's apart
 root.innerHTML = '<style>' + SHEET_CSS + '</style>' + sheetHtml(M);
 document.body.append(sheet);
 return root;
}
const fit = root => fitSheet(root.querySelectorAll('.page'));
let ready = false;
document.getElementById('print').addEventListener('click', async () => {
 const root = buildSheet();
 if (!root) { alert('No saved schedule covers today or later, so there is nothing to print.'); return; }
 void sheet.offsetHeight; await document.fonts.ready;   // lay out first so the fonts it needs start loading
 fit(root); ready = true; print();
});
// Ctrl/Cmd+P or the browser menu print the sheet too
addEventListener('beforeprint', () => { if (!ready) { const root = buildSheet(); if (root) fit(root); } });
addEventListener('afterprint', () => { ready = false; sheet?.remove(); sheet = null; });
const pnote = () => { const now = nowParts(), f = filterText(now);
 document.getElementById('pnote').innerHTML = 'Next ' + (PRINT_DAYS / 7) + ' weeks, a week per page' + (f ? ', with your filters' : ''); };
pnote(); document.addEventListener('click', e => { if (e.target.closest('.chip')) pnote(); });

render();
const setSp = () => document.documentElement.style.setProperty('--sp', document.querySelector('.bar').offsetHeight + 12 + 'px');
setSp(); addEventListener('resize', setSp);
if (location.hash.startsWith('#d-')) document.getElementById(location.hash.slice(1))?.scrollIntoView();
// keep "on now" / finished sessions current while the page stays open
setInterval(() => { const open = [...document.querySelectorAll('details[open]')].length; if (!open) render(); }, 60000);
}
</script>
</body></html>`;

fs.mkdirSync(path.join(ROOT, 'site', 'fonts'), { recursive: true });
for (const f of fs.readdirSync(path.join(ROOT, 'fonts')).filter(f => /^BarlowCondensed-.*\.ttf$|^OFL\.txt$/.test(f)))
  fs.copyFileSync(path.join(ROOT, 'fonts', f), path.join(ROOT, 'site', 'fonts', f));
fs.writeFileSync(path.join(ROOT, 'site', 'index.html'), html);
const n = days.reduce((a, d) => a + d.s.length, 0);
console.log(`wrote site/index.html: ${days.length} days (${FROM} to ${TO}), ${n} sessions, ${(html.length / 1024).toFixed(0)} KB`);
