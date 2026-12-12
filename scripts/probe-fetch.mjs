// One-off test: can a GitHub runner load a City page? Tries visible Chrome (needs a screen,
// e.g. xvfb-run) and headless Chrome, each with a fresh profile. Reads one page each, 10 s apart.
// Prints REAL PAGE or BLOCKED per mode and saves screenshots to out/probe/.
import fs from 'node:fs';
import { chromium } from 'playwright';
const url = process.argv[2] || 'https://ottawa.ca/en/recreation-and-parks/facilities/place-listing/kanata-leisure-centre-and-wave-pool';
fs.mkdirSync('out/probe', { recursive: true });
let ok = 0;
for (const [name, headless] of [['visible-chrome', false], ['headless-chrome', true]]) {
  const b = await chromium.launch({ channel: 'chrome', headless });
  const p = await b.newPage({ viewport: { width: 1280, height: 900 } });
  let status, text = '';
  try {
    status = (await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 }))?.status();
    await p.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
    await p.waitForTimeout(5000); // give a JS challenge time to finish and reload
    text = await p.evaluate(() => document.body?.innerText || '');
    await p.screenshot({ path: `out/probe/${name}.png`, fullPage: true });
    fs.writeFileSync(`out/probe/${name}.html`, await p.content());
  } catch (e) { console.log(name, 'error', e.message); }
  const real = /official website of the City of Ottawa/i.test(text);
  if (real) ok++;
  console.log(`${name}: HTTP ${status} ${real ? 'REAL PAGE' : 'BLOCKED'} (${text.length} chars)`);
  await b.close();
  await new Promise(r => setTimeout(r, 10000));
}
console.log(ok ? `RESULT: ${ok} mode(s) got the real page` : 'RESULT: blocked in every mode');
