// Accept suggested overrides (from parse.mjs) into config/overrides.json.
// Usage: node scripts/accept.mjs            -> accept all suggestions
//        node scripts/accept.mjs 1 3 4      -> accept only those numbers (as listed by --list)
//        node scripts/accept.mjs --list     -> show numbered suggestions
import fs from 'node:fs';
import path from 'node:path';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const sug = JSON.parse(fs.readFileSync(path.join(ROOT, 'out', 'suggested-overrides.json'), 'utf8'));
const args = process.argv.slice(2);
const line = (o, i) => `${i + 1}. ${o.facility} ${o.action} ${o.date} ${o.activity || o.kind}${o.time ? ' ' + o.time : ''}  ← "${o.quote}"`;
const stale = sug.stale || [];
if (!sug.overrides.length && !stale.length) { console.log('No suggestions to accept.'); process.exit(0); }
if (args.includes('--list')) { stale.forEach(o => console.log('will remove (notice gone):', line(o, -1).slice(3))); sug.overrides.forEach((o, i) => console.log(line(o, i))); process.exit(0); }
const pick = args.length ? args.map(Number).map(n => sug.overrides[n - 1]).filter(Boolean) : sug.overrides;
const p = path.join(ROOT, 'config', 'overrides.json');
const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
// Overrides whose notice the City has since removed or reworded (found by parse.mjs)
const gone = new Set(stale.map(o => JSON.stringify(o)));
cfg.overrides = cfg.overrides.filter(o => !gone.has(JSON.stringify(o)));
stale.forEach(o => console.log('removed (notice gone)', line(o, -1).slice(3)));
for (const o of pick) { const { suggested, ...rest } = o; cfg.overrides.push({ ...rest, accepted: `${today} from snapshot ${sug.snapshot}` }); }
fs.writeFileSync(p, JSON.stringify(cfg, null, 1));
pick.forEach(o => console.log('accepted', line(o, sug.overrides.indexOf(o))));
console.log(`\n${pick.length} added to config/overrides.json. Run \`npm run parse\` again to apply them.`);
