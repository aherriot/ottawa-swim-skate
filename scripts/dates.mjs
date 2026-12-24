// Dates in City notices written without weekdays, used by parse and web:
//   "January 1 to 31" · "December 25 and 26, closed" · "December 25 and 26, and January 1, closed" · "December 21, 22, 23, 6 am to 10 pm"
// plainDates(line, toIso) -> { dates: ['YYYY-MM-DD', ..], text: the dates as written, rest: what follows ("closed") } or null
const MON = 'january|february|march|april|may|june|july|august|september|october|november|december';
const DAY = '\\d{1,2}(?![\\d:]|\\s*[ap]\\.?m)';   // not the 6 in "6 am" or the 7 in "7:30"
const LINE = new RegExp(`^((?:${MON}) ${DAY}(?:(?: to |, and | and |, )(?:(?:${MON}) )?${DAY})*):?(?:,\\s*(.*))?$`, 'i');
export function plainDates(line, toIso) {
  const m = line.trim().match(LINE); if (!m) return null;
  let mon = ''; const ds = [...m[1].matchAll(new RegExp(`(?:(${MON}) )?(\\d{1,2})`, 'gi'))].map(x => toIso(mon = x[1] || mon, x[2]));
  const out = { dates: ds, text: m[1], rest: m[2] || '' };
  if (!/ to /i.test(m[1])) return out;
  if (ds.length !== 2) return null;   // a range mixed with single dates: don't guess
  out.dates = []; for (let d = ds[0]; d <= ds[1]; d = new Date(+new Date(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10)) out.dates.push(d);
  return out;
}
