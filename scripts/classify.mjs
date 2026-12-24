// Turn an activity name as the City writes it ("Pick-up Hockey – Adult 35+ *Reservations Required.") into
// what the web page filters on: a type (TYPES below), who it's for, and a short label. Used by pull, parse, verify and web.
//   classify(name) -> { kind: 'pool'|'rink', types: [..], ages: [..], women, label, short }
//                   | { skip: why }   recognised, and deliberately left out (hot tubs, ball hockey, ...)
//                   | null            not swimming or skating
// A name that is clearly swimming or skating but matches no rule gets the type "other": shown, and flagged for review.
// To correct one name, add it to config/activities.json; to correct a pattern, change the rules here.
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const TYPES = [
  { id: 'public', kind: 'pool', name: 'Public swim', on: true },
  { id: 'preschool', kind: 'pool', name: 'Preschool' },
  { id: 'lane', kind: 'pool', name: 'Lanes' },
  { id: 'aquafit', kind: 'pool', name: 'Aquafit' },
  { id: 'therapy', kind: 'pool', name: 'Therapeutic' },
  { id: 'poolother', kind: 'pool', name: 'Other swim' },
  { id: 'skate', kind: 'rink', name: 'Public & family skate', on: true },
  { id: 'hockey', kind: 'rink', name: 'Hockey' },
  { id: 'ringette', kind: 'rink', name: 'Ringette' },
  { id: 'figure', kind: 'rink', name: 'Figure & speed' },
  { id: 'rinkother', kind: 'rink', name: 'Other skate' },
];
// k: kids to 12, t: teens 13 to 17, a: adults, s: 50+. A name that gives no age is for everyone.
export const AGES = [{ id: 'k', name: 'Kids' }, { id: 't', name: 'Teens' }, { id: 'a', name: 'Adults' }, { id: 's', name: '50+' }];
const ALL = ['k', 't', 'a', 's'];

const RESV = /\*?\s*[-–—]?\s*reservations?\s+(not\s+)?required\.?\s*$/i;
export const canon = name => name.replace(RESV, '').toLowerCase().replace(/[–—]/g, '-').replace(/[’‘]/g, "'").replace(/\s*-\s*/g, ' - ')
  .replace(/pick[\s-]*up/g, 'pick-up').replace(/(\d+)\s*\+/g, '$1+').replace(/\s+/g, ' ').replace(/[\s-]+$/, '').trim();
const FIX = Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'activities.json'), 'utf8')).names).map(([k, v]) => [canon(k), v]));

const DRYLAND = /weight|cardio|pilates|qigong|step and|strength|tai chi|yoga|fitness|pickleball|badminton|basketball|volleyball|soccer|squash|racquetball|rock ?wall|bootcamp|spin|stretch|walking|dance|tennis|gym|hiit|trx|cycling|core conditioning|chair|drums|groove|20-20-20|kinderplay/;
const cap = s => s[0].toUpperCase() + s.slice(1);

function ages(n) {
  const range = n.match(/(\d+) (?:to|-) (\d+)/);
  if (range) { const [lo, hi] = [+range[1], +range[2]]; return [lo <= 12 && 'k', hi >= 13 && 't', hi >= 18 && 'a', hi >= 50 && 's'].filter(Boolean); }
  if (/older adult|senior/.test(n)) return ['s'];
  const plus = n.match(/(\d+)\+/);
  if (/youth/.test(n) && !/adult/.test(n)) return ['t'];
  if (plus) { const lo = +plus[1]; return lo >= 50 ? ['s'] : lo >= 18 ? ['a', 's'] : lo >= 13 ? ['t', 'a', 's'] : ALL; }
  const named = [/preschool|child|family/.test(n) && 'k', /youth|teen|family/.test(n) && 't', ...(/adult/.test(n) ? ['a', 's'] : [])].filter(Boolean);
  return named.length ? ALL.filter(a => named.includes(a)) : ALL;
}
// "35+", "6–12", "youth 13+", "child"
function who(n) {
  const words = [/preschool/.test(n) && 'preschool', /child/.test(n) && 'child', /youth/.test(n) && 'youth', /family/.test(n) && 'family', /adult/.test(n) && 'adult', /wom[ae]n/.test(n) && "women's"].filter(Boolean);
  const r = n.match(/(\d+) (?:to|-) (\d+)/), p = n.match(/(\d+)\+/);
  const num = r ? `${r[1]}–${r[2]}` : p ? `${p[1]}+` : '';
  return [num && !(p && /youth/.test(n) && !/adult/.test(n)) ? '' : words.join(' & '), num].filter(Boolean).join(' ');
}

export function classify(raw) {
  const n = canon(raw), fix = FIX[n];
  if (fix?.skip) return { skip: fix.skip };
  const women = /wom[ae]n/.test(n);
  const out = (kind, types, label, short = label) => ({ kind, types, ages: ages(n), women, label, short, ...fix });
  if (/hot tub|sauna|whirlpool|swirlpool|steam/.test(n)) return { skip: 'hot tub or sauna' };
  if (/ball hockey|floor hockey|roller|inline|in-line/.test(n)) return { skip: 'not on ice' };
  if (/lesson|\bclass\b|\bcamp\b|\bclub\b/.test(n)) return { skip: 'a program, not drop-in' };

  if (/hockey|shinny|puck|ringette/.test(n)) {
    const stick = /puck/.test(n), w = who(n);
    const base = stick ? 'Stick & puck' : /ringette/.test(n) ? 'Ringette' : 'Hockey';
    const types = [...(/hockey|shinny|puck/.test(n) ? ['hockey'] : []), ...(/\bring\b|ringette/.test(n) ? ['ringette'] : [])];
    return out('rink', types, w === "women's" ? `Women's ${base.toLowerCase()}` : w ? `${base}, ${w}`.replace(/, (\d)/, ' $1') : base);
  }
  if (/figure|speed skat/.test(n)) return out('rink', ['figure'], `${/speed/.test(n) ? 'Speed' : 'Figure'} skating${/\d+\+/.test(n) ? ' ' + n.match(/\d+\+/)[0] : ''}`);
  if (/skat/.test(n)) {
    const age = n.match(/\d+\+/)?.[0];
    const s = women ? "Women's" : /family/.test(n) ? 'Family' : age ? (parseInt(age) >= 50 ? age : `Adult ${age}`) : /adult/.test(n) ? 'Adult' : /public/.test(n) ? 'Public' : '';
    return s ? out('rink', ['skate'], `${s} skate`, s) : out('rink', ['rinkother'], cap(n));
  }
  const where = [/leisure pool/.test(n) && 'leisure pool', /therapeutic pool/.test(n) ? 'therapeutic pool' : /warm pool/.test(n) && !/wave/.test(n) && 'warm pool', /main pool/.test(n) && 'main pool', /shared pool/.test(n) && 'shared pool',
    /reduced/.test(n) && 'fewer lanes', /long course/.test(n) ? '50 m long course' : /short course/.test(n) ? '50 m short course' : /25 ?m/.test(n) && '25 m'].filter(Boolean).join(', ');
  const at = where ? ` (${where})` : '';
  if (/aqua therapy|chronic pain|alternate needs|adapted/.test(n) || n === 'therapeutic pool')
    return out('pool', ['therapy'], n.startsWith('alternate') ? 'Alternate needs swim' : cap(n));
  if (/aqua|50\+ vitality/.test(n)) {
    if (/vitality/.test(n)) return out('pool', ['aquafit'], '50+ Vitality');
    const v = [/lite/.test(n) && 'lite', /zumba/.test(n) && 'Zumba', /combo|deep\/shallow|shallow\/deep/.test(n) ? 'combo' : /deep/.test(n) ? 'deep' : /shallow/.test(n) && 'shallow'].filter(Boolean).join(', ');
    return out('pool', ['aquafit'], `Aquafit${v ? ' ' + v : ''}${at}`);
  }
  if (/lane/.test(n)) return out('pool', ['lane'], `${/older/.test(n) ? 'Older adult lanes' : women ? "Women's lanes" : 'Lanes'}${at}`);
  if (/preschool swim/.test(n)) return out('pool', ['preschool'], `Preschool swim${at}`, `Preschool${at}`);
  if (/public swim|leisure swim|wave swim|family swim|swim/.test(n) && !DRYLAND.test(n)) {
    if (/^wave/.test(n)) return out('pool', ['public'], 'Wave swim', 'Waves');
    if (!/public|leisure|family|wom[ae]n|\d+\+/.test(n)) return out('pool', ['poolother'], cap(n));
    if (/leisure pool only/.test(n)) return out('pool', ['public'], 'Kids pool');   // your wording, from the first version
    const s = [women && "Women's", /family/.test(n) && (women ? 'family' : 'Family'), !women && n.match(/\d+\+/)?.[0]].filter(Boolean).join(' ') || 'Public';
    return out('pool', ['public'], `${s} swim${at}`, `${s}${at}`);
  }
  if (DRYLAND.test(n)) return null;
  const kind = /\bpool\b|\baqua|\bdiving\b|\bwave\b|tot dock/.test(n) ? 'pool' : /\bice\b|broomball|\bsledge\b/.test(n) ? 'rink' : null;
  return kind && out(kind, [kind + 'other'], cap(n));
}
