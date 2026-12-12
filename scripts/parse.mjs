// Parse saved facility snapshots into dated swim/skate sessions, with a pointer from
// every session back to the exact table cell it came from.
// Usage: node scripts/parse.mjs [snapshots/YYYY-MM-DD]   (default: newest snapshot folder)
// Writes data/sessions.json and out/audit.md (every session, its source cell text).
// Fails loudly on anything it doesn't understand instead of guessing.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const snapRoot = path.join(ROOT, 'snapshots');
const dir = path.resolve(process.argv[2] || path.join(snapRoot, fs.readdirSync(snapRoot).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().at(-1)));
const snapDate = path.basename(dir);
const manifest = JSON.parse(fs.readFileSync(path.join(dir, '_manifest.json'), 'utf8'));
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'facilities.json'), 'utf8'));

// ---- activity names: every decision lives in config/activities.json (exact City wording, case-insensitive).
// Names not in that file are NOT shown; they're listed in out/new-activities.md for you to decide.
// DRYLAND only skips names that clearly aren't swimming or skating (fitness classes, gym sports);
// even those are listed at the bottom of the audit so nothing disappears silently.
const ACT = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'activities.json'), 'utf8'));
// Names are compared after normalising: reservation notes removed (kept separately), case, dashes, spacing.
const RESV = /\*?\s*reservations?\s+(not\s+)?required\.?\s*$/i;
const canon = name => name.replace(RESV, '').toLowerCase().replace(/[–—]/g, '-').replace(/\s*-\s*/g, ' - ')
  .replace(/pick[\s-]*up/g, 'pick-up').replace(/(\d+)\s*\+/g, '$1+').replace(/\s+/g, ' ').trim();
const reserve = name => { const m = name.match(RESV); return m ? (m[1] ? 'not required' : 'required') : null; };
const actFor = name => Object.entries(ACT).find(([k]) => !k.startsWith('_') && canon(k) === canon(name))?.[1];
const DRYLAND = /weight|cardio|pilates|qigong|step and|strength|tai chi|yoga|zumba(?!.*aqua)|fitness|pickleball|badminton|basketball|volleyball|soccer|squash|racquetball|rock ?wall|bootcamp|spin|stretch|walking|dance|table tennis|gym|hiit|trx|cycling|core conditioning|chair exercise|drums alive|groove method|^tmc$|20-20-20|kinderplay/i;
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

const problems = [], warnings = [], pending = new Map(), skipped = new Map(), facilities = [];
const OVR_PATH = path.join(ROOT, 'config', 'overrides.json');
const OVR = fs.existsSync(OVR_PATH) ? JSON.parse(fs.readFileSync(OVR_PATH, 'utf8')).overrides : [];
const pendingNote = (name, code, ex) => { const k = canon(name); const e = pending.get(k) || { name, kind: guessKind(name, ''), where: new Set(), example: ex, variants: new Set([name]) }; e.where.add(code); pending.set(k, e); };
for (const f of cfg.facilities.filter(f => !f.exclude)) {
  const slug = new URL(f.url).pathname.split('/').filter(Boolean).at(-1);
  const m = manifest[slug];
  if (!m) { problems.push(`${f.code}: no snapshot saved in ${dir}`); continue; }
  await page.goto('file://' + path.join(dir, slug + '.html'));
  const pageText = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' '));
  const notices = await page.evaluate(() => {
    const main = (document.querySelector('main') || document.body).cloneNode(true);
    main.querySelectorAll('table, nav, header, footer, script, style').forEach(e => e.remove());
    document.body.appendChild(main); const lines = main.innerText.split('\n').map(l => l.trim()).filter(Boolean); main.remove();
    const DATE = /(monday|tuesday|wednesday|thursday|friday|saturday|sunday),? (january|february|march|april|may|june|july|august|september|october|november|december) \d{1,2}/i;
    const out = new Set();
    const HEAD = /schedule changes?|added|cancellations?|winter break hours|holiday hours|closures?/i;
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

  const sessions = [], coverage = [];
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
      const r = t.caption.match(/(\w+)\s+(\d{1,2})(?:,\s*\d{4})?\s+to\s+(?:(\w+)\s+)?(\d{1,2})(?:,\s*\d{4})?\s*$/i);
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
      const gk = guessKind(name, t.caption); if ((gk === 'pool' || gk === 'rink') && !DRYLAND.test(name) && act?.show !== false) kinds.add(gk);
      const note = (map, extra) => { const k = canon(name); const e = map.get(k) || { name: name.replace(RESV, '').trim(), kind: guessKind(name, t.caption), where: new Set(), example: '', variants: new Set() };
        e.where.add(f.code); e.variants.add(name); if (!e.example) e.example = row.slice(1).find(c => c && !/^n\/?a$/i.test(c)) || ''; map.set(k, e); };
      if (!act) { (DRYLAND.test(name) ? note(skipped) : note(pending)); return; }
      if (!act.show) { note(skipped); return; }
      const ty = [null, act.kind, name];
      kinds.add(ty[1]);
      row.slice(1).forEach((cell, ci) => {
        if (!cell || /^n\/?a$/i.test(cell)) return;
        const free = /play free/i.test(cell);
        const note = cell.replace(/play free/ig, '').trim();
        for (const piece of note.split(/\s*,\s*/).filter(Boolean)) {
          let tr; try { tr = parseRange(piece); } catch (e) { problems.push(`${f.code} "${t.caption}" ${name} / ${head[ci + 1]}: ${e.message}`); continue; }
          // plausibility: flag (never silently fix) times that look like typos on the City's page
          const suspect = tr.start < 360 || tr.start >= 1320 ? `City lists "${piece}"; looks like a typo, so call to confirm` : null;
          if (suspect) warnings.push(`${f.code} ${name} / ${head[ci + 1]}: ${suspect}`);
          for (const date of cols[ci]) sessions.push({ date, kind: ty[1], type: canon(name), reserve: reserve(name), label: act.label || name, style: act.style || 'other', ...tr, free, suspect,
            src: { table: t.caption, row: name, col: head[ci + 1], cell } });
        }
      });
    });
    const allDates = cols.flat().sort();
    // No "closed" inferred from empty columns: an empty day may just mean no skating. Closures come only from quoted notices.
    for (const k of kinds) coverage.push({ kind: k, from: allDates[0], to: allDates.at(-1), table: t.caption, dated: isDated, span: allDates.length, closedDates: [] });
  });

  // Tables listing specific dates (holiday schedules) replace the weekly tables on those dates.
  // Otherwise every table covering the date counts (e.g. separate "skating" and "ice sports" tables).
  const datedCover = (kind, date) => coverage.some(c => c.dated && c.kind === kind && c.from <= date && date <= c.to);
  const isDatedTable = cap => coverage.some(c => c.table === cap && c.dated);
  const kept = sessions.filter(s => !datedCover(s.kind, s.date) || isDatedTable(s.src.table));

  // Notices outside the tables are applied only through config/overrides.json, and only if the
  // override's quotes appear word-for-word in this snapshot.
  const norm = x => x.replace(/\s+/g, ' ').toLowerCase();
  const used = [];
  for (const o of OVR.filter(o => o.facility === f.code)) {
    const missing = [o.dateQuote, o.quote].filter(q => !norm(pageText).includes(norm(q)));
    if (missing.length) { problems.push(`${f.code} override ${o.date} ${o.activity}: quote not found in snapshot: "${missing.join('", "')}" (notice changed or gone? re-check)`); continue; }
    // The quoted date text must actually cover o.date: "Monday, December 21", "Thursday, December 24 to Saturday, December 26",
    // "Thursday, December 31 and Friday, January 1", "until Sunday, December 13". Weekday names are checked too.
    const ds = [...o.dateQuote.matchAll(/(monday|tuesday|wednesday|thursday|friday|saturday|sunday),?\s+(\w+)\s+(\d{1,2})/gi)].map(x => {
      const iso = mdToIso(x[2], x[3]); if (weekdayOf(iso) !== x[1].toLowerCase()) problems.push(`${f.code} override: "${x[0]}" but ${iso} is a ${weekdayOf(iso)}`); return iso; });
    const covers = /until/i.test(o.dateQuote) ? (snapDate <= o.date && o.date <= ds[0])
      : / to /i.test(o.dateQuote) && ds.length === 2 ? (ds[0] <= o.date && o.date <= ds[1]) : ds.includes(o.date);
    if (!ds.length || !covers) { problems.push(`${f.code} override: "${o.dateQuote}" doesn't cover ${o.date}`); continue; }
    const act = o.activity && actFor(o.activity);
    let tr = {}; if (o.time) try { tr = parseRange(o.time); } catch (e) { problems.push(`${f.code} override ${o.date}: ${e.message}`); continue; }
    if (o.action === 'add') {
      if (!act) { pendingNote(o.activity, f.code, o.time); continue; }
      if (!act.show) continue;
      kept.push({ date: o.date, kind: act.kind, type: canon(o.activity), reserve: null, label: act.label || o.activity, style: act.style || 'other', ...tr,
        free: !!o.free, src: { table: 'notice on page (not in a table)', row: o.activity, col: o.dateQuote, cell: o.quote } });
      if (!coverage.some(c => c.kind === act.kind && c.from <= o.date && o.date <= c.to)) coverage.push({ kind: act.kind, from: o.date, to: o.date, table: 'notice: ' + o.quote, span: 1, closedDates: [], partial: true });
    } else if (o.action === 'cancel-all') {
      const kinds = o.kind === 'all' ? ['pool', 'rink'] : [o.kind];
      for (let i = kept.length - 1; i >= 0; i--) if (kept[i].date === o.date && kinds.includes(kept[i].kind)) kept.splice(i, 1);
      for (const k of kinds) if (coverage.some(c => c.kind === k)) coverage.push({ kind: k, from: o.date, to: o.date, table: 'notice: ' + o.quote, dated: true, span: 1, closedDates: [o.date], note: o.note });
    } else if (o.action === 'cancel') {
      const hit = s => s.date === o.date && s.type === canon(o.activity) && (!o.time || s.start === tr.start);
      if (!kept.some(hit)) { if (act?.show) problems.push(`${f.code} override cancel ${o.date} ${o.activity} ${o.time || ''}: no such session in the tables`); }
      else for (let i = kept.length - 1; i >= 0; i--) if (hit(kept[i])) kept.splice(i, 1);
    }
    used.push(o);
  }
  facilities.push({ ...f, snapshot: { dir: path.relative(ROOT, dir), file: slug + '.html', ...m }, coverage, notices, overrides: used, sessions: kept });
}
await browser.close();

fs.mkdirSync(path.join(ROOT, 'out'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'data', 'sessions.json'), JSON.stringify({ snapshot: snapDate, facilities }, null, 1));

// ---- audit report: every session with the exact source cell
const fmtMin = m => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
let md = `# Audit: ${snapDate}\n\nEvery session on the sheet, with the table cell it came from.\n\n`;
if (warnings.length) md += `## Suspicious times (shown on the sheet with ?)\n${warnings.map(p => '- ' + p).join('\n')}\n\n`;
if (problems.length) md += `## PROBLEMS (fix before trusting the sheet)\n${problems.map(p => '- ' + p).join('\n')}\n\n`;
if (pending.size) md += `## NEW activity names awaiting your decision (not on the sheet)\n${[...pending.values()].map(e => `- "${e.name}" (${e.kind}) at ${[...e.where].join(', ')}, e.g. ${e.example}`).join('\n')}\n\n`;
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
na += `## New: decide yes/no (add to config/activities.json)\n${pending.size ? [...pending.values()].map(e => `- **${e.name}** — ${e.kind}, at ${[...e.where].join(', ')}; e.g. "${e.example}"${e.variants.size > 1 ? `; written as: ${[...e.variants].map(v => '"' + v + '"').join(', ')}` : ''}`).join('\n') : '- none'}\n\n`;
na += `## Already decided\n${Object.entries(ACT).filter(([k]) => !k.startsWith('_')).map(([k, v]) => `- ${v.show ? 'SHOW' : 'hide'}: ${k} (${v.decided || ''})`).join('\n')}\n\n`;
na += `## Skipped as not swimming/skating (tell me if any should count)\n${[...skipped.values()].filter(e => !actFor(e.name)).map(e => `- ${e.name} (${[...e.where].join(', ')})`).join('\n') || '- none'}\n`;
fs.writeFileSync(path.join(ROOT, 'out', 'new-activities.md'), na);

const n = facilities.reduce((a, f) => a + f.sessions.length, 0);
console.log(`${facilities.length} facilities, ${n} dated sessions -> data/sessions.json, out/audit.md`);
const allNotices = facilities.flatMap(f => f.notices.map(n => `${f.code}: ${n}`));
if (allNotices.length) console.log(`\n${allNotices.length} notices outside tables (check each is handled in config/overrides.json):\n  ` + allNotices.join('\n  '));
if (pending.size) console.log(`\n${pending.size} NEW activity names need a yes/no (see out/new-activities.md):\n  ` + [...pending.values()].map(e => `${e.name} (${[...e.where].join(', ')})`).join('\n  '));
if (warnings.length) console.log(`\n${warnings.length} SUSPICIOUS times (printed with ?):\n  ` + warnings.join('\n  '));
if (problems.length) { console.error(`\n${problems.length} PROBLEMS:\n  ` + problems.join('\n  ')); process.exitCode = 1; }
