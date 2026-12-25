// Independent check of data/sessions.json against the raw saved HTML, sharing no code with parse.mjs
// (only scripts/classify.mjs, which decides what counts as swimming or skating).
// For every session in the date window it confirms:
//   1. the quoted cell text, row name and column header all occur in the snapshot's raw HTML
//      (tags stripped, whitespace collapsed), and the overrides' quotes do too;
//   2. the session's date falls on the weekday named in its column header;
//   3. the session's start time is literally written in the cell text.
// Usage: node scripts/verify.mjs [--from YYYY-MM-DD] [--to YYYY-MM-DD]
import fs from 'node:fs';
import { offered } from './booking.mjs';
import path from 'node:path';
import { classify } from './classify.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const FROM = arg('--from', '2026-12-11'), TO = arg('--to', '2027-01-03');

// ---- validate dates before doing anything
for (const [k, v] of [['--from', FROM], ['--to', TO]])
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(new Date(v + 'T12:00:00Z'))) { console.error(`${k} ${v}: use YYYY-MM-DD, e.g. --from 2026-12-12 --to 2027-01-03`); process.exit(1); }
if (FROM > TO) { console.error(`--from ${FROM} is after --to ${TO}. Did you mean --from ${TO.slice(0, 4) < FROM.slice(0, 4) ? FROM.slice(0, 4) - 1 + FROM.slice(4) : TO} --to ${TO.slice(0, 4) < FROM.slice(0, 4) ? +FROM.slice(0, 4) + TO.slice(4) : FROM}?`); process.exit(1); }
if ((new Date(TO) - new Date(FROM)) / 864e5 > 62) { console.error(`${FROM} to ${TO} is more than 9 weeks: too much for one sheet. Try a shorter range.`); process.exit(1); }
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'sessions.json'), 'utf8'));

const ENT = { '&nbsp;': ' ', '&amp;': '&', '&ndash;': '–', '&mdash;': '—', '&#8211;': '–', '&#8212;': '—', '&#x2013;': '–', '&#x2014;': '—', '&rsquo;': '’', '&#039;': "'", '&quot;': '"' };
const flat = h => h.replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ')
  .replace(/&[#\w]+;/g, e => ENT[e] ?? ' ').replace(/\s+/g, ' ').toLowerCase();
const norm = s => s.replace(/\s+/g, ' ').trim().toLowerCase();
// tolerant contains: ignore spacing differences around punctuation and dashes
const squash = s => s.replace(/\s+/g, '');
const WD = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

let checked = 0; const fails = [];
for (const f of data.facilities) {
  const html = fs.readFileSync(path.join(ROOT, f.snapshot.dir, f.snapshot.file), 'utf8');
  const text = squash(flat(html));
  const has = s => text.includes(squash(norm(s)));
  for (const s of f.sessions.filter(s => s.date >= FROM && s.date <= TO)) {
    checked++;
    const where = `${f.code} ${s.date} ${s.label} (${s.src.row} / ${s.src.col})`;
    if (s.src.table.startsWith('notice')) { if (!has(s.src.cell)) fails.push(`${where}: notice quote not in page`); continue; }
    for (const [what, v] of [['cell', s.src.cell.replace(/play free/i, '')], ['row', s.src.row], ['column', s.src.col], ['table caption', s.src.table]])
      if (!has(v)) fails.push(`${where}: ${what} "${v}" not found in raw HTML`);
    const day = WD[new Date(s.date + 'T12:00:00Z').getUTCDay()];
    if (!norm(s.src.col).startsWith(day)) fails.push(`${where}: ${s.date} is a ${day}, column says "${s.src.col}"`);
    const h = Math.floor(s.start / 60) % 12 || 12, m = s.start % 60;
    const startTxt = s.start === 720 && /noon/i.test(s.src.cell) ? 'noon' : `${h}${m ? ':' + String(m).padStart(2, '0') : ''}`;
    if (!new RegExp(`(^|[^\\d:])${startTxt}(?![\\d])`, 'i').test(s.src.cell)) fails.push(`${where}: start ${startTxt} not written in cell "${s.src.cell}"`);
  }
}
// Snapshots from ottrec also carry ottrec's own reading of each date and time: ours must agree with it.
// (Each place is checked against its own snapshot: one that couldn't be read lately keeps an older one.)
const twins = {}; const twinOf = f => twins[f.snapshot.dir] ??= (p => fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {})(path.join(ROOT, f.snapshot.dir, '_ottrec.json'));
if (data.facilities.some(f => twinOf(f)[f.code])) {
  let n = 0;
  const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  for (const f of data.facilities.filter(f => twinOf(f)[f.code])) for (const s of f.sessions.filter(s => s.date >= FROM && s.date <= TO && !s.src.table.startsWith('notice'))) {
    n++;
    if (!twinOf(f)[f.code].some(a => norm(a.rawSchedule) === norm(s.src.table) && norm(a.rawActivity) === norm(s.src.row) && norm(a.rawDay) === norm(s.src.col)
      && a.startTime === hhmm(s.start) && a.endTime === hhmm(s.end)
      && (a.weekday === s.date || (a.weekday === WD[new Date(s.date + 'T12:00:00Z').getUTCDay()] && a.startDate <= s.date && s.date <= a.endDate))))
      fails.push(`${f.code} ${s.date} ${s.label} ${hhmm(s.start)}-${hhmm(s.end)}: ottrec reads this cell differently ("${s.src.cell}", ${s.src.col})`);
    const row = twinOf(f)[f.code].find(a => norm(a.rawSchedule) === norm(s.src.table) && norm(a.rawActivity) === norm(s.src.row));
    if (row && ['required', 'booking'].includes(s.reserve) && !row.resv) fails.push(`${f.code} ${s.date} ${s.label}: reservation is "${s.reserve}", ottrec says there's none`);
    if (s.reserve !== 'required' && /[^t] required\W*$/i.test(s.src.row)) fails.push(`${f.code} ${s.date} ${s.label}: the City says reservations are required, we don't`);
    if (s.reserve === 'booking' && !offered(s.book, s.src.row)) fails.push(`${f.code} ${s.date} ${s.label}: labelled as taking reservations, but ${s.book} doesn't list it`);
    if (s.book && row?.links && !row.links.includes(s.book)) fails.push(`${f.code} ${s.date} ${s.label}: booking link ${s.book} isn't one of the City's for it`);
  }
  console.log(`0. Same dates, times and reservations as ottrec's own parsing: compared ${n} sessions`);
}
console.log(`1. Nothing invented: checked ${checked} sessions between ${FROM} and ${TO} against the snapshot: ${fails.length} failures`);
fails.slice(0, 40).forEach(x => console.log('  FAIL', x));

// ---------------------------------------------------------------------------------------------
// 2. Nothing missing: read every table in the raw HTML with plain regexes (no browser, no parse.mjs
// code), work out which dates each cell covers, count the time slots each wanted activity should
// produce per facility/date, apply the quoted overrides, and compare with data/sessions.json.
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'facilities.json'), 'utf8'));
const simple = n => n.replace(/\*?\s*reservations?\s+(not\s+)?required\.?\s*$/i, '').toLowerCase()
  .replace(/[–—-]/g, ' ').replace(/pick\s*up/g, 'pickup').replace(/(\d)\s*\+/g, '$1+').replace(/\s+/g, ' ').trim();
const actOf = n => { const c = classify(n); return c && { ...c, show: !c.skip }; };
const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const snap = data.snapshot;
const toIso = (mon, d) => { const m = MONTHS.indexOf(mon.toLowerCase()); const y0 = +snap.slice(0, 4);
  return [y0 - 1, y0, y0 + 1].map(y => `${y}-${String(m + 1).padStart(2, '0')}-${String(+d).padStart(2, '0')}`)
    .sort((a, b) => Math.abs(new Date(a) - new Date(snap)) - Math.abs(new Date(b) - new Date(snap)))[0]; };
const txt = h => h.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[#\w]+;/g, e => ENT[e] ?? ' ').replace(/\s+/g, ' ').trim();
const addD = (d, n) => new Date(new Date(d + 'T12:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);

let gapN = 0; const expected = new Map(), missing = [];
const bump = (k, n) => expected.set(k, (expected.get(k) || 0) + n);
for (const f of CFG.facilities.filter(f => !f.exclude)) {
  const fd = data.facilities.find(x => x.code === f.code); if (!fd) { console.log(`   (${f.code} ${f.name} has no saved schedule, so it isn't in the data)`); continue; }
  const html = fs.readFileSync(path.join(ROOT, fd.snapshot.dir, fd.snapshot.file), 'utf8');
  const tables = [...html.matchAll(/<table[\s\S]*?<\/table>/gi)].map(m => m[0]).map(t => ({
    caption: txt((t.match(/<caption[^>]*>([\s\S]*?)<\/caption>/i) || [, ''])[1]),
    rows: [...t.matchAll(/<tr[\s\S]*?<\/tr>/gi)].map(r => [...r[0].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(c => txt(c[1]))) }));
  // dates per column
  const parsed = tables.map(t => {
    const head = t.rows[0] || [];
    const dated = head.slice(1).map(h => h.match(/^\w+day,?\s+(\w+)\s+(\d{1,2})$/i));
    let cols = null, isDated = false;
    if (head.length > 1 && dated.every(Boolean)) { cols = dated.map(m => [toIso(m[1], m[2])]); isDated = true; }
    else { const r = t.caption.match(/(\w+)\s+(\d{1,2})(?:,\s*\d{4})?\s*(?:\s+to\s+|[–—-])\s*(?:(\w+)\s+)?(\d{1,2})(?:,\s*\d{4})?\s*$/i);
      if (r && MONTHS.includes(r[1].toLowerCase())) { const a = toIso(r[1], r[2]); let b = toIso(r[3] || r[1], r[4]); if (b < a) b = b.replace(/^\d{4}/, y => +y + 1);
        cols = head.slice(1).map(h => { const w = WD.indexOf(h.trim().toLowerCase()); const out = [];
          for (let d = a; d <= b; d = addD(d, 1)) if (WD[new Date(d + 'T12:00:00Z').getUTCDay()] === WD[w]) out.push(d); return out; }); } }
    return { ...t, cols, isDated };
  }).filter(t => t.cols);
  // a date-specific table replaces weekly tables for that kind on its dates
  const datedCovers = (kind, d) => parsed.some(t => t.isDated && t.cols.flat().includes(d) && t.rows.slice(1).some(r => actOf(r[0])?.kind === kind && actOf(r[0])?.show));
  for (const t of parsed) for (const r of t.rows.slice(1)) {
    const a = actOf(r[0]); if (!a?.show) continue;
    r.slice(1).forEach((cell, ci) => {
      if (!cell || /^n\/?a$/i.test(cell)) return;
      const n = cell.replace(/play free/ig, '').split(',').filter(x => /\d|noon/i.test(x)).length;
      for (const d of t.cols[ci] || []) if (d >= FROM && d <= TO && (t.isDated || !datedCovers(a.kind, d))) bump(`${f.code}|${d}|${a.kind}|${simple(r[0])}`, n);
    });
  }
  // times on the page that can't be read (no am/pm, say): parse.mjs leaves them out and the page says so
  for (const g of fd.gaps || []) for (const d of g.dates) { const k = `${f.code}|${d}|${actOf(g.row).kind}|${simple(g.row)}`; if (d >= FROM && d <= TO && expected.has(k)) { bump(k, -1); gapN++; } }
  // quoted overrides (the ones parse.mjs applied to this place; it lists any it couldn't match to a session)
  for (const o of fd.overrides.filter(o => o.date >= FROM && o.date <= TO)) {
    if (o.action === 'cancel-all') for (const k of [...expected.keys()]) { const [c, d, kind, name] = k.split('|');
      // "all drop-in skating" is not hockey and other ice sports, unless it says so
      const only = o.quote.match(/all drop-in (skating|ice sports)(?! and ice)[^|]*$/i)?.[1].toLowerCase();
      if (c === f.code && d === o.date && (o.kind === 'all' || o.kind === kind) && (!only || (only === 'skating') === actOf(name).types.includes('skate'))) expected.set(k, 0); }
    if (o.action === 'add' && actOf(o.activity)?.show) bump(`${f.code}|${o.date}|${actOf(o.activity).kind}|${simple(o.activity)}`, 1);
    if (o.action === 'cancel' && actOf(o.activity)?.show) { const k = `${f.code}|${o.date}|${actOf(o.activity).kind}|${simple(o.activity)}`; if (expected.has(k)) expected.set(k, o.time ? expected.get(k) - 1 : 0); }
  }
}
const actual = new Map();
for (const f of data.facilities) for (const s of f.sessions.filter(s => s.date >= FROM && s.date <= TO)) {
  const k = `${f.code}|${s.date}|${s.kind}|${simple(s.src.row)}`; actual.set(k, (actual.get(k) || 0) + 1); }
for (const k of new Set([...expected.keys(), ...actual.keys()])) {
  const e = expected.get(k) || 0, a = actual.get(k) || 0;
  if (e !== a) missing.push(`${k.replace(/\|/g, ' ')}: page has ${e}, sheet data has ${a}`);
}
const totalExp = [...expected.values()].reduce((a, b) => a + b, 0);
console.log(`2. Nothing missing: snapshot implies ${totalExp} sessions between ${FROM} and ${TO}; data has ${checked}: ${missing.length} mismatches${gapN ? ` (${gapN} unreadable times left out)` : ''}`);
missing.slice(0, 40).forEach(x => console.log('  MISSING/EXTRA', x));
process.exitCode = fails.length || missing.length ? 1 : 0;
