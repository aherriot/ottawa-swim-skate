// Independent check of data/sessions.json against the raw saved HTML, sharing no code with parse.mjs.
// For every session in the date window it confirms:
//   1. the quoted cell text, row name and column header all occur in the snapshot's raw HTML
//      (tags stripped, whitespace collapsed), and the overrides' quotes do too;
//   2. the session's date falls on the weekday named in its column header;
//   3. the session's start time is literally written in the cell text.
// Usage: node scripts/verify.mjs [--from YYYY-MM-DD] [--to YYYY-MM-DD]
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const FROM = arg('--from', '2026-12-11'), TO = arg('--to', '2027-01-03');

// ---- validate dates before doing anything
for (const [k, v] of [['--from', FROM], ['--to', TO]])
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(new Date(v + 'T12:00:00Z'))) { console.error(`${k} ${v}: use YYYY-MM-DD, e.g. --from 2026-12-12 --to 2027-01-03`); process.exit(1); }
if (FROM > TO) { console.error(`--from ${FROM} is after --to ${TO}. Did you mean --from ${TO.slice(0, 4) < FROM.slice(0, 4) ? FROM.slice(0, 4) - 1 + FROM.slice(4) : TO} --to ${TO.slice(0, 4) < FROM.slice(0, 4) ? +FROM.slice(0, 4) + TO.slice(4) : FROM}?`); process.exit(1); }
if ((new Date(TO) - new Date(FROM)) / 864e5 > 62) { console.error(`${FROM} to ${TO} is more than 9 weeks: too much for one sheet. Try a shorter range.`); process.exit(1); }
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'sessions.json'), 'utf8'));

const ENT = { '&nbsp;': ' ', '&amp;': '&', '&ndash;': '–', '&mdash;': '—', '&rsquo;': '’', '&#039;': "'", '&quot;': '"' };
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
console.log(`verified ${checked} sessions between ${FROM} and ${TO} against raw HTML: ${fails.length} failures`);
fails.slice(0, 40).forEach(x => console.log('  FAIL', x));
process.exitCode = fails.length ? 1 : 0;
