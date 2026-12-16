// Browser smoke test: loads every view, exercises the main controls, saves screenshots.
// Run: npm run smoke   (starts nothing itself; expects a static server at BASE or serves via file://)
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const SHOTS = process.env.SHOTS || path.join(__dirname, '..', 'screenshots');
const BASE = process.env.BASE || ('file://' + path.join(__dirname, '..', 'index.html'));

function findChromium() {
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers';
  if (!fs.existsSync(root)) return null;
  for (const dir of fs.readdirSync(root)) {
    if (!dir.startsWith('chromium')) continue;
    for (const cand of ['chrome-linux/chrome', 'chrome-linux64/chrome', 'chrome-linux/headless_shell', 'chrome-headless-shell-linux64/chrome-headless-shell']) {
      const p = path.join(root, dir, cand); if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const launch = { headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-background-networking', '--disable-component-update', '--no-first-run', '--disable-sync', '--disable-features=Translate,OptimizationHints'] };
  let browser;
  try { browser = await chromium.launch(launch); }
  catch (e) { const exe = findChromium(); if (!exe) throw e; browser = await chromium.launch({ ...launch, executablePath: exe }); }
  const errors = [];
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 900 }, permissions: ['microphone'] });
  const page = await ctx.newPage();
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  await page.goto(BASE);
  await page.waitForTimeout(400);
  const welcome = await page.$('.overlay');
  if (!welcome) errors.push('welcome overlay did not appear on first visit');
  else { await page.click('text=Just let me look around'); await page.waitForTimeout(200); }
  const go = async (hash, shot, fn) => {
    const before = errors.length;
    await page.evaluate(h => { location.hash = '#/' + h; }, hash);
    await page.waitForTimeout(350);
    if (fn) await fn();
    if (shot) await page.screenshot({ path: path.join(SHOTS, shot + '.png'), fullPage: true });
    console.log((hash).padEnd(30), errors.length > before ? 'ERRORS: ' + errors.slice(before).join(' | ') : 'ok');
  };
  await go('tonight', '01-tonight');
  await go('lessons', '02-lessons');
  await go('lessons/l01', '03-lesson-01', async () => {
    await page.click('.play-btn'); await page.waitForTimeout(700);
    for (let i = 0; i < 3; i++) await page.click('text=I played it cleanly');
    await page.waitForTimeout(200);
    const t = await page.textContent('.tempo-val'); if (!/55 BPM/.test(t)) errors.push('ladder tempo expected 55, got ' + t);
    await page.click('text=Start String Check'); await page.waitForTimeout(600);
    await page.click('text=Mark lesson complete'); await page.waitForTimeout(200);
  });
  await go('lessons/l05', '04-lesson-05', async () => { await page.click('.play-btn'); await page.waitForTimeout(600); await page.click('text=Stop'); });
  await go('lessons/l07', null);
  await go('lessons/l09', null, async () => { await page.click('.play-btn'); await page.waitForTimeout(500); });
  // offline render of the real audio engine in a fresh page: catches silence, clipping, graph errors
  {
    const ap = await ctx.newPage();
    await ap.goto(BASE); await ap.waitForTimeout(300);
    const audio = await ap.evaluate(async () => {
      const off = new OfflineAudioContext(2, 44100 * 3, 44100);
      window.AudioContext = function () { return off; };
      const A = window.HG.Audio;
      A.ensure();
      A.warm([43, 55, 59]);
      await new Promise(r => setTimeout(r, 2000)); // let the note recordings fetch and decode
      A.pluck(43, 0.05, { velocity: 0.9, string: 6 });
      A.pluck(55, 0.6, { velocity: 0.9, string: 3 });
      A.pluck(59, 1.1, { velocity: 0.9, string: 2 });
      A.pluck(55, 1.6, { velocity: 0.9, string: 3 }); // re-pluck: voice-steal path
      const buf = await off.startRendering();
      let peak = 0, rms = 0; const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > peak) peak = v; rms += v * v; }
      // tuning guard: A3 through the real engine must land on 220 Hz
      const off2 = new OfflineAudioContext(1, 44100 * 2, 44100);
      window.AudioContext = function () { return off2; };
      let cents = null;
      if (A.sampleCount() >= 3) {
        const ab = await (await fetch('sounds/n57.mp3')).arrayBuffer();
        const buf = await new Promise((res, rej) => off2.decodeAudioData(ab, res, rej));
        // replicate the engine's sample path: measured correction, no jitter
        const audioSrc = await (await fetch(Array.from(document.scripts).map(s => s.src).find(u => /audio\.js/.test(u)))).text();
        const mm = audioSrc.match(/SAMPLE_TUNE = (\{[^}]+\})/);
        const tune = mm ? JSON.parse(mm[1].replace(/(\d+):/g, '"$1":')) : {};
        const src = off2.createBufferSource();
        src.buffer = buf; src.playbackRate.value = Math.pow(2, -(tune[57] || 0) / 1200);
        src.connect(off2.destination); src.start(0);
        const r2 = await off2.startRendering();
        const dd = r2.getChannelData(0).slice(Math.floor(44100 * 0.25), Math.floor(44100 * 0.5));
        const det = window.HG.Pitch.detect(dd, 44100, { minFreq: 150, maxFreq: 330, minRms: 0.0005, minClarity: 0.3 });
        if (det) cents = 1200 * Math.log2(det.freq / 220);
      }
      return { peak, rms: Math.sqrt(rms / d.length), loaded: A.sampleCount(), cents };
    });
    console.log('audio render'.padEnd(30), 'peak ' + audio.peak.toFixed(3) + ' rms ' + audio.rms.toFixed(4) + ' samples ' + audio.loaded);
    if (audio.loaded < 3) errors.push('guitar note recordings did not load/decode: ' + audio.loaded);
    if (audio.cents == null) errors.push('tuning guard could not measure A3');
    else { console.log('tuning guard'.padEnd(30), 'A3 off by ' + audio.cents.toFixed(1) + ' cents'); if (Math.abs(audio.cents) > 3) errors.push('A3 is out of tune by ' + audio.cents.toFixed(1) + ' cents'); }
    if (!(audio.peak > 0.02)) errors.push('audio render is near-silent: peak ' + audio.peak);
    if (audio.peak > 1.0) errors.push('audio render clips: peak ' + audio.peak);
    await ap.close();
  }
  await go('hymns', '05-hymns');
  await go('hymns/amazing-grace', '06-hymn-amazing-grace', async () => {
    const rows = await page.$$('.tab-row'); if (!rows.length) errors.push('no tab rows rendered');
    await page.click('.seg button:nth-child(3)'); await page.waitForTimeout(200);
    await page.click('text=Line 1'); await page.waitForTimeout(100);
    await page.click('.play-btn'); await page.waitForTimeout(3600);
    const cursorVisible = await page.$$eval('.tab-cursor', els => els.some(el => el.style.display !== 'none'));
    if (!cursorVisible) errors.push('playhead cursor not visible after count-in');
    await page.click('text=Stop');
    await page.click('text=Line 4'); await page.waitForTimeout(150);
    await page.click('.play-btn'); await page.waitForTimeout(1300);
    const pos = await page.evaluate(() => {
      const rows = document.querySelectorAll('.tab-row');
      const active = Array.from(rows).find(r => { const c = r.querySelector('.tab-cursor'); return c; });
      const target = rows[3] || rows[rows.length - 1];
      return { top: target.getBoundingClientRect().top, vh: window.innerHeight, scrollY: window.scrollY };
    });
    if (!(pos.top > 40 && pos.top < pos.vh * 0.55)) errors.push('looped line not scrolled into reading position: top=' + Math.round(pos.top) + ' of ' + pos.vh);
    await page.click('text=Stop'); await page.click('text=Clear loop'); await page.waitForTimeout(150);
    await page.selectOption('.key-select', 'C'); await page.waitForTimeout(300);
    await page.click('text=Listen mode'); await page.waitForTimeout(200);
    await page.click('text=Start listening'); await page.waitForTimeout(600);
    await page.keyboard.press('Space'); await page.waitForTimeout(100);
    await page.click('text=Played it cleanly'); await page.waitForTimeout(100);
  });
  for (const id of ['joyful-joyful', 'come-thou-fount', 'silent-night', 'what-child-is-this', 'doxology', 'praise-to-the-lord', 'o-sacred-head', 'all-glory-laud', 'now-thank-we']) {
    await go('hymns/' + id, id === 'silent-night' ? '07-hymn-silent-night' : null, async () => {
      const rows = await page.$$('.tab-row'); if (!rows.length) errors.push('no tab rows for ' + id);
      await page.click('.seg button:nth-child(3)'); await page.waitForTimeout(150);
      await page.click('.play-btn'); await page.waitForTimeout(400); await page.click('text=Stop');
    });
  }
  await go('fretboard', '17-fretboard-map', async () => {
    await page.click('text=One note at a time'); await page.waitForTimeout(200);
    const marks = await page.$$('.fb-mark'); if (!marks.length) errors.push('note map has no marks');
  });
  await go('fretboard/find', null, async () => {
    await page.click('.card .btn.primary'); await page.waitForTimeout(200);
    const ghosts = await page.$$('.fb-mark'); if (ghosts.length < 30) errors.push('find game board missing');
    await ghosts[3].click(); await page.waitForTimeout(150);
  });
  await go('fretboard/name', null, async () => {
    await page.click('.card .btn.primary'); await page.waitForTimeout(250);
    const o = await page.$$('.quiz-opts button'); if (!o.length) errors.push('name game has no choices'); else await o[0].click();
  });
  await go('fretboard/scales', '18-fretboard-scales', async () => {
    const rows = await page.$$('.tab-row'); if (!rows.length) errors.push('scale tab not rendered');
    await page.click('.play-btn'); await page.waitForTimeout(1500); await page.click('text=Stop');
    await page.selectOption('.card select', 'Am'); await page.waitForTimeout(300);
  });
  await go('theory', '08-theory');
  for (const t of ['notes', 'scale', 'intervals', 'chords', 'key', 'cadence', 'harmony', 'rhythm', 'circle']) {
    await go('theory/' + t, t === 'intervals' ? '09-theory-intervals' : t === 'circle' ? '10-theory-circle' : null, async () => {
      const btn = await page.$('.card button.btn.primary'); if (btn) { await btn.click(); await page.waitForTimeout(300); }
      if (t === 'harmony') { await page.click('text=Level 3'); await page.waitForTimeout(500); await page.click('text=Stop'); }
      if (t === 'scale') { await page.selectOption('.card select', 'D'); await page.waitForTimeout(100); }
    });
  }
  for (const g of ['game-interval', 'game-major-minor', 'game-next-chord']) {
    await go('theory/' + g, g === 'game-interval' ? '11-game-interval' : null, async () => {
      await page.click('text=Start'); await page.waitForTimeout(300);
      const opts = await page.$$('.quiz-opts button'); if (opts.length) { await opts[0].click(); await page.waitForTimeout(200); }
      const nxt = await page.$('text=Next →'); if (nxt) { await nxt.click(); await page.waitForTimeout(200); }
    });
  }
  await go('together', '12-together', async () => {
    await page.selectOption('.card select', 'Eb'); await page.waitForTimeout(150);
    const sels = await page.$$('select'); if (sels[1]) await sels[1].selectOption('C');
  });
  await go('tuner', '13-tuner', async () => { await page.click('text=Start tuner'); await page.waitForTimeout(800); await page.click('text=6: E2'); await page.waitForTimeout(200); });
  // back to tonight: mark items done
  await go('tonight', null, async () => { for (let i = 0; i < 4; i++) { const b = await page.$('text=Mark done'); if (!b) break; await b.click(); await page.waitForTimeout(150); } });
  await page.screenshot({ path: path.join(SHOTS, '14-tonight-done.png'), fullPage: true });

  // mobile viewport check
  const mob = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
  const mp = await mob.newPage();
  mp.on('pageerror', e => errors.push('mobile pageerror: ' + e.message));
  await mp.goto(BASE + '#/hymns/amazing-grace'); await mp.waitForTimeout(600);
  const mWelcome = await mp.$('.overlay'); if (mWelcome) { await mp.click('text=Just let me look around'); await mp.waitForTimeout(300); }
  await mp.screenshot({ path: path.join(SHOTS, '15-mobile-hymn.png'), fullPage: true });
  const bodyWidth = await mp.evaluate(() => document.documentElement.scrollWidth);
  if (bodyWidth > 400) errors.push('mobile page scrolls horizontally: ' + bodyWidth);
  await mp.goto(BASE + '#/tonight'); await mp.waitForTimeout(400);
  await mp.screenshot({ path: path.join(SHOTS, '16-mobile-tonight.png'), fullPage: true });
  await mp.goto(BASE + '#/fretboard/find'); await mp.waitForTimeout(500);
  await mp.click('.card .btn.primary'); await mp.waitForTimeout(250);
  await mp.screenshot({ path: path.join(SHOTS, '19-mobile-find.png'), fullPage: true });
  const mw = await mp.evaluate(() => document.documentElement.scrollWidth);
  if (mw > 400) errors.push('mobile fretboard page scrolls horizontally: ' + mw);
  const r = await mp.evaluate(() => { const c = document.querySelector('.fb-mark'); return c ? c.getBoundingClientRect().width : 0; });
  if (r < 24) errors.push('mobile ghost tap target too small: ' + r + 'px');
  await mp.goto(BASE + '#/fretboard/scales'); await mp.waitForTimeout(600);
  await mp.screenshot({ path: path.join(SHOTS, '20-mobile-scales.png'), fullPage: true });

  await browser.close();
  console.log('\nscreenshots in', SHOTS);
  if (errors.length) { console.log('\nERRORS:\n - ' + errors.join('\n - ')); process.exit(1); }
  console.log('smoke test passed with no errors');
})().catch(e => { console.error(e); process.exit(1); });
