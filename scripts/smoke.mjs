// End-to-end check in headless Chromium:
//  1. Offline-render every mood and measure loudness, peaks, NaNs, and whether the
//     neural amplitude modulation is actually present at the expected rate.
//  2. Drive the real UI: start a mood, confirm audio flows, paste a recipe, screenshot.
// Usage: npm run build && npm run smoke   (serves dist/ itself)
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { mkdirSync } from 'node:fs';

const { chromium } = createRequire(import.meta.url)('playwright');
const dist = resolve(new URL('../dist', import.meta.url).pathname);
const outDir = process.env.SMOKE_OUT ?? resolve(new URL('../test-results', import.meta.url).pathname);
mkdirSync(outDir, { recursive: true });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.md': 'text/markdown', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  const p = join(dist, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  try {
    const file = p.endsWith('/') ? join(p, 'index.html') : p;
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
}).listen(0);
const url = `http://localhost:${server.address().port}/`;

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
await page.goto(url);
await page.waitForFunction(() => window.openfm);

let failed = false;
const check = (cond, msg) => { console.log(`${cond ? '  ok ' : 'FAIL '} ${msg}`); if (!cond) failed = true; };

console.log('\n== Offline render analysis (40 s per mood) ==');
const results = await page.evaluate(async () => {
  const { renderOffline, generateRecipe } = window.openfm;
  const moods = ['focus', 'deep-work', 'creative', 'relax', 'meditate', 'sleep', 'energize'];
  const genres = { focus: 'electronic', 'deep-work': 'electronic', creative: 'lofi', relax: 'ambient', meditate: 'cinematic', sleep: 'ambient', energize: 'electronic' };
  const out = [];
  for (const mood of moods) {
    const r = generateRecipe(mood, genres[mood], 777);
    const t0 = performance.now();
    const buf = await renderOffline(r, 40, { sampleRate: 22050 });
    const ms = performance.now() - t0;
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    const sr = buf.sampleRate;
    let sum = 0, peak = 0, nan = 0;
    const start = Math.floor(sr * 20); // analyse after the intro has built up
    for (let i = start; i < L.length; i++) {
      const v = (L[i] + R[i]) / 2;
      if (!Number.isFinite(v)) { nan++; continue; }
      sum += v * v;
      peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
    }
    const rms = Math.sqrt(sum / (L.length - start));
    // Neural modulation check: envelope spectrum around the AM rate.
    // Render the same track with modulation off and compare envelope power at the rate.
    const plain = await renderOffline(r, 40, { sampleRate: 22050, intensity: 0 });
    const envPower = (b, f) => {
      const d = b.getChannelData(0);
      const hop = 22; // ~1 kHz envelope
      const env = [];
      for (let i = start; i + hop < d.length; i += hop) {
        let m = 0;
        for (let j = 0; j < hop; j++) m += d[i + j] * d[i + j];
        env.push(Math.sqrt(m / hop));
      }
      const mean = env.reduce((a, b) => a + b, 0) / env.length;
      const fs = sr / hop;
      let re = 0, im = 0;
      env.forEach((v, n) => { re += (v - mean) * Math.cos(2 * Math.PI * f * n / fs); im += (v - mean) * Math.sin(2 * Math.PI * f * n / fs); });
      return Math.hypot(re, im) / env.length / (mean || 1);
    };
    const beat = r.tempo / 60;
    const target = r.neural.rate ?? { delta: 2, theta: 6, alpha: 10, beta: 16, gamma: 40 }[r.neural.band];
    const rate = target < beat ? beat / Math.max(1, Math.round(beat / target)) : beat * Math.max(1, Math.round(target / beat));
    const withAM = envPower(buf, rate), without = envPower(plain, rate);
    // Spectral tilt: average power spectrum (4096-point FFT frames), slope of dB vs. octave from 100 Hz to 8 kHz.
    const tilt = (() => {
      const N = 4096;
      const fft = (re, im) => {
        for (let i = 1, j = 0; i < N; i++) {
          let bit = N >> 1;
          for (; j & bit; bit >>= 1) j ^= bit;
          j ^= bit;
          if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
        }
        for (let len = 2; len <= N; len <<= 1) {
          const ang = (-2 * Math.PI) / len;
          for (let i = 0; i < N; i += len) for (let k = 0; k < len / 2; k++) {
            const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
            const ur = re[i + k], ui = im[i + k];
            const vr = re[i + k + len / 2] * wr - im[i + k + len / 2] * wi, vi = re[i + k + len / 2] * wi + im[i + k + len / 2] * wr;
            re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
          }
        }
      };
      const power = new Float64Array(N / 2);
      let frames = 0;
      for (let off = start; off + N < L.length; off += N * 4) {
        const re = new Float64Array(N), im = new Float64Array(N);
        for (let i = 0; i < N; i++) re[i] = ((L[off + i] + R[off + i]) / 2) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
        fft(re, im);
        for (let k = 0; k < N / 2; k++) power[k] += re[k] * re[k] + im[k] * im[k];
        frames++;
      }
      // Sum power into third-octave bands, then fit dB per octave.
      const pts = [];
      for (let f = 100; f <= 8000; f *= Math.pow(2, 1 / 3)) {
        const lo = Math.floor((f / Math.pow(2, 1 / 6) / sr) * N), hi = Math.ceil((f * Math.pow(2, 1 / 6) / sr) * N);
        let e = 0;
        for (let k = lo; k < hi && k < N / 2; k++) e += power[k];
        if (e > 0 && frames) pts.push([Math.log2(f), 10 * Math.log10(e / frames)]);
      }
      const mx = pts.reduce((a, p) => a + p[0], 0) / pts.length, my = pts.reduce((a, p) => a + p[1], 0) / pts.length;
      return pts.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0) / pts.reduce((a, p) => a + (p[0] - mx) ** 2, 0);
    })();
    out.push({ mood, genre: r.genre, title: r.title, tempo: r.tempo, rate: +rate.toFixed(2), rmsDb: +(20 * Math.log10(rms)).toFixed(1), peak: +peak.toFixed(3), nan, renderMs: Math.round(ms), modRatio: +(withAM / Math.max(without, 1e-9)).toFixed(1), tiltDbOct: +tilt.toFixed(1) });
  }
  return out;
});
console.table(results);
for (const r of results) {
  check(r.nan === 0, `${r.mood}: no NaN samples`);
  check(r.peak <= 1.0, `${r.mood}: no clipping (peak ${r.peak})`);
  check(r.rmsDb > -26 && r.rmsDb < -12, `${r.mood}: sensible loudness (${r.rmsDb} dBFS RMS)`);
  check(r.modRatio > 2, `${r.mood}: neural modulation present at ${r.rate} Hz (×${r.modRatio} vs. off)`);
  // Energy per third-octave band: pink noise measures 0 dB/oct here; balanced music falls off gently with frequency.
  // Too steep = muddy and dull, near 0 or rising = harsh.
  check(r.tiltDbOct < -1 && r.tiltDbOct > -10, `${r.mood}: spectral tilt ${r.tiltDbOct} dB/oct (balanced: between -1 and -10)`);
}

console.log('\n== UI flow ==');
await page.screenshot({ path: `${outDir}/01-home.png` });
await page.click('.mood[data-mood="focus"]');
await page.waitForFunction(() => window.openfm.engine.playing, null, { timeout: 10000 });
await page.waitForTimeout(4000);
const live = await page.evaluate(() => {
  const a = window.openfm.engine.analyser;
  const d = new Float32Array(a.fftSize);
  a.getFloatTimeDomainData(d);
  return { rms: Math.sqrt(d.reduce((s, v) => s + v * v, 0) / d.length), state: window.openfm.engine.context.state };
});
check(live.state === 'running', `AudioContext running (${live.state})`);
check(live.rms > 0.005, `live audio flowing (rms ${live.rms.toFixed(4)})`);
await page.screenshot({ path: `${outDir}/02-player.png` });

await page.click('#neural [data-level="high"]');
await page.click('#genres [data-genre="lofi"]');
await page.waitForTimeout(1500);
check(await page.evaluate(() => window.openfm.current.genre === 'lofi'), 'genre switch crossfades to a lo-fi track');
await page.keyboard.press('n');
await page.waitForTimeout(500);
await page.click('[data-action="toggle"]#play-btn');
await page.waitForTimeout(900);
check(await page.evaluate(() => !window.openfm.engine.playing && window.openfm.engine.context.state === 'suspended'), 'pause suspends the audio context');
await page.click('[data-action="toggle"]#play-btn');
await page.waitForTimeout(500);
check(await page.evaluate(() => window.openfm.engine.playing), 'resume works');

// Progress + auto-advance: fast-forward to just before the end and expect a crossfade into a new track.
check(await page.locator('#progress').isVisible(), 'progress bar visible');
const before = await page.evaluate(() => ({ title: window.openfm.current.title, p: window.openfm.engine.progress }));
check(before.p && before.p.duration >= 330 && before.p.duration <= 520, `track length 6–8 min (${before.p && (before.p.duration / 60).toFixed(1)} min)`);
await page.evaluate(() => window.openfm.engine.debugSkip(window.openfm.engine.progress.duration - 14));
await page.waitForFunction((t) => window.openfm.current.title !== t, before.title, { timeout: 8000 }).catch(() => {});
check(await page.evaluate((t) => window.openfm.current.title !== t && window.openfm.engine.playing, before.title), 'auto-advance crossfades into the next track');
await page.click('#autoadvance + .track');
await page.waitForTimeout(300);
check(await page.evaluate(() => window.openfm.engine.progress.looping), 'auto-next off → track loops');
await page.click('#autoadvance + .track');

await page.click('[data-action="minimize"]');
await page.waitForTimeout(700);
// Home "Sound" picker → Melodic House applies to the next mood picked
await page.click('#styles [data-genre="house"]');
await page.click('.mood[data-mood="deep-work"]');
await page.waitForTimeout(1500);
check(await page.evaluate(() => window.openfm.current.genre === 'house' && window.openfm.current.layers.drums.style === 'deep'), 'Sound: Melodic House → deep-work plays house');
await page.screenshot({ path: `${outDir}/02b-house-player.png` });
await page.click('[data-action="minimize"]');
await page.waitForTimeout(700);
await page.screenshot({ path: `${outDir}/02c-home-styles.png` });
await page.click('#styles [data-genre="auto"]');
await page.click('.topnav [data-action="create"]');
await page.click('[data-example]');
await page.screenshot({ path: `${outDir}/03-create.png` });
await page.click('[data-tab="paste"]');
await page.fill('#paste', 'Sure! Here you go:\n```json\n{"openfm":1,"title":"Night Train","mood":"sleep","genre":"ambient","tempo":52,"key":"D","scale":"lydian","progression":[1,1,4,4],"chordBars":4,"brightness":0.2,"density":0.15,"space":0.9,"swing":0,"evolution":0.3,"neural":{"band":"delta","intensity":0.3,"binaural":false},"layers":{"pad":{"level":0.8,"timbre":"warm"},"bass":{"level":0.5,"style":"sub"},"arp":{"level":0.25,"pattern":"up","rate":"1/4","timbre":"bell"},"lead":{"level":0,"timbre":"none"},"drums":{"level":0,"style":"none"},"texture":{"level":0.45,"type":"rain"}}}\n```');
await page.click('#paste-play');
await page.waitForTimeout(2500);
check(await page.evaluate(() => window.openfm.current.title === 'Night Train'), 'pasted recipe plays');
await page.screenshot({ path: `${outDir}/04-custom.png` });
await page.click('[data-action="minimize"]');
await page.waitForTimeout(700);
check((await page.locator('.track').count()) >= 1, 'pasted track auto-saved to library');
await page.screenshot({ path: `${outDir}/05-home-library.png`, fullPage: false });

const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
await mobile.goto(url);
await mobile.screenshot({ path: `${outDir}/06-mobile-home.png` });
await mobile.tap('.mood[data-mood="relax"]');
await mobile.waitForTimeout(2500);
await mobile.screenshot({ path: `${outDir}/07-mobile-player.png` });

check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.join(' | ') : ''}`);
await browser.close();
server.close();
console.log(failed ? '\nSMOKE FAILED' : '\nSMOKE PASSED', `— screenshots in ${outDir}`);
process.exit(failed ? 1 : 0);
