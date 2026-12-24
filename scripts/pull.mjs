// Get the City's drop-in schedules from the ottrec dataset (https://data.ottrec.ca) and save them as a
// dated snapshot in the same layout as scripts/fetch.mjs, so parse/verify treat both sources alike.
//   snapshots/<date>/<slug>.html     tables and notices rebuilt from ottrec's raw text (NOT the City's own page)
//   snapshots/<date>/_ottrec.json    the ottrec rows used, incl. ottrec's own parsed dates/times (verify compares them)
//   snapshots/<date>/_manifest.json  as fetch.mjs writes, plus _source (ETag, attribution, errors)
// Downloads only if the dataset changed (ETag). <date> is the day ottrec read the City's site, so if ottrec
// stops updating, the schedules correctly show as getting old.
// Usage: node scripts/pull.mjs [--file saved.json --today YYYY-MM-DD]   (--file: for testing)
// A facility that appears in the data with swimming or skating and isn't in config/facilities.json is added to it.
// A facility ottrec couldn't read keeps its last saved schedule (_manifest.json "carried" says why) and the rest go ahead.
// Exit codes: 0 saved or nothing newer, 3 couldn't get usable data (the last snapshot is left alone).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { classify } from './classify.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const URL_ = 'https://data.ottrec.ca/export/latest.json';
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const fail = msg => { console.error(`ottrec: ${msg}`); process.exit(3); };
const today = arg('--today') || new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const snapRoot = path.join(ROOT, 'snapshots');
const lastDate = fs.readdirSync(snapRoot).filter(d => fs.existsSync(path.join(snapRoot, d, '_manifest.json'))).sort().at(-1);
const last = lastDate ? JSON.parse(fs.readFileSync(path.join(snapRoot, lastDate, '_manifest.json'), 'utf8')) : {};

async function download() {
  const headers = { 'User-Agent': 'drop-in-schedule-updater/1.0', ...(last._source?.etag ? { 'If-None-Match': last._source.etag } : {}) };
  for (let n = 1; ; n++) {
    try {
      const r = await fetch(URL_, { headers, signal: AbortSignal.timeout(60000) });
      if (r.status === 304) return null;
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return { data: await r.json(), etag: r.headers.get('etag') };
    } catch (e) {
      if (n === 3) fail(`couldn't download ${URL_}: ${e.message}`);
      await new Promise(ok => setTimeout(ok, n * 5000));
    }
  }
}
const got = arg('--file') ? { data: JSON.parse(fs.readFileSync(arg('--file'), 'utf8')), etag: null } : await download();
if (!got) { console.log(`ottrec: no change since the ${lastDate} snapshot`); process.exit(0); }
const { data, etag } = got;
for (const k of ['facility', 'activity', 'html', 'attribution', 'error']) if (!Array.isArray(data[k])) fail(`"${k}" list missing: has the format changed?`);
if (!data.attribution.length) fail('no attribution text, which has to be shown with the data');

const cfgFile = path.join(ROOT, 'config', 'facilities.json');
const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
const slugOf = u => new URL(u).pathname.split('/').filter(Boolean).at(-1);
const warn = msg => console.log(`${process.env.GITHUB_ACTIONS ? '::warning::' : 'WARNING '}${msg}`);

// ---- facilities we don't have yet
const wanted = new Set(data.activity.filter(a => classify(a.rawActivity)?.types).map(a => a.facilityUrl));
const added = data.facility.filter(x => wanted.has(x.url) && !cfg.facilities.some(f => slugOf(f.url) === slugOf(x.url)));
for (const x of added) {
  const words = x.name.normalize('NFD').replace(/[^A-Za-z ]/g, '').toUpperCase().split(/\s+/).filter(Boolean), used = new Set(cfg.facilities.map(f => f.code));
  let code = (words.map(w => w[0]).join('') + words[0].slice(1)).slice(0, 3); for (let i = 2; used.has(code); i++) code = code.slice(0, 2) + i;
  cfg.facilities.push({ code, name: x.name.replace(/ - /g, ' – '), short: x.name.replace(/ (recreation|community|sports|leisure) (complex|centre)\b.*| and arena$/i, ''), sector: x.sector, area: x.region,
    address: x.address.replace(/,? Ottawa ON /, ', ').replace(/, Canada$/, ''), url: x.url });
  warn(`new place: ${x.name} (${x.sector}, ${x.region}) added to config/facilities.json as ${code}; check its short name`);
}

const DAY = 864e5, newest = data.facility.map(f => f.scrapedAt).filter(Boolean).sort().at(-1);
if (!/^\d{4}-\d{2}-\d{2}$/.test(newest || '')) fail('no scrape date: has the format changed?');
const lastRows = lastDate && fs.existsSync(path.join(snapRoot, lastDate, '_ottrec.json')) ? JSON.parse(fs.readFileSync(path.join(snapRoot, lastDate, '_ottrec.json'), 'utf8')) : {};
const wantedCfg = cfg.facilities.filter(f => !f.exclude), mine = [], carried = [];
for (const f of wantedCfg) {
  const slug = slugOf(f.url), fac = data.facility.find(x => slugOf(x.url) === slug);
  const rows = fac ? data.activity.filter(a => a.facilityUrl === fac.url) : [], errors = fac ? data.error.filter(e => e.facilityUrl === fac.url).map(e => e.error) : [];
  const why = !fac ? 'not in the data (has its address on ottawa.ca changed?)' : !fac.scrapedAt || new Date(newest) - new Date(fac.scrapedAt) > 2 * DAY ? `last read ${fac.scrapedAt}, others ${newest}`
    : !rows.length && errors.length ? `no schedules, only errors: ${errors.join('; ')}` : null;
  if (!why) { errors.forEach(e => warn(`ottrec reports a problem on ${f.name}: ${e}`)); mine.push({ f, fac, rows, errors }); continue; }
  const file = lastDate && path.join(snapRoot, lastDate, slug + '.html');
  if (file && last[slug] && fs.existsSync(file)) {   // read now: the folder is rewritten below if it's the same day
    warn(`${f.name}: ${why}. Keeping its schedule from ${last[slug].scrapedAt || lastDate}`);
    carried.push({ f, slug, html: fs.readFileSync(file, 'utf8'), rows: lastRows[f.code] || [], entry: { ...last[slug], carried: why } });
  } else warn(`${f.name}: ${why}, and there's no earlier schedule to keep. Left out for now`);
}
if (mine.length < wantedCfg.length * 2 / 3) fail(`only ${mine.length} of ${wantedCfg.length} facilities are usable`);
if (!mine.some(m => m.rows.length)) fail('no schedules at all for your facilities');
const snap = newest > today ? today : newest;   // scrape dates are in UTC, so late evening reads as tomorrow
if (lastDate && (snap < lastDate || (snap === lastDate && !last._source))) {
  console.log(`ottrec: data is from ${snap}; keeping the ${lastDate} snapshot`); process.exit(0);
}

if (added.length) fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 1));

// ---- rebuild each facility's page
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const htmlOf = id => (data.html.find(h => h.id === id)?.html || '').replace(/<(script|style|iframe)[\s\S]*?<\/\1>/gi, '').trim();
const WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const isDate = d => /^\d{4}-/.test(d || '');
const group = (list, key) => list.reduce((m, x) => { const k = key(x); m.has(k) ? m.get(k).push(x) : m.set(k, [x]); return m; }, new Map());
function table(rows) {
  // ottrec only lists filled cells. Put the empty columns back, since an empty holiday date still replaces the weekly schedule.
  const cols = new Map(rows.map(r => [r.weekday || r.rawDay, r.rawDay]));
  const { startDate, endDate } = rows[0];
  if (startDate && endDate && rows.every(r => isDate(r.weekday)) && new Date(endDate) - new Date(startDate) < 31 * DAY) {
    for (let t = +new Date(startDate); t <= +new Date(endDate); t += DAY) { const d = new Date(t), k = d.toISOString().slice(0, 10);
      if (!cols.has(k)) cols.set(k, d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })); }
  } else if (rows.every(r => WEEK.some(w => w.toLowerCase() === r.weekday))) for (const w of WEEK) if (!cols.has(w.toLowerCase())) cols.set(w.toLowerCase(), w);
  const order = k => { const w = WEEK.findIndex(x => x.toLowerCase() === k); return w < 0 ? k : String(w); };
  const keys = [...cols.keys()].sort((a, b) => order(a).localeCompare(order(b)));
  return `<table><caption>${esc(rows[0].rawSchedule)}</caption>\n<tr><th></th>${keys.map(k => `<th>${esc(cols.get(k))}</th>`).join('')}</tr>\n` +
    [...group(rows, r => r.rawActivity)].map(([name, rs]) => `<tr><th>${esc(name)}</th>${keys.map(k =>
      `<td>${esc(rs.filter(r => (r.weekday || r.rawDay) === k).map(r => r.rawTime).join(', '))}</td>`).join('')}</tr>`).join('\n') + '\n</table>';
}
const dir = path.join(snapRoot, snap), rel = path.relative(ROOT, dir);
// Updates run several times a day into the same folder. Set aside the pages the current data was built from (in prev/),
// so that if a new one turns out unreadable, parse.mjs can keep the earlier schedule with the page that proves it.
const readJson = p => fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : null;
const inUse = (readJson(path.join(ROOT, 'data', 'sessions.json'))?.facilities || []).filter(f => (f.snapshot.dir === rel || f.snapshot.dir === rel + '/prev') && fs.existsSync(path.join(ROOT, f.snapshot.dir, f.snapshot.file)))
  .map(f => ({ code: f.code, file: f.snapshot.file, html: fs.readFileSync(path.join(ROOT, f.snapshot.dir, f.snapshot.file), 'utf8'), rows: readJson(path.join(ROOT, f.snapshot.dir, '_ottrec.json'))?.[f.code] || [] }));
fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true });
if (inUse.length) { fs.mkdirSync(path.join(dir, 'prev'));
  for (const x of inUse) fs.writeFileSync(path.join(dir, 'prev', x.file), x.html);
  fs.writeFileSync(path.join(dir, 'prev', '_ottrec.json'), '{\n' + inUse.map(x => `${JSON.stringify(x.code)}: [\n${x.rows.map(r => JSON.stringify(r)).join(',\n')}\n]`).join(',\n') + '\n}\n'); }
const manifest = { _source: { name: 'ottrec', url: URL_, etag, attribution: data.attribution.map(a => a.text), errors: mine.flatMap(m => m.errors.map(e => `${m.f.code}: ${e}`)) } };
for (const { f, fac, rows } of mine) {
  const slug = slugOf(f.url);
  // "City notice" is our stand-in: ottrec leaves out the heading the City put above this part of the page
  const facility = [fac.specialHoursHtmlId, fac.notificationsHtmlId].map(htmlOf).filter(Boolean).map(h => `<section><h2>City notice</h2>\n${h}\n</section>\n`).join('');
  const groups = [...group(rows, r => r.rawScheduleGroup)].map(([g, rs]) => `<section><h2>${esc(g)}</h2>\n` +
    [...new Set(rs.map(r => htmlOf(r.exceptionsHtmlId)))].filter(Boolean).map(h => `<h3>Schedule changes</h3>\n${h}\n`).join('') +
    [...group(rs, r => r.rawSchedule).values()].map(table).join('\n') + '\n</section>\n').join('');
  const html = `<!DOCTYPE html>\n<!-- Rebuilt by scripts/pull.mjs from ${URL_}. Not the City's own page: ${esc(f.url)} -->\n` +
    `<html lang="en"><head><meta charset="utf-8"><title>${esc(f.name)}</title></head><body><main>\n<h1>${esc(fac.name)}</h1>\n${facility}${groups}</main></body></html>\n`;
  fs.writeFileSync(path.join(dir, slug + '.html'), html);
  manifest[slug] = { url: f.url, scrapedAt: fac.scrapedAt, savedAt: new Date().toISOString(), sha256: crypto.createHash('sha256').update(html).digest('hex') };
}
for (const c of carried) { fs.writeFileSync(path.join(dir, c.slug + '.html'), c.html); manifest[c.slug] = c.entry; }
const keep = ({ rawSchedule, rawActivity, rawDay, rawTime, startDate, endDate, weekday, startTime, endTime, reservationRequired, reservationLinks }) => ({ rawSchedule, rawActivity, rawDay, rawTime, startDate, endDate, weekday, startTime, endTime,
  ...(reservationRequired ? { resv: true, links: reservationLinks || [] } : {}) });
fs.writeFileSync(path.join(dir, '_ottrec.json'), '{\n' + [...mine, ...carried].map(m => `${JSON.stringify(m.f.code)}: [\n${m.rows.map(r => JSON.stringify(keep(r))).join(',\n')}\n]`).join(',\n') + '\n}\n');
fs.writeFileSync(path.join(dir, '_manifest.json'), JSON.stringify(manifest, null, 1));
console.log(`ottrec: saved ${mine.length} facilities${carried.length ? ` and kept ${carried.length} from before` : ''} (${mine.reduce((n, m) => n + m.rows.length, 0)} table entries) to snapshots/${snap}`);
