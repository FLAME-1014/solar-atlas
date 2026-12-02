import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createServer } from '../server.mjs';
import { launchChromium } from './browser.mjs';

// Loading cost of the default view on a desktop and on a 4G phone: what is downloaded before the boot screen reads 100 %
// and before the network goes quiet, how long that takes, main-thread stalls, and frame pacing after entering the atlas.
// BASE=<url> measures a deployed site; SCENARIO=desktop or SCENARIO=mobile-4g runs one of the two.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scenarios = {
  desktop: { context: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 } },
  'mobile-4g': {
    context: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36' },
    network: { latency: 150, downloadThroughput: 9e6 / 8, uploadThroughput: 1.5e6 / 8 }, cpu: 4,
  },
};
let server, base = process.env.BASE;
if (!base) { server = createServer(); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); base = `http://127.0.0.1:${server.address().port}/`; }
// The local server sends files uncompressed; GitHub Pages compresses pages, scripts, styles and JSON, so local runs count those compressed.
async function transfer(url, bytes) {
  const { pathname } = new URL(url);
  if (process.env.BASE || !/(\.(js|css|json|html|svg|webmanifest)|\/)$/.test(pathname)) return bytes;
  try { return zlib.gzipSync(await fs.readFile(path.join(root, pathname.endsWith('/') ? `${pathname}index.html` : pathname))).length; } catch { return bytes; }
}
const megabytes = async files => { let sum = 0; for (const [url, bytes] of files) sum += await transfer(url, bytes); return +(sum / 1048576).toFixed(2); };
const quantile = (values, q) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] || 0; };
const stalls = tasks => ({ count: tasks.length, maxMs: Math.round(Math.max(0, ...tasks.map(task => task[1]))), totalMs: Math.round(tasks.reduce((sum, task) => sum + task[1], 0)) });

async function measure(name, scenario) {
  const browser = await launchChromium({ args: ['--enable-gpu-rasterization'] });
  try {
    const context = await browser.newContext({ ...scenario.context, serviceWorkers: 'block' }), page = await context.newPage(), cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable'); await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    if (scenario.network) await cdp.send('Network.emulateNetworkConditions', { offline: false, ...scenario.network });
    if (scenario.cpu) await cdp.send('Emulation.setCPUThrottlingRate', { rate: scenario.cpu });
    const requests = new Map(); let lastNetwork = Date.now();
    cdp.on('Network.requestWillBeSent', event => { requests.set(event.requestId, { url: event.request.url }); lastNetwork = Date.now(); });
    cdp.on('Network.loadingFinished', event => { const request = requests.get(event.requestId); if (request) { request.done = true; request.bytes = event.encodedDataLength; } lastNetwork = Date.now(); });
    cdp.on('Network.loadingFailed', event => { const request = requests.get(event.requestId); if (request) request.done = true; lastNetwork = Date.now(); });
    await page.addInitScript(() => {
      window.__perf = { longTasks: [], frames: [], full: null };
      try { new PerformanceObserver(list => { for (const entry of list.getEntries()) window.__perf.longTasks.push([entry.startTime, entry.duration]); }).observe({ type: 'longtask', buffered: true }); } catch {}
      const frame = time => { window.__perf.frames.push(time); requestAnimationFrame(frame); }; requestAnimationFrame(frame);
      addEventListener('DOMContentLoaded', () => { const percent = document.getElementById('boot-percent'); new MutationObserver(() => { if (window.__perf.full === null && percent.textContent.startsWith('100')) window.__perf.full = performance.now(); }).observe(percent, { childList: true, characterData: true, subtree: true }); });
    });
    await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 120000 });
    await page.waitForFunction(() => window.__perf.full !== null && window.solarAtlas?.state.ready, null, { timeout: 180000, polling: 100 });
    const full = await page.evaluate(() => window.__perf.full);
    // Quiet network: nothing started or finished for three seconds (at most two minutes).
    const started = Date.now();
    while (Date.now() - started < 120000 && ([...requests.values()].some(request => !request.done) || Date.now() - lastNetwork < 3000)) await page.waitForTimeout(250);
    const timing = await page.evaluate(full => {
      const entries = [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')];
      return { boot: entries.filter(entry => entry.responseEnd <= full + 20).map(entry => [entry.name, entry.transferSize || entry.encodedBodySize]), quietMs: Math.max(...entries.map(entry => entry.responseEnd)), longTasks: window.__perf.longTasks };
    }, full);
    const all = [...requests.values()].filter(request => request.bytes).map(request => [request.url, request.bytes]);
    await page.locator('#enter-atlas').click();
    const entered = await page.evaluate(() => performance.now());
    await page.waitForTimeout(5000);
    const after = await page.evaluate(since => ({ longTasks: window.__perf.longTasks.filter(([start]) => start >= since), frames: window.__perf.frames.filter(time => time >= since + 500), fps: window.solarAtlas.scene.fps }), entered);
    const gaps = after.frames.slice(1).map((time, i) => time - after.frames[i]);
    const result = {
      scenario: name, base,
      bootMs: Math.round(full), bootMB: await megabytes(timing.boot), bootFiles: timing.boot.length,
      quietMs: Math.round(timing.quietMs), quietMB: await megabytes(all), quietFiles: all.length,
      bootStalls: stalls(timing.longTasks.filter(([start]) => start <= full)),
      atlasStalls: stalls(after.longTasks),
      atlasFrames: { perSecond: Math.round(1000 / (gaps.reduce((a, b) => a + b, 0) / Math.max(1, gaps.length))), p95Ms: Math.round(quantile(gaps, .95)), maxMs: Math.round(Math.max(0, ...gaps)), sceneFps: after.fps },
    };
    await fs.mkdir(path.join(root, 'output'), { recursive: true }); await fs.writeFile(path.join(root, 'output', `perf-${name}.json`), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
    return result;
  } finally { await browser.close(); }
}

try {
  for (const name of process.env.SCENARIO ? [process.env.SCENARIO] : Object.keys(scenarios)) await measure(name, scenarios[name]);
} finally { if (server) await new Promise(resolve => server.close(resolve)); }
