// Build an interactive, self-contained web page (site/index.html) from data/sessions.json.
// Mobile first, works on desktop. No external scripts or requests; its Print button lays out the printable sheet
// (scripts/sheet.mjs) with the viewer's filters, using site/fonts/ only where Avenir Next Condensed is missing.
// Usage: node scripts/web.mjs [--from YYYY-MM-DD] [--to YYYY-MM-DD]
//   default range: snapshot date through the last date any saved schedule covers (max 9 weeks).
//   The page itself hides days before "today" (Ottawa time) when it is opened.
import fs from 'node:fs';
import path from 'node:path';
import { classify, TYPES, AGES } from './classify.mjs';
import { plainDates } from './dates.mjs';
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

// Each distinct activity is listed once (defs); sessions and notices point to it by number.
const defs = [], defIx = new Map();
const defOf = name => { const c = classify(name); if (!c?.types) return -1;
  const d = { k: c.kind, l: c.label, s: c.short, t: c.types, w: c.ages.join(''), ...(c.women ? { f: 1 } : {}) }, key = JSON.stringify(d);
  if (!defIx.has(key)) { defIx.set(key, defs.length); defs.push(d); } return defIx.get(key); };
const kindsOf = f => new Set(f.coverage.map(c => c.kind));
const dates = []; for (let d = FROM; d <= TO; d = addDays(d, 1)) dates.push(d);

// Same rules as the printed sheet: merge back-to-back slots of the same activity at the same place.
const days = dates.map(date => {
  const out = { d: date, s: [], n: [] };
  for (const kind of ['pool', 'rink']) {
    const fs_ = facilities.filter(f => kindsOf(f).has(kind));
    const list = fs_.flatMap(f => f.sessions.filter(s => s.kind === kind && s.date === date).map(s => ({ ...s, f, def: defOf(s.src.row) })))
      .sort((a, b) => a.start - b.start || a.end - b.end || a.f.code.localeCompare(b.f.code))
      .reduce((acc, s) => { const p = acc.find(q => q.f === s.f && q.def === s.def && q.end === s.start && q.free === s.free && q.reserve === s.reserve);
        if (p) { p.end = s.end; p.srcs.push(s.src); } else acc.push({ ...s, srcs: [s.src] }); return acc; }, [])
      .sort((a, b) => a.start - b.start || a.end - b.end || a.f.code.localeCompare(b.f.code));
    for (const s of list) out.s.push({ i: s.def, a: s.start, b: s.end, f: s.f.code,
      ...(s.free ? { fr: 1 } : {}), ...(s.reserve === 'required' ? { r: 1 } : s.reserve === 'booking' ? { r: 2 } : {}), ...(s.suspect ? { q: s.suspect } : {}) });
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
  if (!ds.length) return plainDates(line, toIso)?.dates || [];
  return ds; };
// split a notice block into per-date pieces: [heading] date line + the detail lines under it
const segments = text => { const L = text.split(' | ').map(x => x.trim()).filter(Boolean), segs = []; let head = '', cur = null;
  L.forEach((line, i) => { const ds = datesOf(line);
    if (ds.length) { cur = { head, dates: ds, line: plainDates(line, toIso)?.rest ?? line, detail: [] }; segs.push(cur); head = ''; }
    else if (/^(until|starting|january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(line)) { cur = null; head = ''; }   // a date we can't read: don't attach what follows to the date above
    // the line before a date is that date's heading, unless it reads like the end of the date above ("All drop-in skating, cancelled")
    else if (i + 1 < L.length && datesOf(L[i + 1]).length && !(cur && /,|cancel|closed/i.test(line))) head = line;
    else if (cur) cur.detail.push(line); else head = line; });
  return segs; };
const MD = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}\b/gi;
const tidy = x => x.replace(DRE, '').replace(MD, '').replace(/^(?:[\s,.:–-]+|to\b|and\b|until\b)+/i, '').replace(/[\s,]+$/, '').trim();
const HOURS = /^\d{1,2}(:\d\d)?\s*(am|pm)?\s*(to|–|-)\s*\d{1,2}(:\d\d)?\s*(am|pm)$/i;   // building opening hours, not drop-ins
for (const f of facilities) { const seen = new Set();
  for (const text of f.notices || []) for (const g of segments(text)) {
    const detail = tidy(g.detail.join(' ').trim() || g.line);
    if (!detail || HOURS.test(detail) || /please see|see the|for more information/i.test(detail)) continue;
    // who needs to see it: people looking for that activity ("Hockey 60+, cancelled"), that kind ("All drop-in skating, cancelled"), or everyone
    const act = !/^(all|the)\b/i.test(detail) && detail.match(/^([^,]+),/)?.[1], about = act && classify(act);
    if (about?.skip) continue;
    const pool = /pool|swim|aqua/i.test(detail), rink = /skat|ice sports|arena/i.test(detail);
    const to = about ? { i: defOf(act) } : pool !== rink ? { k: pool ? 'pool' : 'rink' } : {};
    const head = g.head === 'City notice' ? '' : tidy(g.head);   // that one is pull.mjs's stand-in, not the City's words
    const useHead = head && !/\d/.test(head) && !detail.toLowerCase().startsWith(head.toLowerCase().replace(/,.*/, ''));
    const msg = (useHead ? head + ': ' : '') + detail.charAt(0).toUpperCase() + detail.slice(1);
    for (const d of g.dates) { const key = d + '|' + detail.toLowerCase(); if (seen.has(key)) continue; seen.add(key);
      const day = days.find(x => x.d === d); if (day) (day.c ||= []).push({ f: f.code, t: msg, ...to }); } }
  for (const g of f.gaps || []) for (const d of g.dates) { const day = days.find(x => x.d === d);
    if (day) (day.c ||= []).push({ f: f.code, i: defOf(g.row), t: `${classify(g.row).label}: the City lists “${g.piece}”, which isn't clear, so it's left out here. Check the City page.` }); } }

// the City's booking page for a place's pool and rink
const bookOf = f => { const b = {}; for (const s of f.sessions) if (s.book) { if (b[s.kind] && b[s.kind] !== s.book) console.log(`WARNING ${f.code}: more than one ${s.kind} booking page, ${b[s.kind]} and ${s.book}`); b[s.kind] ??= s.book; }
  return Object.keys(b).length ? b : null; };
const places = facilities.map(f => ({ c: f.code, s: f.short, n: f.name, ad: f.address || '', u: f.url || '', a: f.sector, h: f.area,
  ...(bookOf(f) ? { b: bookOf(f) } : {}),
  t: [...new Set(f.sessions.flatMap(s => classify(s.src.row).types))],
  k: [...kindsOf(f)].filter(k => f.sessions.some(s => s.kind === k)),
  notes: [...new Set([...f.coverage.filter(c => c.note && c.to >= FROM).map(c => c.note), ...(f.old?.since ? [`schedule last read ${f.old.since}; newer changes may be missing`] : f.old ? ['parts of the City page could not be read'] : [])])] }))
  .filter(p => p.t.length);
// Credit the ottrec dataset with its own attribution text (required by its licence) plus a link to ottrec.ca.
const attribution = data.source?.attribution || [];
const escH = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const link = (u, t) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`;
const creditHtml = `<p class="credit">Created by <b>Andrew Herriot</b> · ${link('https://aherriot.com', 'aherriot.com')}</p>` + (attribution.length ? `
 <p class="credit data">Schedule data from ${link('https://ottrec.ca/', 'ottrec.ca')}. ${
  attribution.map(t => escH(t).replace(/https:\/\/\S+/g, u => link(u, u.replace('https://', '')))).join('<br>')}</p>` : '');
const payload = { ...(attribution.length ? { credit: attribution } : {}), snapshot: data.snapshot, built: new Date().toISOString(), from: FROM, to: TO, places, defs, types: TYPES.filter(t => t.on || places.some(p => p.t.includes(t.id))), ages: AGES, days };
const json = JSON.stringify(payload).replace(/</g, '\\u003c');

const html = `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Swim &amp; Skate · Ottawa</title>
<meta name="description" content="City of Ottawa drop-in swimming, skating, hockey and aquafit at every pool and arena, by day. Pick your area and activities; free (Play Free) sessions are marked.">
<meta name="theme-color" content="#f0f6f7" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0c1416" media="(prefers-color-scheme: dark)">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Swim & Skate">
<script>
// Light or dark, if picked; otherwise follow the device. Runs before the first paint so the page never flashes the wrong one.
{ const KEY = 'swimskate-theme', root = document.documentElement, bars = [...document.querySelectorAll('meta[name=theme-color]')].map(m => [m, m.content]);
 const read = () => { try { const t = localStorage.getItem(KEY); return t === 'light' || t === 'dark' ? t : 'system'; } catch (e) { return 'system'; } };
 const show = t => { if (t === 'system') delete root.dataset.theme; else root.dataset.theme = t;
  for (const [m, own] of bars) m.content = t === 'system' ? own : bars[t === 'dark' ? 1 : 0][1];   // the phone's browser bar
  const r = document.querySelector('#theme input[value=' + t + ']'); if (r) r.checked = true; };
 show(read());
 addEventListener('DOMContentLoaded', () => { show(read());
  document.getElementById('theme').addEventListener('change', e => { const t = e.target.value; show(t);
   try { if (t === 'system') localStorage.removeItem(KEY); else localStorage.setItem(KEY, t); } catch (e) {} }); });
 addEventListener('storage', e => { if (e.key === KEY || e.key === null) show(read()); });   // other open tabs
}
</script>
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
:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}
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
.tools{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px}
@media(max-width:699px){.tools{width:100%;justify-content:space-between}.pn{display:none}}
.theme{display:flex;margin:0;padding:0;border:1.5px solid var(--ink);border-radius:2px}
.theme label{position:relative;display:grid;place-items:center;width:36px;height:31px;color:var(--mute);cursor:pointer}
.theme label+label{border-left:1px solid var(--hair)}
.theme label:hover{background:var(--wash);color:var(--ink)}
.theme label:has(:checked){background:var(--ink);color:var(--paper)}
.theme label:has(:focus-visible){outline:2px solid var(--accent);outline-offset:2px;z-index:1}
.theme input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.theme svg{width:17px;height:17px}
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
.chip.pool[aria-pressed=true]{background:var(--swim);border-color:var(--swim);color:var(--on)}
.chip.rink[aria-pressed=true]{background:var(--skate);border-color:var(--skate);color:var(--on)}
.chip.pool[aria-pressed=false] svg{color:var(--swim)}.chip.rink[aria-pressed=false] svg{color:var(--skate)}
.chip.open{border-color:var(--ink)}.chip.open::after{content:"";width:6px;height:6px;margin:-3px 0 0 3px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(45deg)}
.chip.add::after{display:none}
.chip.free[aria-pressed=true]{background:var(--hl);color:var(--ink)}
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
.more .links a.rsv{background:var(--ink);color:var(--paper);border:0;border-radius:2px;padding:9px 14px 8px}
.more .links{align-items:center}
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

/* setup: one screen to say where, what and who for; reopened from the filter bar */
#setup{width:min(760px,100%);max-width:none;max-height:none;height:100dvh;margin:0 auto;padding:0;border:0;background:var(--paper);color:var(--ink);overflow:hidden}
#setup::backdrop{background:color-mix(in srgb,var(--brand) 55%,transparent)}
#setup[open]{display:flex;flex-direction:column}
@media(min-width:800px){#setup{height:auto;max-height:min(860px,94dvh);margin:auto}}
.su{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:calc(18px + env(safe-area-inset-top)) max(18px,env(safe-area-inset-right)) 20px var(--pad)}
.su h2{margin:0;padding:.08em 0 8px;border-bottom:3px solid var(--brand);color:var(--brand);font:700 clamp(34px,8vw,48px)/.9 var(--disp);text-transform:uppercase}
.su fieldset{margin:18px 0 0;padding:0;border:0}
.su legend{padding:0;font-size:13px;font-weight:700;letter-spacing:.12em;text-transform:uppercase}
.su .hint{margin:1px 0 9px;color:var(--mute);font-size:15px}
.areas{display:grid;grid-template-columns:1fr 1fr;gap:8px}
@media(min-width:600px){.areas{grid-template-columns:repeat(4,1fr)}}
.area{text-align:left;padding:9px 12px 8px;border:1.5px solid var(--hair);border-radius:2px;background:none;cursor:pointer;line-height:1.15}
.area b{display:block;font:700 27px/1 var(--disp);text-transform:uppercase}
.area span{font-size:14px;color:var(--mute)}
.area:hover{border-color:var(--ink)}
.area[aria-pressed=true]{background:var(--brand);border-color:var(--brand);color:var(--on)}.area[aria-pressed=true] span{color:inherit}
.area[aria-pressed=mixed]{border-color:var(--brand);box-shadow:inset 0 -4px var(--brand)}
.pick{margin-top:10px;border-bottom:1px solid var(--hair)}
.pick>summary{display:block;margin:0;padding:9px 0;border-top:1px solid var(--hair);font-weight:700;font-size:14px;letter-spacing:.07em;text-transform:uppercase}
.pick>summary::before{content:"+";display:inline-block;width:1em}.pick[open]>summary::before{content:"–"}.pick[open]>summary{background:none}
.pick h3{margin:12px 0 2px;color:var(--brand);font:700 21px/1 var(--disp);text-transform:uppercase}
.pl2{columns:2 230px;column-gap:28px;padding-bottom:10px}
.hood{break-inside:avoid;padding-top:6px}.hood h4{margin:0;font-size:13px;font-weight:600;color:var(--mute)}
.ck{display:flex;align-items:center;gap:9px;min-height:36px;cursor:pointer}.ck input{width:18px;height:18px;margin:0;accent-color:var(--brand)}.ck small{color:var(--mute);font-size:13px}
.tg{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.tg+.tg{margin-top:8px}.tg .chip{height:40px}
.sufoot{padding:10px max(18px,env(safe-area-inset-right)) calc(12px + env(safe-area-inset-bottom)) var(--pad);border-top:1px solid var(--ink)}
.go{width:100%;min-height:48px;border:0;border-radius:2px;background:var(--brand);color:var(--on);font-weight:700;font-size:17px;letter-spacing:.05em;text-transform:uppercase;cursor:pointer}
.go:disabled{background:var(--wash);color:var(--mute);cursor:default}
.sufoot p{margin:7px 0 0;font-size:15px;color:var(--mute);text-align:center}.sufoot p:empty{display:none}

#sheet{position:absolute;left:-10000px;top:0;color-scheme:light}
@page{size:letter;margin:.5in}
@media print{:root,:root[data-theme]{color-scheme:light}html,body{background:#fff}body>:not(#sheet){display:none!important}#sheet{position:static}}
@media(prefers-reduced-motion:no-preference){html{scroll-behavior:smooth}}
</style>
</head>
<body>
<header class="top"><div class="wrap">
 <div class="mast">
  <h1>Swim &amp; Skate</h1>
  <p class="sub">City of Ottawa drop-ins<br><span id="where"></span></p>
 </div>
 <div class="meta"><span id="saved"></span>
  <div class="tools"><span class="print"><span class="pn" id="pnote"></span><button class="pbtn" id="print" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M6 9V3h12v6M6 18H4a1 1 0 0 1-1-1v-6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6a1 1 0 0 1-1 1h-2"/><path d="M6 14h12v7H6z"/></svg>Print</button></span>
   <fieldset class="theme" id="theme" aria-label="Colour theme">
    <label title="Light"><input type="radio" name="theme" value="light" aria-label="Light" autocomplete="off"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg></label>
    <label title="Same as device"><input type="radio" name="theme" value="system" aria-label="Same as device" autocomplete="off" checked><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="12"/><path d="M8 20h8M12 16v4"/></svg></label>
    <label title="Dark"><input type="radio" name="theme" value="dark" aria-label="Dark" autocomplete="off"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z"/></svg></label>
   </fieldset></div></div>
 <div class="stale hidden" id="stale"></div>
</div></header>
<div class="bar"><div class="wrap">
 <div class="filters" role="toolbar" aria-label="Filters">
  <span id="tchips" style="display:contents"></span>
  <button class="chip open add" data-open="what">+ More</button>
  <span class="sep" aria-hidden="true"></span>
  <button class="chip open" id="b-who" data-open="who"></button>
  <button class="chip free" id="f-free" aria-pressed="false">★ Free only</button>
  <button class="chip plain" id="f-later" aria-pressed="false">Hide finished</button>
  <span class="sep" aria-hidden="true"></span>
  <button class="chip open" id="b-where" data-open="where"></button>
 </div>
 <nav class="strip" id="strip" aria-label="Days"></nav>
 <div class="colhd" aria-hidden="true"><span></span><span><b>Morning</b>before noon</span><span><b>Afternoon</b>noon to 5</span><span><b>Evening</b>after 5</span></div>
</div></div>
<main class="wrap">
 <div class="grid" id="days"></div>
 <section class="places"><h2>Your places</h2><div class="pgrid" id="places"></div></section>
 <section class="about"><h2>About</h2><div class="cols">
  <p><b>★ Free</b> is the City's Play Free: “free drop-in activities for children and youth (aged 17 and under), and accompanying adults.” Saturdays, or Sundays at arenas with no Saturday public or family skate. Wave swim is not included.${data.source?.freeByRule ? ' Sessions are marked free using that rule, so check the City page for exceptions.' : ''}</p>
  <p><b>Reserve</b> means the City says reservations are required. <b>Can reserve</b> means the City's booking page lists that activity, but its schedule doesn't say whether you have to. Tap the session for the link.</p>
  <p>Built from the City's facility pages as saved on the date at the top. Hot tubs and saunas are left out. Schedules change, so check the facility page before you go. Tap any session for directions and the City page.</p>
 </div>${creditHtml}</section>
</main>
<dialog id="setup" aria-labelledby="su-h">
 <div class="su">
  <h2 id="su-h">What are you looking for?</h2>
  <fieldset id="su-where"><legend>Where</legend><p class="hint">Pick one or more areas. You can fine-tune the list below.</p>
   <div class="areas" id="su-areas"></div>
   <details class="pick" id="su-pick"><summary>Choose places</summary><div id="su-places"></div></details></fieldset>
  <fieldset id="su-what"><legend>What</legend><p class="hint">Only what you pick here gets a button on the main page.</p>
   <div class="tg" id="su-pool"></div><div class="tg" id="su-rink"></div></fieldset>
  <fieldset id="su-who"><legend>Who is it for</legend><p class="hint">Leave these off to see every age. Sessions with no age limit always show.</p>
   <div class="tg" id="su-ages"></div><label class="ck"><input type="checkbox" id="su-women"> Include women-only sessions</label></fieldset>
 </div>
 <div class="sufoot"><button class="go" id="su-go" type="button"></button><p id="su-note" aria-live="polite"></p></div>
</dialog>
<script>
{
const DATA = ${json};
const PLACE = Object.fromEntries(DATA.places.map(p => [p.c, p]));
const TYPE = Object.fromEntries(DATA.types.map(t => [t.id, t]));
// each session points at its activity: k pool/rink, l label, s short label (print), t types, w who, f women-only
for (const d of DATA.days) for (const s of d.s) { const x = DATA.defs[s.i]; s.k = x.k; s.l = x.l; s.x = x; }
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

// choices, remembered on this device only. Places are saved as areas plus exceptions, so a new place in your area shows up by itself.
const KEY = 'swimskate-filters-v2', OLD = 'swimskate-filters-v1';
const st = { areas: [], plus: [], minus: [], types: DATA.types.filter(t => t.on).map(t => t.id), mute: [], who: [], women: false, free: false, later: false, set: false };
try {
 const now = localStorage.getItem(KEY), was = localStorage.getItem(OLD);
 if (now) Object.assign(st, JSON.parse(now));
 else if (was) { // from the Kanata-area version: same places, activities and filters as before
  const o = JSON.parse(was), first = ['KLC', 'JCA', 'TGR', 'RRC', 'MLA', 'GRC', 'JLA', 'CRP', 'BCA'];
  Object.assign(st, { plus: first.filter(c => PLACE[c] && !(o.off || []).includes(c)), types: ['public', 'preschool', 'skate'].filter(t => TYPE[t] && o[TYPE[t].kind] !== false),
   who: o.kids ? ['k', 't'] : [], free: !!o.free, later: !!o.later, set: true });
 }
} catch (e) {}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} };

const flip = (list, x) => list.includes(x) ? list.filter(y => y !== x) : [...list, x];
const inPlace = c => { const p = PLACE[c]; return !!p && (st.plus.includes(c) || (st.areas.includes(p.a) && !st.minus.includes(c))); };
const has = (p, types = st.types) => p.t.some(t => types.includes(t));
const mine = () => DATA.places.filter(p => inPlace(p.c) && has(p));
const live = () => st.types.filter(t => !st.mute.includes(t));   // picked, and its button is on
const kindOn = k => live().some(t => TYPE[t]?.kind === k);
// does an activity fit the types and the people picked?
const fits = (x, types) => x.t.some(t => types.includes(t)) && (!st.who.length || st.who.some(w => x.w.includes(w))) && (!x.f || st.women);
const pass = s => inPlace(s.f) && fits(s.x, live()) && (!st.free || s.fr);
const noticeOn = n => inPlace(n.f) && (n.i != null ? n.i >= 0 && fits(DATA.defs[n.i], live()) : n.k ? kindOn(n.k) : true);
const areasOf = () => [...new Set(DATA.places.map(p => p.a))].sort((a, b) => ['West', 'Central', 'East', 'South'].indexOf(a) - ['West', 'Central', 'East', 'South'].indexOf(b));
function setPlace(c, on) { const a = PLACE[c].a, all = DATA.places.filter(p => p.a === a).map(p => p.c);
 const sel = all.filter(x => x === c ? on : inPlace(x)), whole = st.areas.includes(a);
 st.plus = st.plus.filter(x => !all.includes(x)); st.minus = st.minus.filter(x => !all.includes(x)); st.areas = st.areas.filter(x => x !== a);
 if (sel.length === all.length || (whole && sel.length)) { st.areas.push(a); st.minus.push(...all.filter(x => !sel.includes(x))); } else st.plus.push(...sel); }
function setArea(a, on) { const all = DATA.places.filter(p => p.a === a).map(p => p.c);
 st.plus = st.plus.filter(x => !all.includes(x)); st.minus = st.minus.filter(x => !all.includes(x)); st.areas = st.areas.filter(x => x !== a); if (on) st.areas.push(a); }
const n1 = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const whereText = () => { const m = mine(); if (!m.length) return 'No places picked';
 if (m.length <= 2) return m.map(p => p.s).join(' & ');
 const as = areasOf().filter(a => m.some(p => p.a === a)); return (as.length === areasOf().length ? 'All areas' : as.join(' & ')) + ', ' + n1(m.length, 'place'); };
const whoText = () => (st.who.length ? DATA.ages.filter(a => st.who.includes(a.id)).map(a => a.name).join(', ') : 'All ages') + (st.women ? ' + women-only' : '');

// same grouping as the printed sheet: a place's sessions within 20 min of each other stay together
const grouped = list => { const g = [];
 for (const s of list) { const x = g.find(x => x[0].f === s.f && x[0].k === s.k && s.a - x.at(-1).b <= 20 && s.a >= x.at(-1).a); x ? x.push(s) : g.push([s]); }
 return g.sort((a, b) => a[0].a - b[0].a).flat(); };

const BANDS = [['Morning', 0, 720], ['Afternoon', 720, 1020], ['Evening', 1020, 1440]];
// Directions to the street address the City lists, not the building's name: a name can match several Google
// listings (Carp's arena has two, at 3832 and 3882 Carp Rd), an address goes to one spot.
const mapUrl = p => 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(p.ad + ', Ottawa, ON');

const row = (s, now, isToday) => { const p = PLACE[s.f];
 const past = isToday && s.b <= now.min, on = isToday && s.a <= now.min && now.min < s.b, book = s.r && p.b?.[s.k];
 return '<details class="s k-' + s.k + (s.fr ? ' free' : '') + (past ? ' past' : '') + (on ? ' now' : '') + '"><summary>' +
  '<span class="ic" aria-label="' + (s.k === 'pool' ? 'Swim' : 'Skate') + '">' + ICON[s.k] + '</span>' +
  '<span class="tm">' + span(s) + '</span>' +
  '<span class="what"><b>' + esc(s.l) + '</b>' + (on ? '<span class="nowtag">Now</span>' : '') + '<span class="pl">' + esc(p.s) + '</span></span>' +
  '<span class="badges">' + (s.q ? '<span class="q" title="' + esc(s.q) + '">Check</span>' : '') + (s.r ? '<span class="rs">' + (s.r === 1 ? 'Reserve' : 'Can reserve') + '</span>' : '') + (s.fr ? '<span class="fr">★ Free</span>' : '') + '</span>' +
  '</summary><div class="more">' +
  (s.q ? '<p style="color:var(--accent);font-weight:600">' + esc(s.q) + '.</p>' : '') +
  '<p><b>' + esc(p.n) + '</b><br>' + esc(p.ad) + '</p>' +
  (s.r && !past ? '<p>' + (s.r === 1 ? 'Reservations required.' : 'You can reserve this one online. The City doesn\\'t say whether you have to.') + (book ? ' Pick the activity and time on its booking page.' : ' See the City page to book.') + '</p>' : '') +
  '<div class="links">' + (book && !past ? '<a class="rsv" href="' + esc(book) + '" target="_blank" rel="noopener">Reserve a spot</a>' : '') + '<a href="' + esc(mapUrl(p)) + '" target="_blank" rel="noopener">Directions</a>' + (p.u ? '<a href="' + esc(p.u) + '" target="_blank" rel="noopener">City page</a>' : '') + '</div>' +
  '</div></details>'; };

const label = d => { const x = dt(d); return { w: WD[x.getUTCDay()], n: x.getUTCDate(), m: MO[x.getUTCMonth()], we: x.getUTCDay() % 6 === 0 }; };

function render() {
 const now = nowParts();
 const days = DATA.days.filter(d => d.d >= now.date);
 document.getElementById('tchips').innerHTML = DATA.types.filter(t => st.types.includes(t.id)).map(t => '<button class="chip ' + t.kind + '" data-type="' + t.id + '" aria-pressed="' + !st.mute.includes(t.id) + '">' + ICON[t.kind] + esc(t.name) + '</button>').join('');
 document.getElementById('f-free').setAttribute('aria-pressed', st.free);
 document.getElementById('f-later').setAttribute('aria-pressed', st.later);
 document.getElementById('b-who').textContent = whoText();
 document.getElementById('b-where').textContent = whereText();
 document.getElementById('where').textContent = whereText();
 renderPlaces();
 if (!days.length) { document.getElementById('days').innerHTML = '<p class="empty">No saved schedule covers today or later. Re-run the fetch and rebuild this page.</p>'; document.getElementById('strip').innerHTML = ''; return; }

 document.getElementById('strip').innerHTML = days.map(d => { const l = label(d.d), ss = d.s.filter(pass);
  return '<button class="day-btn' + (l.we ? ' we' : '') + '" data-go="' + d.d + '"><span class="w">' + (d.d === now.date ? 'Today' : l.w.slice(0, 3)) + '</span><span class="n">' + l.n + '</span><span class="c">' + ss.length + (ss.some(s => s.fr) ? '<b>★</b>' : '') + '</span></button>'; }).join('');

 document.getElementById('days').innerHTML = days.map(d => { const l = label(d.d), isToday = d.d === now.date;
  let ss = d.s.filter(pass); if (isToday && st.later) ss = ss.filter(s => s.b > now.min);
  const body = BANDS.map(([name, lo, hi]) => { const b = grouped(ss.filter(s => s.a >= lo && s.a < hi));
   return '<div class="band' + (b.length ? '' : ' none') + '"><h3>' + name + '</h3>' + b.map(s => row(s, now, isToday)).join('') + '</div>'; }).join('');
  const notes = d.n.filter(n => kindOn(n.k)).map(n => ({ ...n, f: n.f.filter(c => inPlace(c) && has(PLACE[c], live().filter(t => TYPE[t].kind === n.k))) })).filter(n => n.f.length)
   .map(n => (n.k === 'pool' ? 'Swim' : 'Skate') + (n.x === 'closed' ? ' closed: ' : ' not posted yet: ') + n.f.map(c => PLACE[c].s).join(', '));
  const cns = (d.c || []).filter(noticeOn).map(n => '<p class="cn"><b>Notice · ' + esc(PLACE[n.f].s) + '</b>' + esc(n.t) + '</p>').join('');
  const tag = isToday ? 'Today' : d.d === nextDay(now.date) ? 'Tomorrow' : '';
  return '<section class="day' + (isToday ? ' today' : '') + (l.we ? ' we' : '') + '" id="d-' + d.d + '"><header class="dh"><span class="w">' + l.w.slice(0, 3) + '</span><span class="n">' + l.n + '</span><span class="m">' + l.m + '</span>' + (tag ? '<span class="tag">' + tag + '</span>' : '') + '</header>' +
   (ss.length ? '<div class="body">' + body + '</div>' : '<p class="empty">Nothing matches your filters.</p>') +
   (cns || notes.length ? '<div class="xtra">' + cns + (notes.length ? '<p class="notes">' + notes.map(esc).join(' · ') + '</p>' : '') + '</div>' : '') + '</section>'; }).join('');
 spy();
}
const nextDay = (d, n = 1) => { const x = dt(d); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

// place cards, for the places picked
function renderPlaces() {
 document.getElementById('places').innerHTML = mine().map(p => '<div class="spot"><b>' + esc(p.s) + '</b><span class="kd">' + [p.k.includes('pool') && 'Swim', p.k.includes('rink') && 'Skate'].filter(Boolean).join(' · ') + '</span>' +
  '<div class="nm">' + esc(p.n) + '<br>' + esc(p.ad) + '</div>' + p.notes.map(n => '<div class="nt">' + esc(n) + '</div>').join('') +
  '<div class="links"><a href="' + esc(mapUrl(p)) + '" target="_blank" rel="noopener">Directions</a>' + (p.u ? '<a href="' + esc(p.u) + '" target="_blank" rel="noopener">City page</a>' : '') + '</div></div>').join('');
}

// ---- setup screen: same choices as the bar, plus the ones that don't fit there
const setup = document.getElementById('setup');
function renderSetup() {
 const shown = DATA.places.filter(p => has(p));
 document.getElementById('su-areas').innerHTML = areasOf().map(a => { const ps = shown.filter(p => p.a === a), on = ps.filter(p => inPlace(p.c)).length;
  return '<button type="button" class="area" data-area="' + a + '" aria-pressed="' + (!on ? 'false' : on === ps.length ? 'true' : 'mixed') + '"><b>' + a + '</b><span>' + (on && on < ps.length ? on + ' of ' : '') + n1(ps.length, 'place') + '</span></button>'; }).join('');
 document.getElementById('su-places').innerHTML = areasOf().map(a => { const ps = shown.filter(p => p.a === a); if (!ps.length) return '';
  return '<h3>' + a + '</h3><div class="pl2">' + [...new Set(ps.map(p => p.h))].sort((x, y) => x.localeCompare(y)).map(h => '<div class="hood"><h4>' + esc(h) + '</h4>' + ps.filter(p => p.h === h).map(p =>
   '<label class="ck"><input type="checkbox" data-pl="' + p.c + '"' + (inPlace(p.c) ? ' checked' : '') + '><span>' + esc(p.s) + ' <small>' + (p.k.length > 1 ? 'pool & rink' : p.k[0] === 'pool' ? 'pool' : 'rink') + '</small></span></label>').join('') + '</div>').join('') + '</div>'; }).join('');
 for (const k of ['pool', 'rink']) document.getElementById('su-' + k).innerHTML = DATA.types.filter(t => t.kind === k).map(t => '<button type="button" class="chip ' + k + '" data-pick="' + t.id + '" aria-pressed="' + st.types.includes(t.id) + '">' + ICON[k] + esc(t.name) + '</button>').join('');
 document.getElementById('su-ages').innerHTML = DATA.ages.map(a => '<button type="button" class="chip" data-who="' + a.id + '" aria-pressed="' + st.who.includes(a.id) + '">' + a.name + '</button>').join('');
 document.getElementById('su-women').checked = st.women;
 const now = nowParts().date, end = nextDay(now, 6), ps = mine().length;
 const n = DATA.days.filter(d => d.d >= now && d.d <= end).reduce((t, d) => t + d.s.filter(s => inPlace(s.f) && fits(s.x, st.types)).length, 0);
 const go = document.getElementById('su-go'); go.disabled = !ps || !st.types.length;
 go.textContent = !st.types.length ? 'Pick an activity' : !ps ? 'Pick an area' : n ? 'Show ' + n1(n, 'session') + ' this week' : 'Nothing this week: show later dates';
 document.getElementById('su-note').textContent = !go.disabled && n > 250 ? 'That’s about ' + Math.round(n / 7) + ' a day. Fewer activities or places will be easier to read.' : '';
}
function openSetup(part) { renderSetup(); if (!setup.open) setup.showModal(); document.querySelector('.su').scrollTop = 0;
 if (part) { if (part === 'where') document.getElementById('su-pick').open = true; const f = document.getElementById('su-' + part); f.scrollIntoView({ block: 'start', behavior: 'instant' }); f.querySelector('button')?.focus({ preventScroll: true }); } }
const ready1 = () => mine().length > 0;
setup.addEventListener('cancel', e => { if (!ready1()) e.preventDefault(); });   // Esc can't leave an empty page behind
setup.addEventListener('close', () => { st.set = true; save(); render(); pnote(); scrollTo({ top: 0, behavior: 'instant' }); });
setup.addEventListener('click', e => { if (e.target === setup && ready1()) setup.close();
 const t = e.target.closest('button'); if (!t) return;
 if (t.id === 'su-go') { setup.close(); return; }
 const sel = ['area', 'pick', 'who'].find(k => t.dataset[k]); if (!sel) return; const v = t.dataset[sel];
 if (sel === 'area') setArea(v, t.getAttribute('aria-pressed') !== 'true');
 else if (sel === 'pick') { st.types = flip(st.types, v); st.mute = st.mute.filter(x => x !== v); }
 else st.who = flip(st.who, v);
 renderSetup(); setup.querySelector('[data-' + sel + '="' + v + '"]')?.focus({ preventScroll: true }); });
setup.addEventListener('change', e => { const t = e.target; if (t.id === 'su-women') st.women = t.checked; else if (t.dataset.pl) setPlace(t.dataset.pl, t.checked); else return;
 renderSetup(); (t.id ? document.getElementById(t.id) : setup.querySelector('[data-pl="' + t.dataset.pl + '"]'))?.focus({ preventScroll: true }); });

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
 if (t.dataset.open) { openSetup(t.dataset.open); return; }
 if (t.dataset.type) { const v = t.dataset.type; st.mute = flip(st.mute, v); render(); save(); document.querySelector('[data-type="' + v + '"]')?.focus({ preventScroll: true }); return; }
 if (t.id === 'f-free') st.free = !st.free;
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
 const ts = live().map(id => TYPE[id]?.name).filter(Boolean); t.push(ts.length ? ts.join(', ') : 'Nothing picked');
 if (st.who.length || st.women) t.push(whoText()); if (st.free) t.push('Free (★) only');
 if (st.later) t.push('Sessions finished before ' + hm(now.min) + ' ' + ap(now.min) + ' today left out');
 return 'Showing: ' + t.join(' · '); };
function sheetModel(per) {
 const now = nowParts(), last = nextDay(now.date, PRINT_DAYS - 1);
 const keep = (d, k, x) => kindOn(k) ? (d.n.find(n => n.k === k && n.x === x)?.f || []).filter(c => inPlace(c) && has(PLACE[c], live().filter(t => TYPE[t].kind === k))) : [];
 const filters = filterText(now);
 return { snapshot: DATA.snapshot, credit: DATA.credit || [], age: Math.round((dt(now.date) - dt(DATA.snapshot)) / 864e5), kinds: { pool: kindOn('pool'), rink: kindOn('rink') }, filters, per, where: whereText(),
  idle: 'nothing you picked is scheduled',
  places: mine().filter(p => has(p, live())).map(p => ({ c: p.c, s: p.s, notes: p.notes })),
  days: DATA.days.filter(d => d.d >= now.date && d.d <= last).map(d => ({ d: d.d,
   s: d.s.filter(s => pass(s) && !(st.later && d.d === now.date && s.b <= now.min)).map(s => ({ ...s, l: s.x.s })),
   closed: { pool: keep(d, 'pool', 'closed'), rink: keep(d, 'rink', 'closed') }, unknown: { pool: keep(d, 'pool', 'unknown'), rink: keep(d, 'rink', 'unknown') } })) };
}
let sheet = null;
function buildSheet(per = 7) {
 sheet?.remove(); sheet = null;
 const M = sheetModel(per); if (!M.days.length) return null;
 sheet = document.createElement('div'); sheet.id = 'sheet';
 const root = sheet.attachShadow({ mode: 'open' });   // keeps this page's styles and the sheet's apart
 root.innerHTML = '<style>' + SHEET_CSS + '</style>' + sheetHtml(M);
 document.body.append(sheet);
 return root;
}
// A week per page; with too much for that, fewer days per page, so nothing is ever cut off.
async function layout() {
 for (const per of [7, 4, 2, 1]) { const root = buildSheet(per); if (!root) return null;
  if (per === 7) { void sheet.offsetHeight; await document.fonts.ready; }   // lay out first so the fonts it needs start loading
  const f = fitSheet(root.querySelectorAll('.page'));
  if (f.every(p => p.fits)) return { per, pages: f.length }; }
 return { per: 0 };
}
let ready = false;
document.getElementById('print').addEventListener('click', async () => {
 const r = await layout();
 if (!r) { alert('No saved schedule covers today or later, so there is nothing to print.'); return; }
 if (!r.per) { sheet?.remove(); sheet = null; alert('That is too much to fit on paper, even a day per page. Pick fewer places or activities, then print again.'); return; }
 if (r.pages > 10 && !confirm('This will print ' + r.pages + ' pages. Fewer places or activities will fit a week per page. Print anyway?')) { sheet?.remove(); sheet = null; return; }
 ready = true; print();
});
// Ctrl/Cmd+P or the browser menu print the sheet too
addEventListener('beforeprint', () => { if (ready) return;
 for (const per of [7, 4, 2, 1]) { const root = buildSheet(per); if (!root || fitSheet(root.querySelectorAll('.page')).every(p => p.fits)) break; } });
addEventListener('afterprint', () => { ready = false; sheet?.remove(); sheet = null; });
const pnote = () => { document.getElementById('pnote').textContent = 'Next ' + (PRINT_DAYS / 7) + ' weeks, with your choices'; };
pnote();

render();
const setSp = () => document.documentElement.style.setProperty('--sp', document.querySelector('.bar').offsetHeight + 12 + 'px');
setSp(); addEventListener('resize', setSp);
if (!st.set || !ready1()) openSetup();
else if (location.hash.startsWith('#d-')) document.getElementById(location.hash.slice(1))?.scrollIntoView();
// keep "on now" / finished sessions current while the page stays open
setInterval(() => { const open = [...document.querySelectorAll('details[open]')].length; if (!open && !setup.open) render(); }, 60000);
}
</script>
</body></html>`;

fs.mkdirSync(path.join(ROOT, 'site', 'fonts'), { recursive: true });
for (const f of fs.readdirSync(path.join(ROOT, 'fonts')).filter(f => /^BarlowCondensed-.*\.ttf$|^OFL\.txt$/.test(f)))
  fs.copyFileSync(path.join(ROOT, 'fonts', f), path.join(ROOT, 'site', 'fonts', f));
fs.writeFileSync(path.join(ROOT, 'site', 'index.html'), html);
const n = days.reduce((a, d) => a + d.s.length, 0);
console.log(`wrote site/index.html: ${days.length} days (${FROM} to ${TO}), ${n} sessions, ${(html.length / 1024).toFixed(0)} KB`);
