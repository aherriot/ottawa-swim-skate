// What can actually be reserved. A "Reserve a spot" button on a facility page covers the whole building, often only its gym or
// fitness classes, so the button alone doesn't mean a swim or skate takes reservations. This reads each booking page's own list of
// activities into data/booking.json; parse.mjs and verify.mjs use offered() to label only what is on that list.
// A page that can't be read keeps its last list. Never stops the update. Usage: node scripts/booking.mjs
import fs from 'node:fs';
import path from 'node:path';
import { classify } from './classify.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), FILE = path.join(ROOT, 'data', 'booking.json');
const readJson = p => fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {};
const pages = readJson(FILE);

const actOf = c => /stick/i.test(c.label) ? 'stick' : /speed/i.test(c.label) ? 'speed' : c.types[0];
const from = n => n.match(/(\d+)\s*\+/)?.[1];
// Is this activity on that booking page? Same activity, and for the same people: "Hockey 50+" doesn't cover "Hockey 18+".
export function offered(url, name) {
  const s = classify(name); if (!s?.types) return false;
  return (pages[url] || []).some(o => { const c = classify(o);
    return c?.types && c.kind === s.kind && actOf(c) === actOf(s) && c.women === s.women && s.ages.every(a => c.ages.includes(a)) && !(from(o) && from(name) && from(o) !== from(name)); });
}

const text = h => h.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
  .replace(/&amp;/g, '&').replace(/\bopen_in_new\b|Opens in new window/g, ' ').replace(/\s+/g, ' ').trim();
async function main() {
  const snaps = path.join(ROOT, 'snapshots'), dir = fs.readdirSync(snaps).filter(d => fs.existsSync(path.join(snaps, d, '_ottrec.json'))).sort().at(-1);
  const urls = new Set([...Object.values(dir ? readJson(path.join(snaps, dir, '_ottrec.json')) : {}).flat().flatMap(r => r.links || []),
    ...readJson(path.join(ROOT, 'config', 'facilities.json')).facilities.flatMap(f => Object.values(f.book || {}))].filter(u => /^https:\/\/reservation\.frontdesksuite\.ca\//.test(u)));
  const out = {}; let bad = 0;
  for (const url of [...urls].sort()) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'drop-in-schedule-updater/1.0' }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const list = [...(await r.text()).matchAll(/<a\b[^>]*\/StartReservation\?[^>]*>([\s\S]*?)<\/a>/g)].map(m => text(m[1])).filter(Boolean);
      if (!list.length) throw new Error('no activities on it');
      out[url] = [...new Set(list)];
    } catch (e) { bad++; if (pages[url]) out[url] = pages[url];
      console.log(`${process.env.GITHUB_ACTIONS ? '::warning::' : 'WARNING '}booking page ${url}: ${e.message}. ${pages[url] ? 'Keeping its last list' : 'Its activities get no Reserve label'}`); }
  }
  fs.writeFileSync(FILE, JSON.stringify(out, null, 1) + '\n');
  console.log(`booking pages: read ${urls.size - bad} of ${urls.size}`);
}
if (process.argv[1] === new URL(import.meta.url).pathname) await main().catch(e => console.log(`WARNING booking pages: ${e.message}`));
