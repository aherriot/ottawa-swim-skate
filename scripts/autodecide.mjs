// Decide new activity names automatically, using the rules you've already given (config/activities.json
// "_rules"). Anything that isn't excluded by a rule is SHOWN. Every auto decision is written to
// config/activities.json with "auto": true so you can review it; change "show" to false to remove one.
// Usage: node scripts/autodecide.mjs   (after `npm run parse`, which writes out/pending-activities.json)
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const pendFile = path.join(ROOT, 'out', 'pending-activities.json');
const pending = fs.existsSync(pendFile) ? JSON.parse(fs.readFileSync(pendFile, 'utf8')) : [];
const p = path.join(ROOT, 'config', 'activities.json');
const ACT = JSON.parse(fs.readFileSync(p, 'utf8'));
const RULES = ACT._rules || [];
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const short = n => { const l = n.replace(/\s*[-–]\s*/g, ' - ').replace(/\b(swim(ming)?|skat(e|ing))\b/ig, '').replace(/\s+/g, ' ').replace(/^[\s-]+|[\s-]+$/g, '');
  return l ? l[0].toUpperCase() + l.slice(1) : n; };
let n = 0;
for (const e of pending) {
  if (ACT[e.name]) continue;
  const rule = RULES.find(r => new RegExp(r.match, 'i').test(e.name));
  if (rule) ACT[e.name] = { show: false, auto: true, decided: `auto ${today}: hidden by your rule "${rule.why}" (seen at ${e.where.join(', ')})` };
  else if (e.kind === 'pool' || e.kind === 'rink')
    ACT[e.name] = { show: true, kind: e.kind, label: short(e.name), auto: true, decided: `auto ${today}: new, shown by default (seen at ${e.where.join(', ')}, e.g. "${e.example}"); set show:false to remove` };
  else { console.log(`? ${e.name}: can't tell if it's swimming or skating; left undecided`); continue; }
  console.log(`${ACT[e.name].show ? 'SHOW' : 'hide'}  ${e.name}  (${e.where.join(', ')})  ${rule ? '← ' + rule.why : ''}`); n++;
}
fs.writeFileSync(p, JSON.stringify(ACT, null, 1));
console.log(n ? `${n} new activity names decided automatically (config/activities.json, "auto": true).` : 'No new activity names.');
