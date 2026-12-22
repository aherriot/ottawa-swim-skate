// FALLBACK: schedules normally come from ottrec (scripts/pull.mjs). Use this if ottrec stops working.
// Save City of Ottawa facility pages as dated snapshots, using a VISIBLE Chrome window
// that you watch. If a page doesn't load normally, sort it out in the window yourself
// and the script carries on.
//
//   node scripts/fetch.mjs discover   -> crawl the City facility listing, save every
//                                        facility link to snapshots/<date>/_index.json
//   node scripts/fetch.mjs            -> save every page in config/facilities.json
//
// Output per page: snapshots/<date>/<slug>.html  (raw HTML as served)
//                  snapshots/<date>/<slug>.txt   (visible text, for review)
//                  snapshots/<date>/<slug>.png   (full-page screenshot: what you saw; not committed)
//                  snapshots/<date>/_manifest.json (URL, time saved, HTTP status, sha256)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline/promises';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const OUT = path.join(ROOT, 'snapshots', today);
fs.mkdirSync(OUT, { recursive: true });
const mode = process.argv[2] || 'fetch';
const PAUSE_MS = 4000; // polite pace between pages

const UNATTENDED = process.argv.includes('--unattended');
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ctx = await chromium.launchPersistentContext(path.join(ROOT, '.browser-profile'),
  { channel: 'chrome', headless: false, viewport: { width: 1280, height: 900 } });
const page = ctx.pages()[0] || await ctx.newPage();

// every real City page carries the site header; anything else isn't the page we want yet
// (the header breaks "...of the" / "City of Ottawa" over two lines, hence \s+)
const notReady = async () =>
  !/official\s+website\s+of\s+the\s+City\s+of\s+Ottawa/i.test(await page.evaluate(() => document.body?.innerText.slice(0, 1000) || ''));
async function open(url) {
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
  while (await notReady()) {
    // unattended (cron): stop and let a person run `npm run fetch`
    if (UNATTENDED) { console.error(`Page didn't load normally: ${url}. Stopping; run \`npm run fetch\` yourself.`); await ctx.close(); process.exit(3); }
    await rl.question(`\n>> ${url} didn't load normally.\n   Get the real page showing in the Chrome window, then press Enter here... `);
    await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});
  }
  return resp?.status();
}

if (mode === 'discover') {
  const start = process.argv[3] || 'https://ottawa.ca/en/recreation-and-parks/facilities/place-listing';
  await open(start);
  await rl.question(`\n>> In the Chrome window, go to the City's facility listing/search (filter to pools and arenas if you can).\n   Press Enter when the list is showing... `);
  const found = new Map();
  // Facility pages have lived at /facility-listing/ and (since late 2026) /place-listing/.
  const SEL = 'a[href*="/place-listing/"], a[href*="/facility-listing/"]';
  for (let n = 1; n <= 80; n++) {
    fs.writeFileSync(path.join(OUT, `_discover-page${n}.html`), await page.content()); // kept for debugging
    const links = await page.$$eval(SEL, as => as.map(a => {
      // the result "card" around the link usually holds the address: keep its text for area filtering
      let card = a; for (let i = 0; i < 4 && card.parentElement && card.innerText.length < 60; i++) card = card.parentElement;
      return { href: a.href.split(/[?#]/)[0], text: a.innerText.trim(), card: card.innerText.replace(/\s+/g, ' ').trim().slice(0, 300) };
    }));
    links.filter(l => l.text && !/place listing|facility listing/i.test(l.text)).forEach(l => found.set(l.href, l));
    console.log(`page ${n}: ${links.length} facility links (total ${found.size})`);
    if (n === 1 && !links.length) {
      const sample = await page.$$eval('a[href]', as => [...new Set(as.map(a => a.getAttribute('href')))].slice(0, 400));
      fs.writeFileSync(path.join(OUT, '_discover-links.json'), JSON.stringify({ url: page.url(), sample }, null, 1));
      console.log(`\n!! No facility links on ${page.url()}\n   Saved this page and all its links to ${OUT}/_discover-* so the pattern can be fixed.`);
      const again = await rl.question('   Navigate to the list in the window and press Enter to retry, or type q to quit: ');
      if (again.trim() === 'q') break; n = 0; continue;
    }
    const next = await page.$('a[rel="next"], li.pager__item--next a, a[title*="next page" i], a[aria-label*="next page" i]');
    if (!next) break;
    await Promise.all([page.waitForLoadState('domcontentloaded'), next.click()]);
    await page.waitForTimeout(PAUSE_MS);
    while (await notReady()) await rl.question('>> Page didn\'t load normally: fix it in the window, then press Enter... ');
  }
  const list = [...found.values()].map(l => ({ name: l.text, url: l.href, card: l.card }));
  fs.writeFileSync(path.join(OUT, '_index.json'), JSON.stringify(list, null, 1));
  console.log(`\nSaved ${list.length} facilities to ${path.join(OUT, '_index.json')}`);
} else {
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'facilities.json'), 'utf8'));
  const manifestPath = path.join(OUT, '_manifest.json');
  let manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : {};
  if (manifest._source) { fs.rmSync(OUT, { recursive: true }); fs.mkdirSync(OUT, { recursive: true }); manifest = {}; } // today's came from ottrec (pull.mjs): start over
  const urls = [...cfg.facilities.filter(f => !f.exclude).map(f => f.url), ...(cfg.extra_pages || [])];
  for (const url of urls) {
    const slug = new URL(url).pathname.split('/').filter(Boolean).at(-1);
    if (manifest[slug] && !process.argv.includes('--force')) { console.log('skip (already saved today)', slug); continue; }
    const status = await open(url);
    const html = await page.content();
    const text = await page.evaluate(() => document.body.innerText);
    fs.writeFileSync(path.join(OUT, slug + '.html'), html);
    fs.writeFileSync(path.join(OUT, slug + '.txt'), text);
    await page.screenshot({ path: path.join(OUT, slug + '.png'), fullPage: true }); // PDF needs headless; a screenshot is the visual record
    manifest[slug] = { url, finalUrl: page.url(), status, savedAt: new Date().toISOString(),
      sha256: crypto.createHash('sha256').update(html).digest('hex'), textChars: text.length };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 1));
    console.log(`saved ${slug} (HTTP ${status}, ${text.length} chars)`);
    await page.waitForTimeout(PAUSE_MS);
  }
  console.log(`\nDone. Snapshots in ${OUT}`);
}
rl.close();
await ctx.close();
