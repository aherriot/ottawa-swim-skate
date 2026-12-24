// The printed sheet: ONE WEEK PER PAGE (fewer days if a week doesn't fit), letter portrait, for a black & white printer. Each day is a row split
// into Morning / Afternoon / Evening; swims (wave icon) then skates (skate icon) in each, in time order.
// Printed from the web page's "Print" button (and Ctrl/Cmd+P) with the viewer's filters. These functions must stay
// self-contained: web.mjs copies their source into the page with .toString().
//
// sheetHtml(M) -> the pages' HTML. M = {
//   credit: [attribution lines for the data source, may be empty],
//   per: most days on one page (7 = a week), where: the places in a few words,
//   snapshot: 'YYYY-MM-DD', age: days between snapshot and printing,
//   places: [{ c: code, s: short name, notes: [..] }]   (the places in use; no addresses on the sheet),
//   days:   [{ d: 'YYYY-MM-DD', s: [{ k: 'pool'|'rink', l: label, a: start min, b: end min, f: code, fr, r, q }],
//              closed: { pool: [codes], rink: [codes] }, unknown: { pool: [codes], rink: [codes] } }],
//   kinds:  { pool: bool, rink: bool }   (which icons go in the key),
//   filters: '' or a line saying what is left out, idle: text for places with nothing in range }

export function sheetHtml(M) {
  const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const MON = MONTHS.map(m => m.slice(0, 3));
  const D = s => new Date(s + 'T12:00:00Z');
  const wdi = s => (D(s).getUTCDay() + 6) % 7;
  const wd = s => DAYS[wdi(s)];
  const md = s => `${MON[D(s).getUTCMonth()]} ${D(s).getUTCDate()}`;
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const PLACE = Object.fromEntries(M.places.map(p => [p.c, p]));
  const nameOf = c => PLACE[c]?.s || c;

  // times: the column says morning/afternoon/evening, so no am/pm
  const hm = m => { const h = Math.floor(m / 60) % 12 || 12, mm = m % 60; return h + (mm ? ':' + String(mm).padStart(2, '0') : ''); };
  const span = s => `${hm(s.a)}–${hm(s.b)}`;
  const BANDS = [['Morning', 'before noon', 0, 720], ['Afternoon', 'noon to 5', 720, 1020], ['Evening', 'after 5', 1020, 1440]];
  const ICON = {
    pool: '<svg class="ic" viewBox="0 0 16 12"><path d="M1 3.5c1.7-1.8 3.3 1.8 5 0s3.3 1.8 5 0 2.8 1.6 4 0M1 8.5c1.7-1.8 3.3 1.8 5 0s3.3 1.8 5 0 2.8 1.6 4 0" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
    rink: '<svg class="ic" viewBox="0 0 16 13"><path d="M3.2 1h3.6v4.6l4.6 1.3c1.6.5 2.3 1.4 2.3 2.6v.6H3.2z" fill="currentColor"/><path d="M2 12h12.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  };

  const entry = s => `<div class="e${s.fr ? ' free' : ''}${/Kids pool|Preschool/.test(s.l) ? ' kid' : ''}">${ICON[s.k]}<span class="t">${span(s)}${s.q ? ' pm?' : ''}</span><span class="a">${esc(s.l)}${s.fr ? '<b>★</b>' : ''}</span><span class="p${s.cont ? ' ditto' : ''}">${s.cont ? '″' : esc(nameOf(s.f))}${s.r ? '<i>†</i>' : ''}</span></div>`;
  // Keep a place's back-to-back sessions together (e.g. skates split by a Zamboni break): sessions at the same
  // place with a gap of <= 20 min form a group; groups are ordered by their first start, rows within by time.
  const grouped = list => {
    const groups = [];
    for (const s of list) {
      const g = groups.find(g => g[0].f === s.f && s.a - g.at(-1).b <= 20 && s.a >= g.at(-1).a);
      if (g) g.push(s); else groups.push([s]);
    }
    return groups.sort((a, b) => a[0].a - b[0].a || a[0].f.localeCompare(b[0].f))
      .flatMap(g => g.map((s, i) => ({ ...s, cont: i > 0 })));
  };
  const band = (dd, lo, hi) => {
    const pick = k => dd.s.filter(s => s.k === k && s.a >= lo && s.a < hi);
    const sw = pick('pool'), sk = pick('rink');
    return `<td class="band"><div class="g">${grouped(sw).map(entry).join('')}${sw.length && sk.length ? '<div class="gap"></div>' : ''}${grouped(sk).map(entry).join('')}</div></td>`;
  };
  const noteText = (dd, k, what) => [
    dd.closed[k].length && `${what} closed: ${dd.closed[k].map(nameOf).join(', ')}`,
    dd.unknown[k].length && `${what} not posted yet: ${dd.unknown[k].map(nameOf).join(', ')}`].filter(Boolean);
  const row = dd => {
    const n = [...noteText(dd, 'pool', 'Swim'), ...noteText(dd, 'rink', 'Skate')];
    return `<tbody class="day${wdi(dd.d) >= 5 ? ' we' : ''}"><tr>
    <th class="dt" rowspan="${n.length ? 2 : 1}"><span class="w">${wd(dd.d)}</span><span class="n">${D(dd.d).getUTCDate()}</span><span class="m">${MON[D(dd.d).getUTCMonth()]}</span></th>
    ${BANDS.map(([, , lo, hi]) => band(dd, lo, hi)).join('')}</tr>
    ${n.length ? `<tr class="nt"><td colspan="3">${n.map(esc).join('<span class="sep">·</span>')}</td></tr>` : ''}</tbody>`;
  };

  // Mon–Sun weeks (partial weeks at the ends keep only the requested days)
  // each session carries its date for the "? Check" lines
  // (swims before skates, so the "? Check" lines read the same however the caller sorted)
  const DD = M.days.map(d => ({ ...d, s: ['pool', 'rink'].flatMap(k => d.s.filter(s => s.k === k)).map(s => ({ ...s, d: d.d })) }));
  const weeks = []; for (const dd of DD) { if (!weeks.length || wdi(dd.d) === 0 || weeks.at(-1).length >= (M.per || 7)) weeks.push([]); weeks.at(-1).push(dd); }
  const all = DD.flatMap(d => d.s);
  const fnotes = M.places.flatMap(p => p.notes.map(n => `${p.s}: ${n}`));
  const idle = M.places.filter(p => !all.some(s => s.f === p.c));
  if (idle.length) fnotes.push(`${idle.map(p => p.s).join(', ')}: ${M.idle}`);

  const rangeTitle = wk => { const a = D(wk[0].d), b = D(wk.at(-1).d);
    return wk.length === 1 ? `${DAYS[wdi(wk[0].d)]}, ${MONTHS[a.getUTCMonth()]} ${a.getUTCDate()}` : a.getUTCMonth() === b.getUTCMonth() ? `${MONTHS[a.getUTCMonth()]} ${a.getUTCDate()}–${b.getUTCDate()}`
      : `${MON[a.getUTCMonth()]} ${a.getUTCDate()} – ${MON[b.getUTCMonth()]} ${b.getUTCDate()}`; };

  const page = wk => {
    const allWeek = k => [...new Set(wk[0].unknown[k])].filter(c => wk.every(d => d.unknown[k].includes(c)));
    const wkUnknown = [...new Set([...allWeek('pool'), ...allWeek('rink')])];
    const sus = wk.flatMap(d => d.s.filter(s => s.q).map(s => `${wd(d.d)} ${md(d.d)} · ${nameOf(s.f)} · ${s.l}: ${s.q}.`));
    const days = wk.map(d => ({ ...d, unknown: { pool: d.unknown.pool.filter(c => !wkUnknown.includes(c)), rink: d.unknown.rink.filter(c => !wkUnknown.includes(c)) } }));
    return `<div class="page">
<header>
  <div class="ttl"><span class="h">Swim &amp; Skate</span><span class="r">${rangeTitle(wk)}, ${D(wk.at(-1).d).getUTCFullYear()}</span></div>
  <div class="sub">City of Ottawa drop-ins · ${esc(M.where || '')}<br>Schedules saved ${esc(M.snapshot)} · they change, so check ottawa.ca before you go</div>
</header>
${M.age > 5 ? `<div class="stale">These schedules were saved ${M.age} days before printing (${esc(M.snapshot)}). Recent cancellations may be missing.</div>` : ''}
<div class="key">
  ${M.kinds.pool ? `<span>${ICON.pool} Swim</span>` : ''}${M.kinds.rink ? `<span>${ICON.rink} Skate</span>` : ''}
  <span class="kfree"><b>★</b> Free with kids (Play Free)</span><span><i>†</i> Reserve a spot online</span>
  ${M.filters ? `<span class="kfl">${esc(M.filters)}</span>` : ''}
  ${wkUnknown.length ? `<span class="kun">Not posted yet for this week: ${wkUnknown.map(nameOf).join(', ')}</span>` : ''}
</div>
<table>
<colgroup><col class="c0"><col><col><col></colgroup>
<thead><tr><th></th>${BANDS.map(([a, b]) => `<th><span>${a}</span> ${b}</th>`).join('')}</tr></thead>
${days.map(row).join('')}
</table>
<footer>
  ${fnotes.length || sus.length ? `<div class="box"><h4>Notes</h4>${fnotes.length ? `<div class="fn">${fnotes.map(esc).join(' · ')}</div>` : ''}${sus.length ? `<div class="sus"><b>? Check:</b> ${sus.map(esc).join(' ')}</div>` : ''}</div>` : '<div></div>'}
  <div class="box"><h4>★ Free with kids</h4>Play Free: “free drop-in activities for children and youth (aged 17 and under), and accompanying adults.” Saturdays, or Sundays at arenas with no Saturday public or family skate. Wave swim not included.</div>
  <div class="credit"><b>Created by Andrew Herriot · aherriot.com</b>${M.credit?.length ? `<br>Schedule data from ottrec.ca. ${M.credit.map(esc).join('<br>')}` : ''}</div>
</footer></div>`;
  };
  return weeks.map(page).join('');
}

// Shrink each page's text only as much as needed to fit (never below 6.5pt). Pages must be laid out at print size.
// Chrome can report the table shorter than its rows (a cell's wrapped lines get counted at the wrong width), so
// "fits" also means the last day ends above the footer, not just that nothing scrolls.
export function fitSheet(pages) {
  const over = p => p.scrollHeight > p.clientHeight + 1 ||
    p.querySelector('tbody:last-of-type').getBoundingClientRect().bottom > p.querySelector('footer').getBoundingClientRect().top + 1;
  const size = (p, f) => { p.style.fontSize = f === 100 ? '' : (f / 10).toFixed(1) + 'pt'; return !over(p); };   // f in tenths of a point
  // First everything at the smallest size, in one layout: if a page is too full even then, don't try the others.
  const all = Array.from(pages);
  for (const p of all) p.style.fontSize = '6.5pt';
  if (all.some(over)) return all.map(() => ({ f: 6.5, fits: false }));
  return all.map(p => {
    if (size(p, 100)) return { f: 10, fits: true };
    let lo = 65, hi = 100; while (hi - lo > 1) { const mid = (lo + hi) >> 1; size(p, mid) ? lo = mid : hi = mid; }
    size(p, lo); return { f: lo / 10, fits: true }; });
}

// Fonts: Avenir Next / DIN Condensed where installed (Macs), else Barlow Condensed (declare its @font-face yourself).
export const SHEET_CSS = `
* { box-sizing: border-box; }
.page { width: 7.5in; height: 9.9in; overflow: hidden; display: flex; flex-direction: column; font-size: 10pt; line-height: 1.22;
  color: #000; background: #fff; -webkit-print-color-adjust: exact; print-color-adjust: exact; font-family: "Avenir Next Condensed", "Barlow Condensed", sans-serif; font-weight: 500; }
.page + .page { break-before: page; }

header { display: flex; justify-content: space-between; align-items: flex-end; padding-bottom: .35em; border-bottom: 3px solid #000; }
.ttl { display: flex; align-items: baseline; gap: .45em; white-space: nowrap; }
.ttl .h { font: 700 2.9em/1 "DIN Condensed", "Avenir Next Condensed", "Barlow Condensed", sans-serif; letter-spacing: .01em; text-transform: uppercase; }
.ttl .r { font-size: 2em; font-weight: 400; }
.sub { text-align: right; font-size: .78em; line-height: 1.35; color: #222; }

.stale { margin-top: .35em; padding: .2em .5em; border: 2px solid #000; font-weight: 700; font-size: .9em; }
.key { display: flex; flex-wrap: wrap; gap: .2em 1.4em; align-items: center; font-size: .85em; padding: .45em 0 .5em; }
.key span { display: inline-flex; align-items: center; gap: .3em; }
.key .kfree { background: #e3e3e3; padding: 0 .4em; }
.key .kfl { border: 1.5px solid #000; padding: 0 .4em; font-weight: 700; }
.key .kun { margin-left: auto; font-weight: 700; }
.key i, .e i { font-style: normal; font-weight: 700; }
.ic { width: 1.05em; height: .85em; flex: 0 0 auto; }

table { width: 100%; border-collapse: collapse; table-layout: fixed; flex-shrink: 0; }
col.c0 { width: 3.4em; }
thead th { text-align: left; font-size: .78em; font-weight: 500; padding: 0 .5em .25em; color: #333; }
thead th span { font-weight: 700; text-transform: uppercase; letter-spacing: .08em; color: #000; margin-right: .3em; }
tbody.day { border-top: 1px solid #000; }
tbody.day.we { border-top: 2.5px solid #000; }
tbody.day:last-of-type { border-bottom: 1px solid #000; }
th.dt { vertical-align: top; text-align: left; padding: .35em .3em .3em 0; }
th.dt .w { display: block; font-size: .78em; font-weight: 700; text-transform: uppercase; letter-spacing: .1em; }
th.dt .n { display: block; font: 700 2.3em/.95 "DIN Condensed", "Barlow Condensed", sans-serif; }
th.dt .m { display: block; font-size: .72em; text-transform: uppercase; letter-spacing: .08em; }
tbody.we th.dt .w { background: #000; color: #fff; display: inline-block; padding: 0 .25em; }
td.band { vertical-align: top; padding: .45em .45em .4em; border-left: 1px solid #bbb; }
.gap { height: .3em; grid-column: 1 / -1; }

/* one session per grid row: icon | time | activity | place. Each cell sizes its columns to its longest entry;
   if a cell is too narrow, activity and place names wrap rather than spill into the next cell. */
.g { display: grid; grid-template-columns: 1.7em max-content minmax(auto, max-content) minmax(auto, 1fr); align-items: baseline; margin: 0 -.2em; }
/* each session is one box spanning the row (subgrid keeps the shared columns), so a free row's grey fills it whole */
.e { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: baseline; }
.e > * { padding: .05em .35em .05em 0; }
.e > .ic { padding: 0; margin: .2em .45em 0 .2em; align-self: start; width: 1.05em; height: .85em; }
.e > .p { padding-right: .2em; } .e > .p.ditto { padding-left: 1.2em; }
.e .t { font-variant-numeric: tabular-nums; font-weight: 600; white-space: nowrap; }
.e .a { font-weight: 700; }
.e.kid .a { font-style: italic; }
.e .p { white-space: normal; }
.e .a b { margin-left: .2em; }
.e .p i { margin-left: .1em; font-size: .9em; }
.e.free { background: #e3e3e3; }

tr.nt td { font-size: .76em; font-style: italic; padding: 0 .55em .35em; color: #222; }
tr.nt .sep { margin: 0 .5em; }

footer { flex-shrink: 0; margin-top: auto; padding-top: .55em; display: grid; grid-template-columns: 1.5fr 1fr; gap: .7em; font-size: .74em; line-height: 1.32; }
footer .credit { grid-column: 1 / -1; font-size: .92em; line-height: 1.3; }
footer .credit b { font-size: 1.1em; }
footer .box { border-top: 2px solid #000; padding-top: .25em; }
footer h4 { margin: 0 0 .15em; font-size: 1.1em; text-transform: uppercase; letter-spacing: .06em; }
.sus { font-weight: 600; } .fn { font-style: italic; } .fn + .sus { margin-top: .3em; }
`;
