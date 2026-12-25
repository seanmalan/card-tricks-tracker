// ---- SUIT STORM (easter egg) ----
// A one-lane arcade game. Suits march toward your deck; pick a suit and
// fire to knock out the FRONT card when it matches. A wrong suit pulls the
// line a step closer. A card reaching the deck costs a life.
// Open it by tapping the ♠ logo 5 times quickly, or typing "deal".
(function () {
  const SUITS = ['♠', '♥', '♦', '♣'];
  const JOKER = '★';
  const LANE = 12;            // slots between the deck and the far edge
  const START_STEP_MS = 900;  // time for the line to advance one slot
  const MIN_STEP_MS = 190;
  const HITS_PER_WAVE = 15;
  const LIVES = 3;
  const BEST_KEY = 'suitstorm_best';

  let overlay, canvas, ctx, els = {};
  let state = null;
  let rafId = null;
  let colors = {};

  function readBest() {
    try { return parseInt(localStorage.getItem(BEST_KEY), 10) || 0; } catch { return 0; }
  }
  function saveBest(n) {
    try { localStorage.setItem(BEST_KEY, String(n)); } catch { /* private mode */ }
  }

  function newState() {
    return {
      phase: 'ready',      // ready | playing | paused | lost | over
      line: [],            // suits, front first
      front: LANE,         // slot of line[0]; 0 is the deck
      aim: 0,
      score: 0,
      best: readBest(),
      wave: 1,
      hits: 0,
      lives: LIVES,
      stepMs: START_STEP_MS,
      lastStep: 0,
      pauseUntil: 0,
      flashes: [],         // {slot, text, color, born}
      shake: 0,
    };
  }

  // ---- RULES ----
  function spawnSuit(s) {
    if (s.wave >= 2 && Math.random() < 0.06) return JOKER;
    return SUITS[Math.floor(Math.random() * SUITS.length)];
  }

  function step(s, now) {
    s.front -= 1;
    // Keep the line fed: a new card joins the tail while there's room.
    const tail = s.front + s.line.length;
    if (tail <= LANE - 1 && (s.line.length === 0 || Math.random() < 0.85)) {
      s.line.push(spawnSuit(s));
    }
    if (s.line.length === 0) s.front = LANE;
    if (s.line.length && s.front <= 0) loseLife(s, now);
  }

  function loseLife(s, now) {
    s.lives -= 1;
    s.shake = now;
    s.line = [];
    s.front = LANE;
    if (s.lives <= 0) {
      s.phase = 'over';
      if (s.score > s.best) { s.best = s.score; saveBest(s.best); }
    } else {
      s.pauseUntil = now + 900;
    }
  }

  function fire(s, now) {
    if (s.phase !== 'playing' || now < s.pauseUntil || !s.line.length) return;
    const target = s.line[0];
    const slot = s.front;
    if (target === JOKER || target === SUITS[s.aim]) {
      s.line.shift();
      s.front += 1;  // the next card back is now the front
      s.hits += 1;
      const pts = (target === JOKER ? 50 : 10) * s.wave;
      s.score += pts;
      if (s.score > s.best) { s.best = s.score; saveBest(s.best); }
      s.flashes.push({ slot, text: '+' + pts, color: colors.accent, born: now });
      if (s.hits % HITS_PER_WAVE === 0) {
        s.wave += 1;
        s.stepMs = Math.max(MIN_STEP_MS, Math.round(s.stepMs * 0.86));
        s.flashes.push({ slot: LANE / 2, text: 'WAVE ' + s.wave, color: colors.text, born: now, big: true });
      }
      if (!s.line.length) s.front = LANE;
    } else {
      s.front -= 1;  // wrong suit: the line lurches forward
      s.flashes.push({ slot, text: '✕', color: colors.red, born: now });
      if (s.front <= 0) loseLife(s, now);
    }
  }

  function cycleAim(s, dir) {
    s.aim = (s.aim + dir + SUITS.length) % SUITS.length;
  }

  // ---- LOOP ----
  function tick(now) {
    const s = state;
    if (s.phase === 'playing' && now >= s.pauseUntil) {
      if (!s.lastStep || s.lastStep < s.pauseUntil) s.lastStep = now;
      while (now - s.lastStep >= s.stepMs && s.phase === 'playing') {
        s.lastStep += s.stepMs;
        step(s, now);
      }
    }
    draw(now);
    updateHud();
    rafId = requestAnimationFrame(tick);
  }

  // ---- DRAWING ----
  function readColors() {
    const cs = getComputedStyle(document.documentElement);
    const v = (name, fallback) => (cs.getPropertyValue(name).trim() || fallback);
    colors = {
      bg: v('--surface2', '#1e1e1e'),
      lane: v('--border', '#333'),
      card: v('--surface', '#161616'),
      text: v('--text', '#eee'),
      text3: v('--text3', '#777'),
      accent: v('--accent', '#d4b06a'),
      red: v('--red', '#e5484d'),
    };
  }

  function sizeCanvas() {
    const w = Math.min(640, overlay.querySelector('.ss-box').clientWidth - 2);
    const h = Math.round(Math.max(150, Math.min(190, w * 0.3)));
    const dpr = window.devicePixelRatio || 1;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function suitColor(suit) {
    if (suit === JOKER) return colors.accent;
    return suit === '♥' || suit === '♦' ? colors.red : colors.text;
  }

  function drawCard(x, cy, cw, ch, suit, glow) {
    roundRect(x, cy - ch / 2, cw, ch, 5);
    ctx.fillStyle = colors.card;
    ctx.fill();
    ctx.lineWidth = glow ? 2 : 1;
    ctx.strokeStyle = glow ? colors.accent : colors.lane;
    ctx.stroke();
    ctx.fillStyle = suitColor(suit);
    ctx.font = `${Math.round(ch * 0.5)}px serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(suit, x + cw / 2, cy + 1);
  }

  function draw(now) {
    const s = state;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    const shakeAge = now - s.shake;
    const dx = shakeAge < 300 ? Math.sin(shakeAge / 20) * 6 * (1 - shakeAge / 300) : 0;

    ctx.save();
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = colors.bg;
    ctx.fillRect(0, 0, W, H);
    ctx.translate(dx, 0);

    const pad = 14;
    const deckW = Math.round(H * 0.42);
    const laneX = pad + deckW + 10;
    const slotW = (W - laneX - pad) / LANE;
    const cy = H / 2 + 6;
    const ch = Math.min(H * 0.42, slotW * 1.35);
    const cw = Math.min(slotW - 4, ch * 0.72);

    // Lane
    ctx.strokeStyle = colors.lane;
    ctx.setLineDash([4, 6]);
    ctx.beginPath();
    ctx.moveTo(laneX, cy + ch / 2 + 8);
    ctx.lineTo(W - pad, cy + ch / 2 + 8);
    ctx.stroke();
    ctx.setLineDash([]);

    // Deck with the current aim
    drawCard(pad, cy, deckW, deckW * 1.3 > H - 30 ? H - 30 : deckW * 1.3, SUITS[s.aim], true);
    ctx.fillStyle = colors.text3;
    ctx.font = '9px monospace';
    ctx.textAlign = 'center';
    ctx.fillText('AIM', pad + deckW / 2, 12);

    // Marching line, gliding between steps
    const playing = s.phase === 'playing' && now >= s.pauseUntil;
    const glide = playing ? Math.min(1, (now - s.lastStep) / s.stepMs) : 0;
    s.line.forEach((suit, i) => {
      const slot = s.front + i - glide * 0.6;
      if (slot > LANE - 0.4) return;
      const x = laneX + slot * slotW + (slotW - cw) / 2;
      drawCard(x, cy, cw, ch, suit, i === 0);
    });

    // Hit / miss flashes
    s.flashes = s.flashes.filter(f => now - f.born < 700);
    s.flashes.forEach(f => {
      const age = (now - f.born) / 700;
      ctx.globalAlpha = 1 - age;
      ctx.fillStyle = f.color;
      ctx.font = f.big ? 'bold 20px monospace' : 'bold 13px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(f.text, laneX + f.slot * slotW + slotW / 2, cy - ch / 2 - 8 - age * 18);
      ctx.globalAlpha = 1;
    });

    // Messages
    const msg = {
      ready: ['SUIT STORM', 'Space or Fire to deal'],
      paused: ['PAUSED', 'P or Fire to carry on'],
      over: ['GAME OVER', `Score ${s.score}  ·  Space or Fire to deal again`],
    }[s.phase];
    if (msg) {
      ctx.fillStyle = colors.bg;
      ctx.globalAlpha = 0.82;
      ctx.fillRect(laneX - 4, 0, W - laneX + 4, H);
      ctx.globalAlpha = 1;
      ctx.textAlign = 'center';
      ctx.fillStyle = colors.accent;
      ctx.font = 'bold 22px monospace';
      ctx.fillText(msg[0], laneX + (W - laneX) / 2, H / 2 - 8);
      ctx.fillStyle = colors.text3;
      ctx.font = '11px monospace';
      ctx.fillText(msg[1], laneX + (W - laneX) / 2, H / 2 + 16);
    }
    ctx.restore();
  }

  function updateHud() {
    const s = state;
    els.score.textContent = s.score;
    els.best.textContent = Math.max(s.best, s.score);
    els.wave.textContent = s.wave;
    els.lives.textContent = '♥'.repeat(Math.max(0, s.lives)) + '♡'.repeat(LIVES - Math.max(0, s.lives));
  }

  // ---- INPUT ----
  function primary() {
    const s = state, now = performance.now();
    if (s.phase === 'ready' || s.phase === 'over') {
      const best = Math.max(s.best, s.score);
      state = newState();
      state.best = best;
      state.phase = 'playing';
      state.pauseUntil = now + 400;
      return;
    }
    if (s.phase === 'paused') { s.phase = 'playing'; s.lastStep = now; return; }
    fire(s, now);
  }

  function togglePause() {
    const s = state;
    if (s.phase === 'playing') s.phase = 'paused';
    else if (s.phase === 'paused') { s.phase = 'playing'; s.lastStep = performance.now(); }
  }

  function onKey(e) {
    if (!overlay.classList.contains('open')) return;
    const k = e.key;
    if (k === 'Escape') { close(); }
    else if (k === ' ' || k === 'Enter') { primary(); }
    else if (k === 'ArrowUp' || k === 'ArrowRight' || k === 'w' || k === 'd') { cycleAim(state, 1); }
    else if (k === 'ArrowDown' || k === 'ArrowLeft' || k === 's' || k === 'a') { cycleAim(state, -1); }
    else if (k === '1' || k === '2' || k === '3' || k === '4') { state.aim = Number(k) - 1; }
    else if (k === 'p' || k === 'P') { togglePause(); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  // ---- OPEN / CLOSE ----
  function build() {
    overlay = document.createElement('div');
    overlay.className = 'ss-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-label', 'Suit Storm');
    overlay.innerHTML = `
      <div class="ss-box">
        <div class="ss-head">
          <div class="ss-title">Suit <em>Storm</em></div>
          <div class="ss-hud">
            <span>Score <b data-ss="score">0</b></span>
            <span>Best <b data-ss="best">0</b></span>
            <span>Wave <b data-ss="wave">1</b></span>
            <span class="ss-lives" data-ss="lives"></span>
          </div>
          <button class="btn btn-sm ss-close" aria-label="Close">✕</button>
        </div>
        <canvas class="ss-canvas"></canvas>
        <div class="ss-controls">
          <div class="ss-suits">
            ${SUITS.map((s, i) => `<button class="btn ss-suit${s === '♥' || s === '♦' ? ' ss-red' : ''}" data-aim="${i}" aria-label="Aim ${s}">${s}</button>`).join('')}
          </div>
          <button class="btn btn-primary ss-fire">Fire</button>
        </div>
        <div class="ss-help">Match the front card's suit and fire. A wrong suit pulls the line closer. ★ clears with any suit.
          <span class="ss-keys">Keys: ↑↓ or 1–4 pick a suit · Space fires · P pauses · Esc closes</span></div>
      </div>`;
    document.body.appendChild(overlay);
    canvas = overlay.querySelector('.ss-canvas');
    ctx = canvas.getContext('2d');
    ['score', 'best', 'wave', 'lives'].forEach(k => { els[k] = overlay.querySelector(`[data-ss="${k}"]`); });
    overlay.querySelector('.ss-close').addEventListener('click', close);
    overlay.querySelector('.ss-fire').addEventListener('click', primary);
    overlay.querySelectorAll('.ss-suit').forEach(b => b.addEventListener('click', () => {
      state.aim = Number(b.dataset.aim);
    }));
    canvas.addEventListener('click', primary);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', () => { if (overlay.classList.contains('open')) sizeCanvas(); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && state && state.phase === 'playing') state.phase = 'paused';
    });
  }

  function open() {
    if (!overlay) build();
    if (overlay.classList.contains('open')) return;
    readColors();
    state = newState();
    overlay.classList.add('open');
    sizeCanvas();
    rafId = requestAnimationFrame(tick);
  }

  function close() {
    if (!overlay) return;
    overlay.classList.remove('open');
    cancelAnimationFrame(rafId);
    if (state && state.score > state.best) saveBest(state.score);
  }

  // ---- SECRET TRIGGERS ----
  function isTyping(el) {
    return el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  }

  let typed = '';
  document.addEventListener('keydown', (e) => {
    if ((overlay && overlay.classList.contains('open')) || isTyping(e.target) || e.key.length !== 1) return;
    typed = (typed + e.key.toLowerCase()).slice(-4);
    if (typed === 'deal') { typed = ''; open(); }
  });

  let taps = [];
  document.addEventListener('click', (e) => {
    if (!e.target.closest('header .logo')) return;
    const now = Date.now();
    taps = taps.filter(t => now - t < 2000).concat(now);
    if (taps.length >= 5) { taps = []; open(); }
  });

  window.SuitStorm = { open, close };
})();
