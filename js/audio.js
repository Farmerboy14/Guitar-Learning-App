/* =====================================================================
   audio.js — Web Audio engine for Evening Hymns
   - Karplus-Strong plucked strings with pick-position coloring
   - A modeled guitar body (short convolved impulse) and a small warm
     room, so notes share one acoustic space instead of ringing dry
   - One voice per guitar string: a re-pluck fades the old note the way
     a real string does
   - Small per-note variation in time, level, tuning and brightness
   - Sustained "organ"/"harmonica" tones for theory demos, metronome
   Exposes window.HG.Audio
   ===================================================================== */
(function () {
  'use strict';
  window.HG = window.HG || {};
  const T = () => window.HG.Theory;

  let ctx = null;
  let stringBus = null;   // plucked notes in
  let uiBus = null;       // clicks and blips in (kept dry)
  let master = null;      // overall volume
  let volume = 0.8;
  const bufferCache = new Map();
  const live = new Set();
  const stringVoices = new Map(); // guitar string number -> { gain, srcs, until }
  // Real recorded guitar notes (GeneralUser GS nylon guitar, see sounds/LICENSE.txt),
  // decoded lazily; the synthesized string stands in until a note's file has loaded.
  const SAMPLE_LO = 40, SAMPLE_HI = 79;
  // Measured sharpness of each recording in cents (NSDF pitch detection against
  // A440 equal temperament); playback corrects by the inverse.
  const SAMPLE_TUNE = { 40: 1.3, 41: 1.6, 42: 2, 43: 1.1, 44: 0.8, 45: 1, 46: 0.1, 47: 1.1, 48: 0.9, 49: 4.9, 50: 4.6, 51: 3.6, 52: 3.2, 53: 3.2, 54: 6, 55: 5.7, 56: 3.1, 57: 2.7, 58: 4.1, 59: 3.7, 60: 2.5, 61: 2.8, 62: 3, 63: 8.8, 64: 9.3, 65: 2.3, 66: 2.6, 67: 1.7, 68: 4, 69: 4, 70: 4.8, 71: 3.9, 72: 3.9, 73: 4.3, 74: 3.8, 75: 3.7, 76: 2.9, 77: 3.1, 78: 2.6, 79: 2.6 };
  const samples = new Map();        // midi -> AudioBuffer
  const samplePending = new Map();  // midi -> Promise
  let sampleBus = null;

  /* Short impulse response of a guitar box: a few damped resonances
     (air mode ~100 Hz, top modes) plus a whisper of noise. */
  function makeBodyIR(c) {
    const sr = c.sampleRate, len = Math.floor(sr * 0.1);
    const buf = c.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      const modes = [[98, 18, 0.9], [196, 14, 0.55], [436 + ch * 10, 9, 0.3], [672 - ch * 8, 7, 0.22], [1150, 4.5, 0.12]];
      let seed = 4321 + ch;
      const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x3fffffff - 1; };
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        let v = 0;
        for (const [f, tau, g] of modes) v += g * Math.sin(2 * Math.PI * f * t + ch) * Math.exp(-t * tau * 4);
        v += 0.18 * rnd() * Math.exp(-t * 90);
        d[i] = v;
      }
      let peak = 0; for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(d[i]));
      for (let i = 0; i < len; i++) d[i] *= 0.9 / peak;
    }
    return buf;
  }

  /* A small warm room: decaying colored-noise tail. */
  function makeRoomIR(c) {
    const sr = c.sampleRate, len = Math.floor(sr * 1.3);
    const buf = c.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let seed = 987 + ch * 77;
      const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x3fffffff - 1; };
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        lp += 0.12 * (rnd() - lp); // darken the tail
        d[i] = lp * Math.exp(-t * 2.6) * (i < sr * 0.012 ? i / (sr * 0.012) : 1);
      }
      let peak = 0; for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(d[i]));
      for (let i = 0; i < len; i++) d[i] *= 0.8 / peak;
    }
    return buf;
  }

  function ensure() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = volume;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14; comp.knee.value = 24; comp.ratio.value = 4;
      comp.attack.value = 0.003; comp.release.value = 0.2;
      master.connect(comp); comp.connect(ctx.destination);

      stringBus = ctx.createGain(); stringBus.gain.value = 1;
      // the "box": every string passes through the body resonance,
      // with a little of the direct string sound kept for articulation
      const body = ctx.createConvolver(); body.buffer = makeBodyIR(ctx);
      const bodyGain = ctx.createGain(); bodyGain.gain.value = 0.85;
      const directGain = ctx.createGain(); directGain.gain.value = 0.5;
      stringBus.connect(body); body.connect(bodyGain); bodyGain.connect(master);
      stringBus.connect(directGain); directGain.connect(master);
      // the room: a gentle shared tail that lets notes melt into each other
      const room = ctx.createConvolver(); room.buffer = makeRoomIR(ctx);
      const roomSend = ctx.createGain(); roomSend.gain.value = 0.16;
      const roomOut = ctx.createGain(); roomOut.gain.value = 1;
      stringBus.connect(roomSend); roomSend.connect(room); room.connect(roomOut); roomOut.connect(master);

      uiBus = ctx.createGain(); uiBus.gain.value = 1; uiBus.connect(master);
      // recorded notes carry their own body, so they skip the modeled box
      sampleBus = ctx.createGain(); sampleBus.gain.value = 1;
      sampleBus.connect(master);
      sampleBus.connect(roomSend);
      if (sampleSource(SAMPLE_LO)) setTimeout(() => { for (let m = SAMPLE_LO; m <= SAMPLE_HI; m++) loadSample(m); }, 800);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  function sampleSource(midi) {
    if (typeof window === 'undefined') return null;
    if (window.HG_SAMPLES) return window.HG_SAMPLES['n' + midi] || null; // single-file build: data URIs
    if (/^https?:$/.test(location.protocol)) return 'sounds/n' + midi + '.mp3';
    return null;
  }
  function loadSample(midi) {
    if (midi < SAMPLE_LO || midi > SAMPLE_HI || samples.has(midi) || samplePending.has(midi)) return samplePending.get(midi);
    const src = sampleSource(midi);
    if (!src) return null;
    const c = ensure();
    const pr = fetch(src)
      .then(r => { if (!r.ok) throw new Error('http ' + r.status); return r.arrayBuffer(); })
      .then(ab => new Promise((res, rej) => c.decodeAudioData(ab, res, rej)))
      .then(buf => { samples.set(midi, buf); samplePending.delete(midi); })
      .catch(() => { samplePending.delete(midi); });
    samplePending.set(midi, pr);
    return pr;
  }
  function sampleCount() { return samples.size; }
  function sampleStatus() {
    if (!sampleSource(SAMPLE_LO)) return { mode: 'synth', loaded: 0, total: SAMPLE_HI - SAMPLE_LO + 1 };
    return { mode: samples.size ? 'recorded' : 'loading', loaded: samples.size, total: SAMPLE_HI - SAMPLE_LO + 1 };
  }

  function now() { return ensure().currentTime; }
  function setVolume(v) {
    volume = Math.max(0, Math.min(1, v));
    if (master) master.gain.setTargetAtTime(volume, ctx.currentTime, 0.02);
  }
  function getVolume() { return volume; }

  /** Build a Karplus-Strong plucked-string buffer for a MIDI note */
  function makePluckBuffer(midi, tone) {
    const c = ensure();
    const sr = c.sampleRate;
    const freq = T().midiToFreq(midi);
    const N = Math.max(2, Math.round(sr / freq));
    const seconds = midi < 52 ? 4.6 : midi < 64 ? 4.0 : 3.4;
    const len = Math.floor(sr * seconds);
    const out = new Float32Array(len);
    const ring = new Float32Array(N);

    // Excitation: low-passed noise, then a pick-position comb (the pluck
    // happens ~1/8 along the string, which hollows out that harmonic).
    let seed = 12345 + midi * 7919;
    const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x3fffffff - 1; };
    for (let i = 0; i < N; i++) ring[i] = rnd();
    const passes = tone === 'bright' ? 1 : (midi < 50 ? 5 : midi < 60 ? 3 : 2);
    for (let p = 0; p < passes; p++) {
      let prev = ring[N - 1];
      for (let i = 0; i < N; i++) { const cur = ring[i]; ring[i] = 0.5 * (cur + prev); prev = cur; }
    }
    const pick = Math.max(1, Math.round(N * 0.13));
    const ex = new Float32Array(N);
    for (let i = 0; i < N; i++) ex[i] = ring[i] - 0.9 * ring[(i + pick) % N];
    let mean = 0; for (let i = 0; i < N; i++) mean += ex[i]; mean /= N;
    for (let i = 0; i < N; i++) ring[i] = ex[i] - mean;

    // String loop: longer-lived than before so phrases overlap and sing.
    const decay = tone === 'muted' ? 0.985 : (midi < 50 ? 0.9975 : midi < 60 ? 0.9983 : 0.9987);
    let idx = 0;
    for (let i = 0; i < len; i++) {
      const cur = ring[idx];
      const nxt = ring[(idx + 1) % N];
      ring[idx] = decay * 0.5 * (cur + nxt);
      out[i] = cur;
      idx = (idx + 1) % N;
    }
    let peak = 0; for (let i = 0; i < len; i++) peak = Math.max(peak, Math.abs(out[i]));
    const g = peak > 0 ? 0.6 / peak : 1;
    const fadeStart = Math.floor(len * 0.72);
    for (let i = 0; i < len; i++) {
      let v = out[i] * g;
      if (i > fadeStart) v *= 1 - (i - fadeStart) / (len - fadeStart);
      if (i < 24) v *= i / 24;
      out[i] = v;
    }
    const buf = c.createBuffer(1, len, sr);
    buf.copyToChannel(out, 0);
    return { buffer: buf, rate: freq * N / sr };
  }

  function getPluck(midi, tone) {
    const key = midi + '|' + (tone || 'warm');
    let b = bufferCache.get(key);
    if (!b) { b = makePluckBuffer(midi, tone || 'warm'); bufferCache.set(key, b); }
    return b;
  }

  /**
   * Pluck a note. when = absolute AudioContext time (or undefined for now).
   * opts: velocity 0..1, tone 'warm'|'bright'|'muted', pan -1..1,
   *       string 1..6 (one voice per string: a re-pluck damps the old note),
   *       humanize (small random time/level/brightness variation)
   */
  function pluck(midi, when, opts) {
    const c = ensure();
    const o = opts || {};
    const m = Math.round(midi);
    const sample = (o.tone == null || o.tone === 'warm') ? samples.get(m) : null;
    if (!sample) loadSample(m);
    const { buffer, rate } = sample ? { buffer: sample, rate: 1 } : getPluck(m, o.tone);
    let t = when == null ? c.currentTime : Math.max(when, c.currentTime);
    let vel = (o.velocity == null ? 0.9 : o.velocity);
    let brightness = sample ? 7500 : 5200 + (m - 52) * 90;
    if (o.humanize !== false) {
      t += Math.random() * 0.006;
      vel *= 0.92 + Math.random() * 0.16;
      brightness *= 0.9 + Math.random() * 0.2;
    }
    if (sample) vel *= 0.9; // keep headroom: several recordings may ring at once
    // a real string can only sound one note: damp the previous one on this string
    if (o.string) {
      const prev = stringVoices.get(o.string);
      if (prev && prev.until > t) {
        try {
          prev.gain.gain.setTargetAtTime(0, Math.max(t - 0.004, c.currentTime), 0.012);
          for (const s of prev.srcs) s.stop(t + 0.08);
        } catch (e) { /* already stopped */ }
      }
    }
    const g = c.createGain();
    g.gain.value = vel;
    const filt = c.createBiquadFilter();
    filt.type = 'lowpass'; filt.frequency.value = Math.min(9000, brightness); filt.Q.value = 0.4;
    g.connect(filt);
    let tail = filt;
    if (o.pan != null && c.createStereoPanner) {
      const p = c.createStereoPanner(); p.pan.value = o.pan; filt.connect(p); tail = p;
    }
    tail.connect(sample ? (sampleBus || master) : (stringBus || master));
    const srcs = [];
    if (sample) {
      // a real recording needs no doubling, and play-along demands exact pitch:
      // correct each note's measured offset and add no random detune
      const src = c.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = Math.pow(2, -(SAMPLE_TUNE[m] || 0) / 1200);
      src.connect(g);
      src.start(t);
      srcs.push(src);
      live.add(src);
      src.onended = () => live.delete(src);
    } else {
      // two slightly detuned copies of the synthesized string: the shimmer of a real vibration
      const det = 0.0011 + Math.random() * 0.0006;
      [1 + det, 1 - det].forEach((d, i) => {
        const src = c.createBufferSource();
        src.buffer = buffer;
        src.playbackRate.value = rate * d;
        const sg = c.createGain(); sg.gain.value = i === 0 ? 0.55 : 0.45;
        src.connect(sg); sg.connect(g);
        src.start(t);
        srcs.push(src);
        live.add(src);
        src.onended = () => live.delete(src);
      });
    }
    if (o.string) stringVoices.set(o.string, { gain: g, srcs, until: t + buffer.duration });
    return srcs[0];
  }

  /** Strum several notes (low to high) with a slight delay between strings */
  function strum(midis, when, opts) {
    const c = ensure();
    const o = opts || {};
    const t0 = when == null ? c.currentTime : when;
    const spread = o.spread == null ? 0.028 + Math.random() * 0.014 : o.spread;
    midis.forEach((m, i) => pluck(m, t0 + i * spread, { velocity: (o.velocity || 0.8) * (0.9 + 0.2 * (i / Math.max(1, midis.length - 1))), tone: o.tone }));
  }

  /** Sustained tone for theory demos. type: 'organ' | 'harmonica' | 'sine' */
  function tone(midi, when, dur, opts) {
    const c = ensure();
    const o = opts || {};
    const t0 = when == null ? c.currentTime : when;
    const d = dur || 1.2;
    const osc = c.createOscillator();
    osc.frequency.value = T().midiToFreq(midi);
    const type = o.type || 'organ';
    if (type === 'sine') osc.type = 'sine';
    else if (type === 'harmonica') {
      const n = 12, re = new Float32Array(n), im = new Float32Array(n);
      for (let k = 1; k < n; k++) im[k] = 1 / k * (k % 2 ? 1 : 0.6);
      osc.setPeriodicWave(c.createPeriodicWave(re, im));
    } else {
      const re = new Float32Array([0, 0, 0, 0, 0, 0]), im = new Float32Array([0, 1, 0.5, 0.25, 0.12, 0.06]);
      osc.setPeriodicWave(c.createPeriodicWave(re, im));
    }
    const g = c.createGain();
    const vel = (o.velocity == null ? 0.35 : o.velocity);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vel, t0 + 0.03);
    g.gain.setValueAtTime(vel, t0 + d - 0.08);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + d);
    const filt = c.createBiquadFilter(); filt.type = 'lowpass'; filt.frequency.value = type === 'harmonica' ? 2600 : 3200;
    osc.connect(filt); filt.connect(g); g.connect(master);
    osc.start(t0); osc.stop(t0 + d + 0.02);
    live.add(osc); osc.onended = () => live.delete(osc);
    return osc;
  }

  function toneChord(midis, when, dur, opts) { midis.forEach(m => tone(m, when, dur, opts)); }

  /** Metronome click (kept out of the room so it stays crisp) */
  function click(when, accent) {
    const c = ensure();
    const t0 = when == null ? c.currentTime : when;
    const osc = c.createOscillator();
    osc.type = 'square';
    osc.frequency.value = accent ? 1320 : 880;
    const g = c.createGain();
    g.gain.setValueAtTime(accent ? 0.25 : 0.14, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + (accent ? 0.06 : 0.04));
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = accent ? 1320 : 880; f.Q.value = 4;
    osc.connect(f); f.connect(g); g.connect(uiBus || master);
    osc.start(t0); osc.stop(t0 + 0.08);
  }

  /** Soft "tick" for UI feedback */
  function blip(good) {
    const c = ensure();
    const t0 = c.currentTime;
    const osc = c.createOscillator(); osc.type = 'sine';
    osc.frequency.setValueAtTime(good ? 660 : 220, t0);
    if (good) osc.frequency.exponentialRampToValueAtTime(990, t0 + 0.08);
    const g = c.createGain(); g.gain.setValueAtTime(0.12, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.15);
    osc.connect(g); g.connect(uiBus || master); osc.start(t0); osc.stop(t0 + 0.16);
  }

  function stopAll() {
    for (const s of live) { try { s.stop(); } catch (e) { /* already stopped */ } }
    live.clear();
    stringVoices.clear();
  }

  /** Warm the cache for a list of MIDI notes (avoids first-play hiccups) */
  function warm(midis, tone) {
    (midis || []).forEach(m => {
      const r = Math.round(m);
      if (!tone || tone === 'warm') { if (!loadSample(r) && !samples.has(r)) getPluck(r, tone); }
      else getPluck(r, tone);
    });
    // in the background, pull in the whole range so later pages are instant
    if (!tone && sampleSource(SAMPLE_LO)) setTimeout(() => { for (let m = SAMPLE_LO; m <= SAMPLE_HI; m++) loadSample(m); }, 2500);
  }

  window.HG.Audio = { ensure, now, setVolume, getVolume, pluck, strum, tone, toneChord, click, blip, stopAll, warm, sampleCount, sampleStatus, get context() { return ctx; } };
})();
