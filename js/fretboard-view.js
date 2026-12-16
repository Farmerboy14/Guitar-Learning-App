/* =====================================================================
   fretboard-view.js — learn the fretboard: note map, two note games,
   and scale practice (up and down) with playback.
   ===================================================================== */
(function () {
  'use strict';
  const HG = window.HG;
  const { h, clear, fmtKey, toast } = HG.UI;
  HG.views = HG.views || {};
  const T = () => HG.Theory, F = () => HG.Fretboard, A = () => HG.Audio;
  const NATURALS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
  const ALL_NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const STRING_LABEL = { 6: '6 (low E)', 5: '5 (A)', 4: '4 (D)', 3: '3 (G)', 2: '2 (B)', 1: '1 (high e)' };
  const scrollHint = () => h('div.fb-scroll-hint', 'Slide the diagram sideways to reach the higher frets.');

  /** Clickable fretboard: every position gets an invisible "ghost" mark */
  function clickableBoard(opts) {
    const o = Object.assign({ frets: 12, width: 900 }, opts || {});
    const marks = [];
    for (let s = 6; s >= 1; s--) for (let f = 0; f <= o.frets; f++) marks.push({ string: s, fret: f, label: '', cls: 'ghost' });
    const svg = HG.Tab.fretboardSvg(marks, { frets: o.frets, width: o.width, markR: 15 });
    const els = svg.querySelectorAll('.fb-mark');
    els.forEach((el, i) => {
      el.setAttribute('tabindex', '0');
      el.setAttribute('role', 'button');
      const act = () => o.onPick && o.onPick(marks[i], el);
      el.addEventListener('click', act);
      el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
    });
    return { el: h('div.fb-wrap', svg), reset() { els.forEach(el => { el.setAttribute('class', 'fb-mark ghost'); const t = el.nextSibling; if (t && t.classList && t.classList.contains('fb-label')) t.textContent = ''; }); },
      mark(string, fret, cls, label) { const i = (6 - string) * (o.frets + 1) + fret; const el = els[i]; if (!el) return; el.setAttribute('class', 'fb-mark ' + cls); const t = el.nextSibling; if (t && t.classList && t.classList.contains('fb-label')) t.textContent = label || ''; } };
  }

  function scoreboard(gameId) {
    const S = HG.Store; const g = S.game(gameId);
    let streak = 0;
    const el = h('div.score-line');
    const refresh = () => { el.textContent = `Streak ${streak} · best ${g.best} · ${g.correct} of ${g.played} lifetime`; };
    refresh();
    return { el, right() { streak++; g.played++; g.correct++; g.best = Math.max(g.best, streak); S.save(); refresh(); if (streak && streak % 5 === 0) toast(streak + ' in a row'); if (g.played % 10 === 0) S.markDone('ear', 4); }, wrong() { streak = 0; g.played++; S.save(); refresh(); } };
  }

  /* ------------------------------------------------ 1. the note map */
  function mapSection(box) {
    box.appendChild(h('p', 'Every fret is one half step, so the whole neck is just the twelve note names over and over. You do not memorise it all at once: learn the open strings, then one note name at a time, and let the patterns below carry you.'));
    let mode = 'naturals', chosen = 'G';
    const wrap = h('div');
    const chips = h('div.note-chips');
    const seg = h('div.seg');
    const modes = [['naturals', 'Letter names only'], ['one', 'One note at a time'], ['all', 'All twelve']];
    const draw = () => {
      seg.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.m === mode));
      chips.style.display = mode === 'one' ? '' : 'none';
      chips.querySelectorAll('button').forEach(b => b.classList.toggle('active', b.textContent === fmtKey(chosen)));
      clear(wrap);
      const marks = [];
      for (let s = 6; s >= 1; s--) for (let f = 0; f <= 12; f++) {
        const midi = F().midiAt(s, f);
        const name = T().noteName(midi);
        if (mode === 'naturals' && /#/.test(name)) continue;
        if (mode === 'one') { if (name !== chosen) continue; marks.push({ string: s, fret: f, label: fmtKey(name), cls: 'root', midi }); continue; }
        marks.push({ string: s, fret: f, label: fmtKey(name), cls: name === 'C' ? 'root' : '', midi });
      }
      const svg = HG.Tab.fretboardSvg(marks, { frets: 12, width: 920 });
      svg.querySelectorAll('.fb-mark').forEach((el, i) => el.addEventListener('click', () => { A().ensure(); A().pluck(marks[i].midi, null, { velocity: 0.9 }); }));
      wrap.appendChild(h('div.fb-wrap', svg));
      wrap.appendChild(scrollHint());
    };
    modes.forEach(([m, label]) => seg.appendChild(h('button', { 'data-m': m, onClick: () => { mode = m; draw(); } }, label)));
    ALL_NOTES.forEach(n => chips.appendChild(h('button.btn.small', { onClick: () => { chosen = n; draw(); } }, fmtKey(n))));
    box.appendChild(h('div.btn-row', seg));
    box.appendChild(chips);
    box.appendChild(wrap);
    draw();
    box.appendChild(h('div.card', h('h3', 'Three shortcuts that unlock the map'),
      h('p', { html: '<b>1. The open strings are your landmarks.</b> E A D G B E — "Eddie Ate Dynamite, Good-Bye Eddie". Fret 12 is the same letters again. Everything else is counted from a landmark.' }),
      h('p', { html: '<b>2. The octave jump.</b> From any note on string 6 or 5, go <i>two strings up and two frets over</i>: that is the same note an octave higher. Low G (string 6, fret 3) points to G on string 4, fret 5. From strings 4 and 3 it is two strings up and <i>three</i> frets over.' }),
      h('p', { html: '<b>3. Neighbours.</b> The note at fret 5 equals the next open string (except string 3, where it is fret 4). That is how guitarists tune by ear, and it stitches the strings together.' })));
  }

  /* ------------------------------------------------ 2. find the note */
  function findSection(box) {
    const sb = scoreboard('fret-find');
    let strings = [6, 5, 4], maxFret = 5, naturalsOnly = true;
    let target = null, misses = 0, done = true;
    const prompt = h('div.game-prompt', 'Press Start.');
    const info = h('div.listen-status');
    const boardBox = h('div');
    let board = null;
    const onPick = (m, el) => {
      if (done || !target) return;
      if (m.string !== target.string) { info.textContent = 'Right idea, wrong string: that was string ' + m.string + '. Stay on string ' + target.string + '.'; return; }
      const name = T().noteName(F().midiAt(m.string, m.fret));
      if (m.fret === target.fret) {
        done = true; sb.right(); A().pluck(F().midiAt(m.string, m.fret), null, { velocity: 0.95 });
        board.mark(m.string, m.fret, 'good', fmtKey(name));
        info.textContent = 'Yes: ' + fmtKey(target.note) + ' on string ' + target.string + ' is fret ' + target.fret + '.';
        setTimeout(next, 900);
      } else {
        misses++; sb.wrong(); A().blip(false);
        board.mark(m.string, m.fret, 'bad', fmtKey(name));
        info.textContent = `That is ${fmtKey(name)}. ` + (misses >= 2 ? `Hint: count up from the open ${STRING_LABEL[target.string]} string — each fret is a half step.` : 'Try again.');
      }
    };
    function makeBoard() {
      clear(boardBox);
      board = clickableBoard({ frets: maxFret === 5 ? 5 : 12, width: maxFret === 5 ? 470 : 900, onPick });
      boardBox.appendChild(board.el);
      if (maxFret > 5) boardBox.appendChild(scrollHint());
    }
    makeBoard();
    function next() {
      const pool = [];
      for (const s of strings) for (let f = 0; f <= maxFret; f++) {
        const name = T().noteName(F().midiAt(s, f));
        if (naturalsOnly && /#/.test(name)) continue;
        pool.push({ string: s, fret: f, note: name });
      }
      let t; do { t = pool[Math.floor(Math.random() * pool.length)]; } while (target && pool.length > 1 && t.string === target.string && t.fret === target.fret);
      target = t; misses = 0; done = false;
      board.reset();
      prompt.textContent = `Find ${fmtKey(target.note)} on string ${target.string}`;
      info.textContent = 'Tap the fret on the diagram. Fret 0 is the open string (tap left of the nut).';
    }
    const startBtn = h('button.btn.primary', 'Start');
    startBtn.addEventListener('click', () => { A().ensure(); next(); startBtn.textContent = 'Skip this one'; });
    box.appendChild(h('p', 'The app names a note and a string; you tap where it lives. This is the drill that turns the map into reflex. Start on the bass strings — they are where your thumb lives — then add the rest.'));
    const strRow = h('div.btn-row', h('span.small.muted', 'Strings: '));
    [6, 5, 4, 3, 2, 1].forEach(s => {
      const b = h('button.btn.small' + (strings.includes(s) ? '.active' : ''), { onClick: () => { if (strings.includes(s)) { if (strings.length > 1) strings = strings.filter(x => x !== s); } else strings.push(s); b.classList.toggle('active', strings.includes(s)); } }, String(s));
      strRow.appendChild(b);
    });
    const fretSel = h('select');
    [[5, 'Frets 0–5 (first position)'], [12, 'Frets 0–12 (whole neck)']].forEach(([v, l]) => fretSel.appendChild(h('option', { value: v }, l)));
    fretSel.addEventListener('change', () => { maxFret = +fretSel.value; makeBoard(); if (!done) next(); });
    const accCb = h('input', { type: 'checkbox' });
    accCb.addEventListener('change', () => { naturalsOnly = !accCb.checked; });
    box.appendChild(strRow);
    box.appendChild(h('div.btn-row', fretSel, h('label.toggle', accCb, ' Include sharps and flats')));
    box.appendChild(h('div.btn-row', startBtn));
    box.appendChild(prompt);
    box.appendChild(boardBox);
    box.appendChild(info);
    box.appendChild(sb.el);
  }

  /* ------------------------------------------------ 3. name the note */
  function nameSection(box) {
    const sb = scoreboard('fret-name');
    let naturalsOnly = true, target = null, answered = true;
    const prompt = h('div.game-prompt', 'Press Start.');
    const opts = h('div.quiz-opts');
    const info = h('div.listen-status');
    const boardWrap = h('div');
    function next() {
      answered = false;
      const s = 1 + Math.floor(Math.random() * 6);
      let f, name;
      do { f = Math.floor(Math.random() * 13); name = T().noteName(F().midiAt(s, f)); } while (naturalsOnly && /#/.test(name));
      target = { string: s, fret: f, name, midi: F().midiAt(s, f) };
      clear(boardWrap);
      const mk = [{ string: s, fret: f, label: '?', cls: 'root' }];
      const wrapEl = h('div.fb-wrap', HG.Tab.fretboardSvg(mk, { frets: 12, width: 900, markR: 14 }));
      boardWrap.appendChild(wrapEl);
      boardWrap.appendChild(scrollHint());
      requestAnimationFrame(() => { wrapEl.scrollLeft = Math.max(0, (mk[0].x || 0) - wrapEl.clientWidth / 2); });
      prompt.textContent = `String ${target.string}, fret ${target.fret} — which note?`;
      const pool = (naturalsOnly ? NATURALS : ALL_NOTES).filter(n => n !== name);
      const choices = [name];
      while (choices.length < 4 && pool.length) choices.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
      choices.sort();
      clear(opts); clear(info);
      choices.forEach(c => opts.appendChild(h('button.btn', { onClick: () => answer(c) }, fmtKey(c))));
    }
    function answer(c) {
      if (answered) return; answered = true;
      A().pluck(target.midi, null, { velocity: 0.9 });
      if (c === target.name) { sb.right(); info.textContent = 'Yes — ' + fmtKey(target.name) + '.'; }
      else { sb.wrong(); info.textContent = 'It was ' + fmtKey(target.name) + '. (Count up from the open string: each fret is a half step.)'; }
      setTimeout(next, 1100);
    }
    const accCb = h('input', { type: 'checkbox' });
    accCb.addEventListener('change', () => { naturalsOnly = !accCb.checked; });
    box.appendChild(h('p', 'The reverse drill: a position lights up, you name it. Four choices, and you hear the note with each answer so the names tie to sounds.'));
    box.appendChild(h('div.btn-row', h('button.btn.primary', { onClick: () => { A().ensure(); next(); } }, 'Start'), h('label.toggle', accCb, ' Include sharps and flats')));
    box.appendChild(prompt);
    box.appendChild(boardWrap);
    box.appendChild(opts);
    box.appendChild(info);
    box.appendChild(sb.el);
  }

  /* ------------------------------------------------ 4. scale practice */
  function scaleArrangement(key, span) {
    const Th = T(), Fb = F(), Ar = HG.Arranger;
    const k = Th.parseKey(key);
    const pcs = Th.scalePcs(k.rootPc, k.isMinor ? 'minor' : 'major');
    const avail = [];
    for (let m = 40; m <= 69; m++) if (pcs.includes(Th.mod(m, 12))) avail.push(m);
    const roots = avail.filter(m => Th.mod(m, 12) === k.rootPc);
    let lo, hi;
    if (span === 'high') { hi = roots[roots.length - 1]; lo = hi - 12; }
    else if (span === 'full' && roots.length >= 2) { lo = roots[0]; hi = roots[roots.length - 1]; }
    else { lo = roots[0]; hi = lo + 12; }
    const up = avail.filter(m => m >= lo && m <= hi);
    const seq = up.concat(up.slice(0, -1).reverse());
    const pos = Ar.assignMelody(seq, { maxFret: 5 });
    const mi = Ar.meterInfo({ num: 4, den: 4 });
    const events = [], measures = [], systems = [];
    let sys = [];
    seq.forEach((midi, i) => {
      const mIdx = Math.floor(i / 4);
      if (i % 4 === 0) { measures.push({ index: mIdx, startTick: mIdx * 192, ticks: 192, offset: 0 }); sys.push(mIdx); if (sys.length === 4) { systems.push(sys); sys = []; } }
      const degree = pcs.indexOf(Th.mod(midi, 12)) + 1;
      events.push({ tick: i * 48, measure: mIdx, tickInMeasure: (i % 4) * 48, isMelody: true, chord: null,
        lyric: String(degree), notes: [{ string: pos[i].string, fret: pos[i].fret, midi, role: 'melody', finger: Fb.fingerFor(pos[i].string), velocity: 0.95, dur: 48 }] });
    });
    if (sys.length) systems.push(sys);
    // the last bar stays a full bar, with the final root held through it,
    // so a loop breathes for a moment instead of restarting early
    const lastEvent = events[events.length - 1];
    lastEvent.notes[0].dur = 192 - lastEvent.tickInMeasure;
    return { key, useFlats: Th.keyUsesFlats(k.root, k.isMinor), level: 0, meter: { num: 4, den: 4 }, meterInfo: mi, ticksPerMeasure: 192, pickupTicks: 0,
      measures, systems, totalTicks: (measures.length - 1) * 192 + last.ticks, tempo: 60, events, chordsUsed: [], melodyMidis: seq, missingBass: 0, maxFretUsed: 5, pcs, seq, pos };
  }

  function scaleSection(box) {
    const S = HG.Store;
    const st = S.game('scale-practice');
    let key = st.key || 'G', span = st.span || 'full';
    let arr = null, tabCtl = null;
    const tabWrap = h('div.tab-wrap');
    const boardWrap = h('div');
    const title = h('h3');
    box.appendChild(h('p', 'Pick a key and walk its scale up and down in first position. Listen first, then play along with the cursor, then mute the app (untick "melody" below is not needed here — just lower the volume) and let the click keep you honest. Say the note names out loud as you play: that is what welds the scale to the fretboard.'));
    const keySel = h('select');
    ['G', 'C', 'D', 'A', 'E', 'F', 'Am', 'Em', 'Dm'].forEach(kk => { const pk = T().parseKey(kk); keySel.appendChild(h('option', { value: kk, selected: kk === key }, fmtKey(pk.root) + (pk.isMinor ? ' minor' : ' major'))); });
    const spanSel = h('select');
    [['low', 'Low octave'], ['high', 'High octave'], ['full', 'Everything in reach']].forEach(([v, l]) => spanSel.appendChild(h('option', { value: v, selected: v === span }, l)));
    keySel.addEventListener('change', () => { key = keySel.value; st.key = key; S.save(); build(); });
    spanSel.addEventListener('change', () => { span = spanSel.value; st.span = span; S.save(); build(); });
    const tr = HG.UI.transport({ tempo: st.tempo || 60, minTempo: 30, maxTempo: 160, onTempo: t => { st.tempo = t; S.save(); }, onStop: () => tabCtl && tabCtl.setCursor(null) });
    const ladder = HG.UI.tempoLadder({ start: 40, goal: 120, current: st.tempo || 60, cleanRuns: st.runs || 0, onTempo: t => { st.tempo = t; tr.setTempo(t); S.save(); }, onRuns: r => { st.runs = r; S.save(); } });
    function build() {
      arr = scaleArrangement(key, span);
      const k = T().parseKey(key);
      const names = T().scaleNames(key);
      title.textContent = fmtKey(k.root) + (k.isMinor ? ' minor' : ' major') + ': ' + names.map(fmtKey).join(' ');
      clear(tabWrap);
      tabCtl = HG.Tab.render(arr, tabWrap, { showLyrics: true, showFingers: true, showBeats: false, showChords: false, beatWidth: Math.min(S.settings().beatWidth, 36) });
      clear(boardWrap);
      const marks = [];
      for (let s = 6; s >= 1; s--) for (let f = 0; f <= 5; f++) {
        const midi = F().midiAt(s, f);
        const pcIdx = arr.pcs.indexOf(T().mod(midi, 12));
        if (pcIdx < 0) continue;
        marks.push({ string: s, fret: f, label: String(pcIdx + 1), cls: pcIdx === 0 ? 'root' : '', midi });
      }
      const svg = HG.Tab.fretboardSvg(marks, { frets: 5, width: 470, fit: true });
      svg.querySelectorAll('.fb-mark').forEach((el, i) => el.addEventListener('click', () => { A().ensure(); A().pluck(marks[i].midi, null, { velocity: 0.9 }); }));
      boardWrap.appendChild(h('div.fb-wrap', svg));
      HG.Player.load(arr, { tempo: tr.tempo });
      HG.Player.setLoopAll(true);
      HG.Player.onTick = t => { if (tabCtl) tabCtl.setCursor(t == null || t < 0 ? null : t); };
      HG.Player.onEvent = i => { if (tabCtl) { tabCtl.highlightEvent(i, 'tab-hit'); setTimeout(() => tabCtl.unhighlightEvent(i, 'tab-hit'), 150); } };
      A().warm(arr.melodyMidis);
      tr.setPlaying(false);
    }
    box.appendChild(h('div.btn-row', h('span', 'Key: '), keySel, h('span', ' Range: '), spanSel));
    box.appendChild(title);
    box.appendChild(tr.el);
    box.appendChild(ladder.el);
    box.appendChild(tabWrap);
    box.appendChild(h('p.small.muted', 'The numbers under the tab are scale degrees: 1 is home (the root, red on the diagram below). Hear how 7 leans into 1 and how 1 feels finished.'));
    box.appendChild(boardWrap);
    box.appendChild(h('div.card', h('h3', 'How to practise a scale so it becomes music'),
      h('ul', [
        'Loop is on: the scale repeats until you stop it. Play along until you can do it with your eyes on your hands, not the screen.',
        'Alternate i and m on every note (walking fingers), thumb on strings 6–4. Never the same finger twice in a row.',
        'Three clean runs, then the tempo rises. Slow and even beats fast and lumpy.',
        'Then improvise: stay inside these notes, any order, any rhythm. Over a hymn in the same key, every one of these notes is a safe note.'
      ].map(t => h('li', t)))));
    build();
  }

  /* ------------------------------------------------ view */
  const SECTIONS = [
    { id: 'map', title: 'Note map', render: mapSection },
    { id: 'find', title: 'Find the note', render: findSection },
    { id: 'name', title: 'Name the note', render: nameSection },
    { id: 'scales', title: 'Scale practice', render: scaleSection }
  ];
  HG.views.fretboard = function (view, param) {
    const current = SECTIONS.find(s => s.id === param) || SECTIONS[0];
    view.appendChild(h('h1', 'Know the fretboard'));
    view.appendChild(h('p.muted', 'Where every note lives, and how to walk a scale through them. A few minutes of the games here pays off in every hymn.'));
    const seg = h('div.seg');
    SECTIONS.forEach(s => seg.appendChild(h('button' + (s === current ? '.active' : ''), { onClick: () => HG.navigate('fretboard', s.id) }, s.title)));
    view.appendChild(h('div.btn-row', seg));
    const box = h('div.card');
    current.render(box);
    view.appendChild(box);
  };
})();
