// Parse saved facility snapshots into dated swim/skate sessions, with a pointer from
// every session back to the exact table cell it came from.
// Usage: node scripts/parse.mjs [snapshots/YYYY-MM-DD]   (default: newest snapshot folder)
// Writes data/sessions.json and out/audit.md (every session, its source cell text).
// Fails loudly on anything it doesn't understand instead of guessing.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { chromium } from 'playwright';
import { classify, canon } from './classify.mjs';
import { offered } from './booking.mjs';
import { plainDates } from './dates.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const snapRoot = path.join(ROOT, 'snapshots');
const dir = path.resolve(process.argv[2] || path.join(snapRoot, fs.readdirSync(snapRoot).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().at(-1)));
const snapDate = path.basename(dir);
const manifest = JSON.parse(fs.readFileSync(path.join(dir, '_manifest.json'), 'utf8'));
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'facilities.json'), 'utf8'));

const bareRange = line => { const p = plainDates(line, mdToIso); return p && !p.rest ? p.dates : null; };   // a line that is only dates, without weekdays
const NOTE = /\s*\((?:reservations?[^)]*|play free)\)/ig;
// "All drop-in skating, cancelled" leaves hockey, ringette and figure skating on; "... skating and ice sports" doesn't.
const scopeOf = quote => { const m = [...quote.matchAll(/all drop-in (skating|ice sports)( and ice sports)?/ig)].at(-1); return m && !m[2] ? m[1].toLowerCase() : null; };
const inScope = (quote, s) => { const k = scopeOf(quote); return !k || classify(s.src.row).types.includes('skate') === (k === 'skating'); };

// ---- activity names: scripts/classify.mjs decides what each one is (corrections: config/activities.json).
// Names it leaves out on purpose (hot tubs, ball hockey) or that aren't swimming or skating are listed in the audit.
const RESV = /\*?\s*[-–—]?\s*reservations?\s+(not\s+)?required\.?\s*$/i;
const reserve = name => { const m = name.match(RESV); return m ? (m[1] ? 'not required' : 'required') : null; };
const actFor = name => { const c = classify(name); return c && { ...c, show: !c.skip, label: c.short }; };
// Booking. reserve: "required" (the City says so), "booking" (the City has a "Reserve a spot" button above that schedule, and the
// booking page it opens lists this activity: see booking.mjs), "not required" or null. book: the City's booking page for that session.
const readRows = d => { const p = path.join(d, '_ottrec.json'); return fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {}; };
const ROWS = readRows(dir);
// Goulbourn, Pinecrest and Minto have one booking page for the pool and one for the arena
const pickLink = (links, kind) => { const ok = [...new Set(links)].filter(l => /^https:\/\/reservation\.frontdesksuite\.ca\//.test(l)), arena = l => /\/rcfs\/[^/]*(arena|rink)/i.test(l);
  return ok.length < 2 ? ok[0] : ok.find(l => arena(l) === (kind === 'rink')) || ok[0]; };
function addBooking({ code, book: known }, sessions) {
  const rows = (ROWS[code] || []).filter(r => r.resv), key = (t, a) => (t + '|' + a).replace(/\s+/g, ' ').trim().toLowerCase();
  const at = new Map(rows.map(r => [key(r.rawSchedule, r.rawActivity), r.links]));
  const old = SOURCE ? [] : before.facilities.find(f => f.code === code)?.sessions || [];   // the City's own pages (--scrape): reuse what we knew
  for (const s of sessions) {
    const links = at.get(key(s.src.table, s.src.row)), was = old.find(o => o.type === s.type && o.reserve);
    if (!s.reserve && (links || was?.reserve === 'booking')) s.reserve = 'booking';
    if (s.reserve !== 'required' && s.reserve !== 'booking') continue;
    const book = pickLink(links || (was?.book ? [was.book] : rows.filter(r => classify(r.rawActivity)?.kind === s.kind).flatMap(r => r.links)), s.kind) || known?.[s.kind];
    if (s.reserve === 'booking' && !offered(book, s.src.row)) { s.reserve = null; continue; }   // the button is for something else, like the gym
    if (book) s.book = book;
  }
}
const isOther = act => act?.types?.some(t => t.endsWith('other'));
const guessKind = (name, cap) => /swim|pool|aqua|wave|diving|slide|tot dock/i.test(name) ? 'pool' : /skat|shinny|hockey|ringette|ice|arena/i.test(name) ? 'rink' : /swim|aqua/i.test(cap) ? 'pool?' : /skat|arena/i.test(cap) ? 'rink?' : '?';

const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
const WEEK = ['monday','tuesday','wednesday','thursday','friday','saturday','sunday'];
const pad = n => String(n).padStart(2, '0');
// Year inference: pick the year that puts month/day closest to the snapshot date.
function mdToIso(month, day) {
  const m = MONTHS.indexOf(month.toLowerCase()); if (m < 0) throw new Error('bad month ' + month);
  const base = +snapDate.slice(0, 4);
  return [base - 1, base, base + 1].map(y => `${y}-${pad(m + 1)}-${pad(+day)}`)
    .sort((a, b) => Math.abs(new Date(a) - new Date(snapDate)) - Math.abs(new Date(b) - new Date(snapDate)))[0];
}
const fmtMin2 = m => `${Math.floor(m / 60) % 12 || 12}${m % 60 ? ':' + String(m % 60).padStart(2, '0') : ''}${m < 720 ? 'am' : 'pm'}`;
const weekdayOf = iso => WEEK[(new Date(iso + 'T12:00:00Z').getUTCDay() + 6) % 7];
const addDays = (iso, n) => new Date(new Date(iso + 'T12:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);

// "8 am - 1 pm" | "8 – 11 am" | "Noon - 1 pm" | "11 am - noon" | "10:30 - 11:30 am" -> {start,end,label}
function parseRange(txt) {
  const parts = txt.toLowerCase().replace(/\s+/g, ' ').split(/\s*[–—-]\s*|\s+to\s+/);
  if (parts.length !== 2) throw new Error(`can't read time range "${txt}"`);
  const one = s => { s = s.trim(); if (s === 'noon') return { h: 12, m: 0, mer: 'pm' }; if (s === 'midnight') return { h: 0, m: 0, mer: 'am' };
    const x = s.match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/); if (!x) throw new Error(`can't read time "${s}" in "${txt}"`);
    return { h: +x[1], m: +(x[2] || 0), mer: x[3]?.[0] === 'p' ? 'pm' : x[3] ? 'am' : null }; };
  const a = one(parts[0]), b = one(parts[1]);
  if (!b.mer) throw new Error(`end time has no am/pm in "${txt}"`);
  const mins = (t, mer) => ((t.h % 12) + (mer === 'pm' ? 12 : 0)) * 60 + t.m;
  let amer = a.mer || b.mer;
  if (!a.mer && mins(a, amer) > mins(b, b.mer)) amer = 'am'; // "11 - 1 pm" means 11 am
  const start = mins(a, amer), end = mins(b, b.mer);
  if (end <= start) throw new Error(`end before start in "${txt}"`);
  const f = (t, mer) => `${t.h === 0 ? 12 : t.h}${t.m ? ':' + pad(t.m) : ''}`;
  const time = amer === b.mer ? `${f(a)}–${f(b)}${b.mer[0]}` : `${f(a)}${amer[0]}–${f(b)}${b.mer[0]}`;
  return { start, end, time };
}

// ---- read tables out of the saved HTML in an offline browser (no network at all)
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage();
await page.route('**/*', r => r.request().url().startsWith('file:') ? r.continue() : r.abort());

// Where the snapshot came from: scripts/pull.mjs (ottrec) records _source; scripts/fetch.mjs (the City's pages) doesn't.
const SOURCE = manifest._source || null;
// ottrec leaves out the City's "Play Free" marks. Until it has them, use the City's published rule: Saturdays, or
// Sundays at arenas with no Saturday public or family skate; not wave swims, nor adult-only sessions.
const FREE_BY_RULE = SOURCE?.name === 'ottrec' && !/play free/i.test(fs.readFileSync(path.join(dir, '_ottrec.json'), 'utf8'));
// The pages saved from the City mark public, preschool, family and therapeutic-pool sessions. They never mark hockey, ringette,
// figure skating or aquafit, and mark lane swims at some pools but not others, so those are left unmarked rather than guessed.
const canFree = s => { const c = classify(s.src.row); return c.types.some(t => ['public', 'preschool', 'therapy', 'skate'].includes(t)) &&
  c.ages.some(a => 'kt'.includes(a)) && !c.women && !/wave swim|aqua therapy|chronic|alternate/.test(s.type); };
function markFree(sessions) {
  const day = s => weekdayOf(s.date);
  const satSkate = sessions.some(s => s.kind === 'rink' && day(s) === 'saturday' && /public|family/.test(s.type));
  for (const s of sessions) s.free = canFree(s) && (day(s) === 'saturday' || (day(s) === 'sunday' && s.kind === 'rink' && !satSkate));
}

// If a facility has something unreadable, its last good schedule is kept and the others go ahead.
const SESS = path.join(ROOT, 'data', 'sessions.json');
const before = fs.existsSync(SESS) ? JSON.parse(fs.readFileSync(SESS, 'utf8')) : { facilities: [] };
const allProblems = [], unapplied = [];
let problems = []; const warnings = [], stale = [], pending = new Map(), skipped = new Map(), facilities = [];
const OVR_PATH = path.join(ROOT, 'config', 'overrides.json');
const OVR = fs.existsSync(OVR_PATH) ? JSON.parse(fs.readFileSync(OVR_PATH, 'utf8')).overrides : [];
for (const f of cfg.facilities.filter(f => !f.exclude)) {
  const slug = new URL(f.url).pathname.split('/').filter(Boolean).at(-1);
  const m = manifest[slug];
  if (!m) { warnings.push(`${f.code}: no snapshot saved in ${dir}, so it's left out`); continue; }
  problems = [];
  await page.goto('file://' + path.join(dir, slug + '.html'));
  const pageText = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
  const notices = await page.evaluate(() => {
    const main = (document.querySelector('main') || document.body).cloneNode(true);
    main.querySelectorAll('table, nav, header, footer, script, style').forEach(e => e.remove());
    document.body.appendChild(main); const lines = main.innerText.split('\n').map(l => l.trim()).filter(Boolean); main.remove();
    const DATE = /(monday|tuesday|wednesday|thursday|friday|saturday|sunday),? (january|february|march|april|may|june|july|august|september|october|november|december) \d{1,2}/i;
    const out = new Set();
    const HEAD = /schedule changes?|added|cancellations?|winter break hours|holiday hours|closures?|^city notice$/i;
    const STOP = /^(facility hours|hours|play free|registered programs|drop-in |location and contact|rentals|reserve|amenities|please contact|the schedules listed)/i;
    for (let i = 0; i < lines.length; i++) { if (!HEAD.test(lines[i]) || lines[i].length > 60) continue;
      const block = [lines[i]]; for (let j = i + 1; j < lines.length && !STOP.test(lines[j]) && block.length < 14; j++) block.push(lines[j]);
      // skip pointers to the Winter Break tables (those tables are parsed already) and blocks with no date
      if (!block.some(x => DATE.test(x)) || (block.length <= 3 && /see winter break/i.test(block.join(' ')))) continue;
      out.add(block.filter(x => !/see winter break/i.test(x)).join(' | '));
    }
    return [...out].filter((b, _, all) => !all.some(o => o !== b && o.includes(b)));
  });
  const tables = await page.evaluate(() => [...document.querySelectorAll('table')].map(t => {
    let h = t, section = '';
    while (h && !section) { let s = h; while ((s = s.previousElementSibling)) if (/^H[1-4]$/.test(s.tagName)) { section = s.innerText.trim(); break; } h = h.parentElement; }
    return { caption: (t.caption?.innerText || '').trim(), section,
      rows: [...t.rows].map(r => [...r.cells].map(c => c.innerText.replace(/\s+/g, ' ').trim())) };
  }));

  const sessions = [], coverage = [], gaps = [];   // gaps: times on the page we couldn't read, shown there as a notice
  tables.forEach((t, ti) => {
    const [head, ...body] = t.rows;
    if (!head || head.length < 2) return;
    // Which date(s) does each column cover?
    const dated = head.slice(1).map(h => h.match(/^(\w+),?\s+(\w+)\s+(\d{1,2})$/));
    let cols; const isDated = dated.every(Boolean);
    if (isDated) {
      cols = dated.map(([, wdName, mon, d]) => { const iso = mdToIso(mon, d);
        if (weekdayOf(iso) !== wdName.toLowerCase()) problems.push(`${f.code} table ${ti + 1}: header "${wdName} ${mon} ${d}" but ${iso} is a ${weekdayOf(iso)}`);
        return [iso]; });
    } else {
      const r = t.caption.match(/(\w+)\s+(\d{1,2})(?:,\s*\d{4})?\s*(?:\s+to\s+|[–—-])\s*(?:(\w+)\s+)?(\d{1,2})(?:,\s*\d{4})?\s*$/i);
      if (!r) { // undated table: only a problem if it holds swim/skate rows
        if (body.some(row => actFor(row[0])?.show)) problems.push(`${f.code} table "${t.caption}": has swim/skate rows but no date range`);
        return; }
      const from = mdToIso(r[1], r[2]); let to = mdToIso(r[3] || r[1], r[4]);
      if (to < from) to = mdToIso(r[3] || r[1], r[4]).replace(/^\d{4}/, y => +y + 1);
      cols = head.slice(1).map(h => { const w = WEEK.indexOf(h.toLowerCase());
        if (w < 0) { problems.push(`${f.code} table "${t.caption}": column "${h}" is not a weekday`); return []; }
        const out = []; for (let d = from; d <= to; d = addDays(d, 1)) if (weekdayOf(d) === WEEK[w]) out.push(d); return out; });
    }
    const kinds = new Set();
    body.forEach(row => {
      const name = row[0];
      const act = actFor(name);
      // a table counts as published swim/skate coverage if it has a row you want (or haven't decided on yet)
      const gk = guessKind(name, t.caption); if ((gk === 'pool' || gk === 'rink') && act?.show) kinds.add(gk);
      const note = (map, extra) => { const k = canon(name); const e = map.get(k) || { name: name.replace(RESV, '').trim(), kind: guessKind(name, t.caption), where: new Set(), example: '', variants: new Set() };
        e.where.add(f.code); e.variants.add(name); if (!e.example) e.example = row.slice(1).find(c => c && !/^n\/?a$/i.test(c)) || ''; map.set(k, e); };
      if (!act?.show) { note(skipped); return; }
      if (isOther(act)) note(pending);
      const ty = [null, act.kind, name];
      kinds.add(ty[1]);
      row.slice(1).forEach((cell, ci) => {
        if (!cell || /^n\/?a$/i.test(cell)) return;
        const free = /play free/i.test(cell);
        const note = cell.replace(/play free/ig, '').trim();
        for (const piece of note.split(/\s*,\s*/).filter(Boolean)) {
          let tr; try { tr = parseRange(piece); } catch (e) {
            gaps.push({ dates: cols[ci].filter(d => d >= snapDate), row: name, piece, cell });
            warnings.push(`${f.code} ${name} / ${head[ci + 1]}: left out, ${e.message}`); continue; }
          // plausibility: flag (never silently fix) times that look like typos on the City's page
          const suspect = tr.start < 360 || tr.start >= 1320 ? `City lists "${piece}"; looks like a typo, so call to confirm` : null;
          if (suspect) warnings.push(`${f.code} ${name} / ${head[ci + 1]}: ${suspect}`);
          for (const date of cols[ci]) sessions.push({ date, kind: ty[1], type: canon(name), reserve: reserve(name), label: act.label, ...tr, free, suspect,
            src: { table: t.caption, row: name, col: head[ci + 1], cell } });
        }
      });
    });
    const allDates = cols.flat().sort();
    // No "closed" inferred from empty columns: an empty day may just mean no skating. Closures come only from quoted notices.
    for (const k of kinds) coverage.push({ kind: k, from: allDates[0], to: allDates.at(-1), table: t.caption, dated: isDated, span: allDates.length, closedDates: [] });
  });

  if (FREE_BY_RULE) markFree(sessions);

  // Tables listing specific dates (holiday schedules) replace the weekly tables on those dates.
  // Otherwise every table covering the date counts (e.g. separate "skating" and "ice sports" tables).
  const datedCover = (kind, date) => coverage.some(c => c.dated && c.kind === kind && c.from <= date && date <= c.to);
  const isDatedTable = cap => coverage.some(c => c.table === cap && c.dated);
  const kept = sessions.filter(s => !datedCover(s.kind, s.date) || isDatedTable(s.src.table));

  // Notices outside the tables are applied only through config/overrides.json, and only if the
  // override's quotes appear word-for-word in this snapshot.
  const norm = x => x.replace(/\s+/g, ' ').toLowerCase();
  const used = [];
  // Overrides for dates before this snapshot are history: their notice may since be reworded or gone
  // (e.g. "until Sunday, December 13" read on Dec 12 no longer covers Dec 11). Skip them, don't fail.
  for (const o of OVR.filter(o => o.facility === f.code && o.date >= snapDate)) {
    const missing = [o.dateQuote, o.quote].filter(q => !norm(pageText).includes(norm(q)));
    // The City reworded or removed the notice: stop applying it (accept.mjs then takes it out of config/overrides.json).
    // If it was reworded, the new wording is suggested below like any other notice.
    if (missing.length) { stale.push(o); continue; }
    // The quoted date text must actually cover o.date: "Monday, December 21", "Thursday, December 24 to Saturday, December 26",
    // "Thursday, December 31 and Friday, January 1", "until Sunday, December 13". Weekday names are checked too.
    let bad = null;
    const ds = [...o.dateQuote.matchAll(/(monday|tuesday|wednesday|thursday|friday|saturday|sunday),?\s+(\w+)\s+(\d{1,2})/gi)].map(x => {
      const iso = mdToIso(x[2], x[3]); if (weekdayOf(iso) !== x[1].toLowerCase()) bad = `"${x[0]}" but ${iso} is a ${weekdayOf(iso)}`; return iso; });
    if (bad) { unapplied.push(`${f.code} ${o.action} ${o.date}: ${bad} (the notice still shows on the page)`); continue; }
    const covers = bareRange(o.dateQuote) ? bareRange(o.dateQuote).includes(o.date) : /until/i.test(o.dateQuote) ? (snapDate <= o.date && o.date <= ds[0])
      : / to /i.test(o.dateQuote) && ds.length === 2 ? (ds[0] <= o.date && o.date <= ds[1]) : ds.includes(o.date);
    if (!covers) { problems.push(`${f.code} override: "${o.dateQuote}" doesn't cover ${o.date}`); continue; }
    const act = o.activity && actFor(o.activity);
    let tr = {}; if (o.time) try { tr = parseRange(o.time.replace(NOTE, '')); } catch (e) { unapplied.push(`${f.code} ${o.action} ${o.date} ${o.activity}: ${e.message} (the notice still shows on the page)`); continue; }
    if (o.action === 'add') {
      if (!act?.show) continue;
      kept.push({ date: o.date, kind: act.kind, type: canon(o.activity), reserve: /reservations? required/i.test(o.time || '') ? 'required' : null, label: act.label, ...tr,
        free: !!o.free || /play free/i.test(o.activity), src: { table: 'notice on page (not in a table)', row: o.activity, col: o.dateQuote, cell: o.quote } });
      if (!coverage.some(c => c.kind === act.kind && c.from <= o.date && o.date <= c.to)) coverage.push({ kind: act.kind, from: o.date, to: o.date, table: 'notice: ' + o.quote, span: 1, closedDates: [], partial: true });
    } else if (o.action === 'cancel-all') {
      const kinds = o.kind === 'all' ? ['pool', 'rink'] : [o.kind];
      for (let i = kept.length - 1; i >= 0; i--) if (kept[i].date === o.date && kinds.includes(kept[i].kind) && inScope(o.quote, kept[i])) kept.splice(i, 1);
      if (!scopeOf(o.quote)) for (const k of kinds) if (coverage.some(c => c.kind === k)) coverage.push({ kind: k, from: o.date, to: o.date, table: 'notice: ' + o.quote, dated: true, span: 1, closedDates: [o.date], note: o.note });
    } else if (o.action === 'cancel') {
      const hit = s => s.date === o.date && s.type === canon(o.activity) && (!o.time || s.start === tr.start);
      if (!kept.some(hit)) { if (act?.show) unapplied.push(`${f.code} cancel ${o.date} ${o.activity} ${o.time || ''}: no such session in the tables (the notice still shows on the page)`); continue; }
      else for (let i = kept.length - 1; i >= 0; i--) if (hit(kept[i])) kept.splice(i, 1);
    }
    used.push(o);
  }
  addBooking(f, kept);
  // When this facility was last read, if that's older than the rest (pull.mjs kept it), or if we keep it ourselves
  const old = m.carried ? { since: m.scrapedAt, why: m.carried } : null;
  if (problems.length) {
    allProblems.push(...problems);
    // the page its last good schedule came from, which must be the very same file (today's folder may have been rewritten since)
    const p = before.facilities.find(x => x.code === f.code), sha = d => { const x = p && path.join(ROOT, d, p.snapshot.file); return x && fs.existsSync(x) && crypto.createHash('sha256').update(fs.readFileSync(x)).digest('hex'); };
    const from = p && [p.snapshot.dir, path.relative(ROOT, dir) + '/prev'].find(d => sha(d) === p.snapshot.sha256);
    if (from && !(p.snapshot.sha256 === m.sha256)) { facilities.push({ ...p, ...f, snapshot: { ...p.snapshot, dir: from }, old: { since: p.old?.since || p.snapshot.scrapedAt || path.basename(p.snapshot.dir), why: problems.join('; ') } }); continue; }
  }
  facilities.push({ ...f, ...(old || problems.length ? { old: old || { since: null, why: problems.join('; ') } } : {}), snapshot: { dir: path.relative(ROOT, dir), file: slug + '.html', ...m }, coverage, notices, gaps, overrides: used, sessions: kept });
}
await browser.close();

fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true });
// one session per line, for the next 75 days (the page shows 9 weeks): small enough to commit, and git diffs stay readable
const source = SOURCE && { name: SOURCE.name, attribution: SOURCE.attribution, freeByRule: FREE_BY_RULE };
const facLines = f => { const { sessions, ...rest } = f; return `${JSON.stringify(rest).slice(0, -1)},\n"sessions":[\n${sessions.filter(s => s.date >= snapDate && s.date <= addDays(snapDate, 75)).map(s => JSON.stringify(s)).join(',\n')}\n]}`; };
fs.writeFileSync(SESS, `{"snapshot":"${snapDate}","source":${JSON.stringify(source)},\n"facilities":[\n${facilities.map(facLines).join(',\n')}\n]}\n`);

// ---- suggested overrides: read the notices outside the tables and propose overrides in the same
// quoted format as config/overrides.json. Nothing is applied until accepted (npm run accept).
const DATE_RE = /(monday|tuesday|wednesday|thursday|friday|saturday|sunday),?\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})/gi;
const datesIn = (line) => { // every date a line refers to: single, "A to B", "A and B", "until B"
  const ds = [...line.matchAll(DATE_RE)].map(x => mdToIso(x[2], x[3]));
  if (/^until\b/i.test(line) && ds.length === 1) { const out = []; for (let d = snapDate; d <= ds[0]; d = addDays(d, 1)) out.push(d); return out; }
  if (/ to /i.test(line) && ds.length === 2) { const out = []; for (let d = ds[0]; d <= ds[1]; d = addDays(d, 1)) out.push(d); return out; }
  return ds;
};
const suggested = [];
const already = o => OVR.some(x => !stale.includes(x) && x.facility === o.facility && x.action === o.action && x.date === o.date && canon(x.activity || '') === canon(o.activity || '') && (x.kind || '') === (o.kind || '') && (x.time || '') === (o.time || ''));
for (const f of facilities) {
  for (const block of f.notices) {
    const lines = block.split(' | ');
    let part = null, dateLine = null, dates = [], adding = false, noHead = false, prev = null;
    for (const line of lines) {
      // "Winter Break hours | Community Centre | <dates>, closed | Pool | ...": which part of the building the next lines are about
      if (/^(pool|arena|rink|ice)s?:?$/i.test(line)) { part = /pool/i.test(line) ? 'pool' : 'rink'; prev = line; continue; }
      if (/^(community centre|fitness|gym|weight|hall|library|office|customer)[a-z ]*:?$/i.test(line)) { part = 'other'; prev = line; continue; }
      if (line === 'City notice' || (/hours|changes?|added|cancellations?|closures?$/i.test(line) && line.length < 40 && !/\d/.test(line))) part = null;
      const pd = plainDates(line, mdToIso);
      if (pd && /^closed\.?$/i.test(pd.rest)) {   // "December 25 and 26, closed"
        if (part !== 'other') for (const d of pd.dates) if (d >= snapDate) { const o = { facility: f.code, action: 'cancel-all', date: d, kind: part || 'all', dateQuote: pd.text, quote: line, suggested: true };
          if (!already(o) && !suggested.some(x => JSON.stringify(x) === JSON.stringify(o))) suggested.push(o); }
        dateLine = null; prev = line; continue;
      }
      if (bareRange(line)) { dateLine = line; dates = bareRange(line); prev = line; continue; }
      if (/^(until|starting|january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(line) && !datesIn(line).length) { dateLine = null; prev = line; continue; }
      if (part === 'other') { prev = line; continue; }
      // ottrec drops the City's heading (e.g. "Holiday skates added"), so what a bare list means has to be worked out below
      if (line === 'City notice') { noHead = true; adding = false; prev = line; continue; }
      if (/added/i.test(line) && !DATE_RE.test(line)) { adding = true; noHead = false; prev = line; DATE_RE.lastIndex = 0; continue; }
      DATE_RE.lastIndex = 0;
      if (/cancellations?|schedule changes?/i.test(line) && line.length < 40) { adding = noHead = false; prev = line; continue; }
      const ds = datesIn(line); DATE_RE.lastIndex = 0;
      const push = o => { if (o.date >= snapDate && !already(o) && !suggested.some(x => JSON.stringify(x) === JSON.stringify(o))) suggested.push(o); };
      // "Thursday, December 24 to Saturday, December 26, closed" / "Friday, January 1, closed"
      if (ds.length && /,\s*closed\.?$/i.test(line)) {
        const dq = line.replace(/,\s*closed\.?$/i, '');
        for (const d of ds) push({ facility: f.code, action: 'cancel-all', date: d, kind: part || 'all', dateQuote: dq, quote: line, suggested: true });
        prev = line; continue;
      }
      if (ds.length) { dateLine = line; dates = ds; prev = line; continue; }
      // "The pool and all pool programs are closed until further notice." under "until <date>"
      if (dateLine && /pool.*closed/i.test(line)) {
        for (const d of dates) push({ facility: f.code, action: 'cancel-all', date: d, kind: 'pool', dateQuote: dateLine, quote: line, note: 'pool closed (City notice)', suggested: true });
        prev = line; continue;
      }
      if (!dateLine) { prev = line; continue; }
      if (/^the (facility|building) is closed/i.test(line)) {
        for (const d of dates) push({ facility: f.code, action: 'cancel-all', date: d, kind: 'all', dateQuote: dateLine, quote: line, suggested: true });
        prev = line; continue;
      }
      const quote = `${prev} ${line}`;
      // "All drop-in skating and ice sports, cancelled." / "All drop-in skating, cancelled"
      if (/^all drop-in (skating|swim|ice sports)/i.test(line) && /cancell?ed/i.test(line)) {
        for (const d of dates) push({ facility: f.code, action: 'cancel-all', date: d, kind: /skat|ice sports/i.test(line) ? 'rink' : 'pool', dateQuote: dateLine, quote, suggested: true });
        prev = line; continue;
      }
      // "Hockey 60+, cancelled" / "Aquafit, 9:30 to 10:30 am, cancelled" / added: "Family Skate, noon to 12:50 pm"
      const m = line.match(/^(.+?)(?:,\s*([^,]*\d[^,]*|noon[^,]*))?(,\s*cancell?ed\.?)?\s*$/i);
      if (m) {
        const act = actFor(m[1].trim());
        if (act?.show) {
          for (const d of dates) {
            if (m[3]) push({ facility: f.code, action: 'cancel', date: d, activity: m[1].trim(), ...(m[2] ? { time: m[2].trim() } : {}), dateQuote: dateLine, quote, suggested: true });
            else if (noHead && m[2]) {
              // Not in the tables: it can only be an added session. In the tables: could be a cancellation, so don't guess.
              let t; try { t = parseRange(m[2].replace(NOTE, '')); } catch { continue; }
              const listed = f.sessions.some(s => s.date === d && s.kind === act.kind && s.start === t.start && !s.src.table.startsWith('notice'));
              if (listed) console.log(`${f.code} ${d}: notice lists "${line}", which is already in the tables, without saying if it's added or cancelled; tables kept, notice shown on the web page`);
              else push({ facility: f.code, action: 'add', date: d, activity: m[1].trim(), time: m[2].trim(), dateQuote: dateLine, quote, suggested: true });
            }
            else if (adding && m[2]) push({ facility: f.code, action: 'add', date: d, activity: m[1].trim(), time: m[2].trim(), dateQuote: dateLine, quote, suggested: true });
          }
        }
      }
      prev = line;
    }
  }
}
fs.writeFileSync(path.join(ROOT, 'out', 'suggested-overrides.json'), JSON.stringify({ snapshot: snapDate, overrides: suggested, stale }, null, 1));

// ---- history + diff against the previous snapshot (only dates from this snapshot onward matter)
const HIST = path.join(ROOT, 'data', 'history'); fs.mkdirSync(HIST, { recursive: true });
const histLines = f => `{"code":"${f.code}","coverage":${JSON.stringify(f.coverage.map(({ kind, to, table }) => ({ kind, to, table })))},"notices":${JSON.stringify(f.notices)},\n"sessions":[\n${
  f.sessions.filter(s => s.date >= snapDate && s.date <= addDays(snapDate, 62)).map(({ date, kind, label, start, end, free }) => JSON.stringify({ date, kind, label, start, end, ...(free ? { free } : {}) })).join(',\n')}\n]}`;
fs.writeFileSync(path.join(HIST, snapDate + '.json'), `{"snapshot":"${snapDate}","source":${JSON.stringify(source)},\n"facilities":[\n${facilities.map(histLines).join(',\n')}\n]}\n`);
const prevFile = fs.readdirSync(HIST).filter(x => x.endsWith('.json') && x < snapDate + '.json').sort().at(-1);
let changes = null;
if (prevFile) {
  const prevData = JSON.parse(fs.readFileSync(path.join(HIST, prevFile), 'utf8'));
  const keyOf = (f, x) => `${x.date} ${f.code} ${x.kind} ${x.label} ${x.start}-${x.end}${x.free ? ' free' : ''}`;
  const show = (code, x) => `${weekdayOf(x.date).slice(0, 3)} ${x.date} · ${code} · ${x.label} ${fmtMin2(x.start)}–${fmtMin2(x.end)}${x.free ? ' ★' : ''}`;
  const index = d => new Map(d.facilities.flatMap(f => f.sessions.filter(x => x.date >= snapDate && x.date <= addDays(snapDate, 62)).map(x => [keyOf(f, x), show(f.code, x)])));
  const was = index(prevData), after = index({ facilities });
  const covKey = d => new Set(d.facilities.flatMap(f => f.coverage.filter(c => c.to >= snapDate && !c.table.startsWith('notice')).map(c => `${f.code} ${c.kind}: "${c.table}"`)));
  const cb = covKey(prevData), ca = covKey({ facilities });
  const noticesKey = d => new Set(d.facilities.flatMap(f => (f.notices || []).map(n => `${f.code}: ${n}`)));
  const nb = noticesKey(prevData), na2 = noticesKey({ facilities });
  changes = { since: prevFile.replace('.json', ''),
    added: [...after].filter(([k]) => !was.has(k)).map(([, v]) => v).sort(),
    removed: [...was].filter(([k]) => !after.has(k)).map(([, v]) => v).sort(),
    newTables: [...ca].filter(k => !cb.has(k)), goneTables: [...cb].filter(k => !ca.has(k)),
    newNotices: [...na2].filter(k => !nb.has(k)), goneNotices: [...nb].filter(k => !na2.has(k)) };
  let cm = `# Changes since ${changes.since} (for dates from ${snapDate})\n\n`;
  for (const [t, l] of [['Sessions added', changes.added], ['Sessions removed', changes.removed], ['Schedule tables newly posted', changes.newTables],
    ['Schedule tables no longer on the page', changes.goneTables], ['New notices', changes.newNotices], ['Notices removed', changes.goneNotices]])
    cm += `## ${t} (${l.length})\n${l.map(x => '- ' + x).join('\n') || '- none'}\n\n`;
  fs.writeFileSync(path.join(ROOT, 'out', 'changes.md'), cm);
}

// ---- audit report: every session with the exact source cell
const fmtMin = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
let md = `# Audit: ${snapDate}\n\nEvery session on the sheet, with the table cell it came from.\n\n`;
if (warnings.length) md += `## Suspicious times (shown on the sheet with ?)\n${warnings.map(p => '- ' + p).join('\n')}\n\n`;
if (allProblems.length) md += `## PROBLEMS (these places keep their last good schedule)\n${allProblems.map(p => '- ' + p).join('\n')}\n\n`;
if (pending.size) md += `## Activity names no rule covers (shown under "Other"; add a rule or a correction)\n${[...pending.values()].map(e => `- "${e.name}" (${e.kind}) at ${[...e.where].join(', ')}, e.g. ${e.example}`).join('\n')}\n\n`;
for (const f of facilities) {
  md += `## ${f.code} — ${f.name}\nSource: ${f.snapshot.finalUrl || f.snapshot.url}\nSaved: ${f.snapshot.savedAt} · file ${f.snapshot.dir}/${f.snapshot.file} · sha256 ${f.snapshot.sha256.slice(0, 12)}…\n\n`;
  if (f.notices.length) md += `Notices on the page outside the tables (applied only via config/overrides.json):\n${f.notices.map(n => '- ' + n).join('\n')}\n${f.overrides.length ? `Applied overrides:\n${f.overrides.map(o => `- ${o.action} ${o.date} ${o.activity || o.kind} ${o.time || ''} ← "${o.quote}"`).join('\n')}\n` : ''}\n`;
  md += `Coverage:\n${f.coverage.map(c => `- ${c.kind} ${c.from} → ${c.to} from "${c.table}"${c.closedDates.length ? ` (closed ${c.closedDates.join(', ')})` : ''}`).join('\n')}\n\n`;
  md += `| Date | Day | Type | Time | Free | Source table | Row | Column | Cell text |\n|---|---|---|---|---|---|---|---|---|\n`;
  for (const s of [...f.sessions].sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start))
    md += `| ${s.date} | ${weekdayOf(s.date).slice(0, 3)} | ${s.type} | ${fmtMin(s.start)}–${fmtMin(s.end)} | ${s.free ? '★' : ''} | ${s.src.table} | ${s.src.row} | ${s.src.col} | ${s.src.cell} |\n`;
  md += '\n';
}
md += `## Activities skipped (your "no", or clearly not swim/skate)\n${[...skipped.values()].map(e => `- "${e.name}" at ${[...e.where].join(', ')}`).join('\n')}\n`;
fs.writeFileSync(path.join(ROOT, 'out', 'audit.md'), md);
let na = `# Activity names found on ${snapDate}\n\n`;
na += `## No rule covers these: shown under "Other" (add a rule to scripts/classify.mjs or a correction to config/activities.json)\n${pending.size ? [...pending.values()].map(e => `- **${e.name}** — ${e.kind}, at ${[...e.where].join(', ')}; e.g. "${e.example}"${e.variants.size > 1 ? `; written as: ${[...e.variants].map(v => '"' + v + '"').join(', ')}` : ''}`).join('\n') : '- none'}\n\n`;
na += `## Skipped as not swimming/skating (tell me if any should count)\n${[...skipped.values()].filter(e => !actFor(e.name)).map(e => `- ${e.name} (${[...e.where].join(', ')})`).join('\n') || '- none'}\n`;
fs.writeFileSync(path.join(ROOT, 'out', 'new-activities.md'), na);

const gh = process.env.GITHUB_ACTIONS ? '::warning::' : '';
const n = facilities.reduce((a, f) => a + f.sessions.length, 0);
console.log(`${facilities.length} facilities, ${n} dated sessions -> data/sessions.json, out/audit.md`);
if (suggested.length) console.log(`\n${suggested.length} SUGGESTED overrides from notices on the pages (not applied; review out/suggested-overrides.json, then \`npm run accept\`):\n  ` +
  suggested.map(o => `${o.facility} ${o.action} ${o.date} ${o.activity || o.kind}${o.time ? ' ' + o.time : ''}  ← "${o.quote}"`).join('\n  '));
else console.log('\nNotices outside tables: all already handled in config/overrides.json (or not about swim/skate).');
if (stale.length) console.log(`\n${stale.length} overrides no longer apply: their notice isn't on the City's page any more (\`npm run accept\` removes them):\n  ` +
  stale.map(o => `${o.facility} ${o.action} ${o.date} ${o.activity || o.kind}  ← "${o.quote}"`).join('\n  '));
if (changes) { const c = changes;
  console.log(`\nChanges since ${c.since}: +${c.added.length} / -${c.removed.length} sessions, ${c.newTables.length} new tables, ${c.newNotices.length} new notices (see out/changes.md)`); }
if (pending.size) console.log(`\n${gh}${pending.size} activity names no rule covers, shown under "Other" (see out/new-activities.md): ` + [...pending.values()].map(e => `${e.name} (${[...e.where].join(', ')})`).join(', '));
if (unapplied.length) console.log(`\n${unapplied.length} cancellations not matched to a session:\n  ` + unapplied.join('\n  '));
if (warnings.length) console.log(`\n${warnings.length} SUSPICIOUS times (printed with ?):\n  ` + warnings.join('\n  '));
const broken = facilities.filter(f => f.old && allProblems.some(p => p.startsWith(f.code + ' ')));
if (allProblems.length) console.error(`\n${gh}${allProblems.length} PROBLEMS at ${broken.map(f => f.short).join(', ')}, which keep their last good schedule: ` + allProblems.slice(0, 20).join(' | '));
if (broken.length > facilities.length / 3) { console.error('Too many places have problems: has the format changed?'); process.exitCode = 1; }
