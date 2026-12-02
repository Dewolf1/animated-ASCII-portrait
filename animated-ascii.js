/*
 * Animated ASCII Portrait
 * ---------------------
 * Turns a photo into ASCII characters on a <canvas> and brings it to life in a
 * cinematic full-window scene: a camera pull-back reveal, breathing, swaying hair,
 * blinking eyes that follow your cursor, a drifting ASCII backdrop with a beam
 * of light, film grain, a soft spotlight under the cursor, and click ripples.
 *
 * Plain JavaScript, no libraries, no build step. MIT licensed.
 */
(() => {
  "use strict";

  // ---------- Settings you can tweak ----------
  // Light → dense. Plain keyboard characters, sorted by how much "ink" they use.
  const RAMP = "  .:-~=+*?!7%8@0";   // a space means "leave this spot black"
  const BG_RAMP = " .,:;~-";           // characters for the drifting backdrop
  const SCRAMBLE = "!<>-_\\/[]{}=+*^?#%@$&01";
  const FONT = "'Courier New', ui-monospace, Menlo, monospace";
  const CHAR_ASPECT = 0.6;             // monospace glyph width ÷ height
  const CHAR_SIZE = 8.5;               // particle spacing in px: smaller = sharper detail
  const REVEAL_SECONDS = 8.2;
  const DRONE_STEP1_DUR = 2.2;         // Step 1: ground launch -> rotating 3D globe
  const DRONE_STEP2_DUR = 2.7;         // Step 2: 3D globe -> portrait formation
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const canvas = document.getElementById("portrait");
  const ctx = canvas.getContext("2d");

  let settings = window.PORTRAIT_SETTINGS || {};
  let theme = localStorage.getItem("ascii-theme") || "dark"; // "dark" | "paper"
  let image = null;
  let cells = [];        // every visible character of the portrait
  let grid = [];         // grid[row][col] -> cell or null
  let eyes = [];
  let cols = 0, rows = 0, cellW = 0, cellH = 0, offsetX = 0, offsetY = 0;
  let stage = { x: 0, y: 0, w: 0, h: 0 };   // the scene area (the whole window)
  let bg = { cols: 0, rows: 0, w: 0, h: 0, skip: null };
  let mouseRadius = 180;
  let grain = null;
  let startTime = performance.now();
  let debug = false;

  // Mouse: raw position, a smoothed position that glides after it, and a 0..1
  // "presence" that fades in and out so the effect never pops.
  const mouse = { x: 0, y: 0, sx: 0, sy: 0, active: false, presence: 0 };
  const gaze = { x: 0, y: 0 };
  const ripples = [];
  const hearts = [];
  let loveBurstStage = 0;
  let nextHeartTime = 0;
  let questionShown = false;
  const LOVE_START = REVEAL_SECONDS + 0.6;
  const QUESTION_START = LOVE_START + 3.4;
  const HEART_COLORS = ["#ff3b6b", "#ff6b9d", "#ff1e56", "#ff85a1", "#ff4d79", "#ffb3c6"];
  const dust = Array.from({ length: 90 }, () => ({
    x: Math.random(), y: Math.random(), s: 0.2 + Math.random() * 0.8, p: Math.random() * 6.28,
  }));

  // Pre-rendered soft glow sprite for fast, silky-smooth particle halos.
  const glowSprite = document.createElement("canvas");
  glowSprite.width = glowSprite.height = 32;
  {
    const gctx = glowSprite.getContext("2d");
    const g = gctx.createRadialGradient(16, 16, 1, 16, 16, 16);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.45, "rgba(255,255,255,0.45)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    gctx.fillStyle = g;
    gctx.fillRect(0, 0, 32, 32);
  }

  // ---------- Sweet, warm Web Audio (felt-piano / music-box timbre) ----------
  let audioCtx = null, audioBus = null, soundOn = true, musicTimer = null, noteStep = 0;
  const MELODY = [
    349.23, 440.00, 523.25, 659.25, 523.25, 440.00,   // Fmaj7
    392.00, 493.88, 587.33, 659.25, 587.33, 493.88,   // G6
    329.63, 392.00, 493.88, 659.25, 493.88, 392.00,   // Em7
    293.66, 349.23, 440.00, 523.25, 440.00, 349.23,   // Dm7
  ];
  function ensureAudio() {
    if (!soundOn) return null;
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
      const master = audioCtx.createGain();
      master.gain.value = 0.28;
      const lpf = audioCtx.createBiquadFilter();
      lpf.type = "lowpass";
      lpf.frequency.value = 1350;
      lpf.Q.value = 0.6;
      const delay = audioCtx.createDelay();
      delay.delayTime.value = 0.32;
      const fb = audioCtx.createGain();
      fb.gain.value = 0.28;
      const echoLpf = audioCtx.createBiquadFilter();
      echoLpf.type = "lowpass";
      echoLpf.frequency.value = 850;
      lpf.connect(master);
      lpf.connect(delay);
      delay.connect(echoLpf);
      echoLpf.connect(fb);
      fb.connect(delay);
      echoLpf.connect(master);
      master.connect(audioCtx.destination);
      audioBus = lpf;
    }
    if (audioCtx.state === "suspended") audioCtx.resume().catch(() => {});
    if (!musicTimer && image) {
      musicTimer = setInterval(() => {
        if (soundOn && image && !document.hidden) {
          playWarmNote(MELODY[noteStep % MELODY.length], 0.14, 2.2);
          noteStep++;
        }
      }, 640);
    }
    return audioCtx;
  }
  function playWarmNote(freq, vol = 0.18, dur = 2.0) {
    if (!soundOn) return;
    const ctxA = ensureAudio();
    if (!ctxA || !audioBus || ctxA.state !== "running") return;
    const now = ctxA.currentTime;
    const g = ctxA.createGain();
    g.gain.setValueAtTime(0.0001, now);
    g.gain.linearRampToValueAtTime(vol, now + 0.035);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    g.connect(audioBus);

    for (const [type, detune, amp] of [["sine", -3, 0.7], ["sine", 3, 0.7], ["triangle", 0, 0.14]]) {
      const osc = ctxA.createOscillator();
      const og = ctxA.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      osc.detune.value = detune;
      og.gain.value = amp;
      osc.connect(og);
      og.connect(g);
      osc.start(now);
      osc.stop(now + dur + 0.05);
    }
  }
  function playLoveChord() {
    [349.23, 440.00, 523.25, 659.25, 783.99].forEach((f, idx) => {
      setTimeout(() => playWarmNote(f, 0.17, 2.8), idx * 95);
    });
  }

  // ---------- Helpers ----------
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const easeOut = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
  const hash = (a, b, c = 0) => {
    const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };

  // Assign multi-step drone-show launch, 3D-globe staging, flight arc, and hover parameters.
  function initDrone(cell, fdNorm) {
    const { c, r } = cell;
    cell.step1Delay = 0.15 + (1 - r / rows) * 0.75 + hash(c, r, 3) * 0.55;
    cell.step2Delay = 4.2 + clamp(fdNorm, 0, 1) * 2.1 + hash(c, r, 4) * 0.65;
    cell.step1Dur = DRONE_STEP1_DUR + hash(r, c, 5) * 0.5;
    cell.step2Dur = DRONE_STEP2_DUR + hash(r, c, 6) * 0.7;
    cell.startX = offsetX + (hash(c, r, 11) * 1.2 - 0.1) * cols * cellW;
    cell.startY = stage.h + 15 + hash(c, r, 12) * 80;
    // Intermediate 3D sphere coordinates (theta, phi) for the rotating sky-globe formation.
    cell.sphereTheta = hash(c, r, 18) * 6.283;
    cell.spherePhi = Math.acos(2 * hash(c, r, 19) - 1);
    cell.arcX = (hash(c, r, 13) - 0.5) * stage.w * 0.2;
    cell.arcY = -Math.abs(hash(c, r, 14)) * stage.h * 0.16;
    cell.hoverPhaseX = hash(c, r, 15) * 6.283;
    cell.hoverPhaseY = hash(c, r, 16) * 6.283;
    cell.hoverSpeed = 0.7 + hash(c, r, 17) * 0.7;
  }

  // Is point (x, y) inside the polygon [[x, y], ...]?
  const pointInPoly = (x, y, poly) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };

  // ---------- Layout: the portrait framed inside the window ----------
  function build() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = window.innerWidth, H = window.innerHeight;
    canvas.width = W * dpr; canvas.height = H * dpr;
    canvas.style.width = W + "px"; canvas.style.height = H + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    stage = { x: 0, y: 0, w: W, h: H };
    if (!image) return;

    // The scene fills the whole window: no bars or frame, the backdrop runs edge to edge.
    stage = { x: 0, y: 0, w: W, h: H };

    // Portrait fills the frame height and runs off the bottom edge, like a film close-up.
    const imgAspect = image.width / image.height;
    const charSize = W < 768 ? 7.5 : CHAR_SIZE;
    const portraitH = W >= H ? stage.h * (imgAspect > 1 ? 1.0 : 1.1) : Math.min(stage.h * 0.9, (stage.w * 0.96) / imgAspect);
    rows = clamp(Math.round(portraitH / charSize), 48, 130);   // crisp detailed characters on mobile & desktop
    cols = Math.round((rows * imgAspect) / CHAR_ASPECT);
    cellH = portraitH / rows; cellW = cellH * CHAR_ASPECT;
    offsetX = stage.x + (stage.w - cols * cellW) / 2;
    offsetY = W >= H ? stage.y + stage.h * 0.04 : stage.y + (stage.h - rows * cellH) / 2;
    mouseRadius = Math.max(100, stage.h * 0.16);

    // Shrink the photo to one pixel per character and read the pixels.
    const off = document.createElement("canvas");
    off.width = cols; off.height = rows;
    const octx = off.getContext("2d", { willReadFrequently: true });
    octx.imageSmoothingQuality = "high";
    octx.drawImage(image, 0, 0, cols, rows);
    const px = octx.getImageData(0, 0, cols, rows).data;
    const lumAt = (c, r) => {
      const j = (clamp(r, 0, rows - 1) * cols + clamp(c, 0, cols - 1)) * 4;
      return (0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2]) / 255;
    };
    const localMean = (c, r) => {
      let sum = 0, n = 0;
      for (let y = r - 2; y <= r + 2; y++) for (let x = c - 4; x <= c + 4; x++) { sum += lumAt(x, y); n++; }
      return sum / n;
    };

    // Background = transparent pixels, plus near-white pixels connected to the
    // top/upper-side borders (flood fill), so plain white backdrops disappear without eating white shirts.
    const isBackdrop = (c, r) => {
      const j = (r * cols + c) * 4;
      if (px[j + 3] < 200) return true;
      const sat = Math.max(px[j], px[j + 1], px[j + 2]) - Math.min(px[j], px[j + 1], px[j + 2]);
      return lumAt(c, r) > 0.88 && sat < 22;
    };
    const bgMask = new Uint8Array(cols * rows);
    const stack = [];
    for (let c = 0; c < cols; c++) stack.push(c, 0);
    for (let r = 0; r < Math.floor(rows * 0.72); r++) stack.push(0, r, cols - 1, r);
    while (stack.length) {
      const r = stack.pop(), c = stack.pop();
      if (c < 0 || r < 0 || c >= cols || r >= rows || bgMask[r * cols + c] || !isBackdrop(c, r)) continue;
      bgMask[r * cols + c] = 1;
      stack.push(c + 1, r, c - 1, r, c, r + 1, c, r - 1);
    }
    const bgAt = (c, r) => c < 0 || r < 0 || c >= cols || r >= rows ? r < rows : bgMask[r * cols + c];

    const hand = settings.hand && settings.hand.length > 2 ? settings.hand : null;
    const fingers = (settings.fingers || []).map((line) => line.map(([x, y]) => [x * cols, y * rows]));
    // Distance from cell (c, r) to a finger line, plus position along it (0..1).
    const distToLine = (c, r, pts) => {
      let best = 1e9, bestU = 0, total = 0, run = 0;
      for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
        const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy, len = Math.sqrt(len2);
        const k = clamp(((c - ax) * dx + (r - ay) * dy) / len2, 0, 1);
        const d = Math.hypot((ax + dx * k - c) * CHAR_ASPECT, ay + dy * k - r);
        if (d < best) { best = d; bestU = (run + k * len) / total; }
        run += len;
      }
      return [best, bestU];
    };

    const face = settings.face || { x: 0.5, y: 0.35, w: 0.22, h: 0.28 };
    const fcx = face.x * cols, fcy = face.y * rows;
    cells = []; grid = Array.from({ length: rows }, () => new Array(cols).fill(null));

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = (r * cols + c) * 4;
        // Skip the background, and trim one cell off its edge to remove halos.
        if (bgAt(c, r) || bgAt(c - 1, r) || bgAt(c + 1, r) || bgAt(c, r - 1) || bgAt(c, r + 1)) continue;
        const R = px[i], G = px[i + 1], B = px[i + 2];
        // Brightness, with local contrast boosted so hair strands and features pop.
        const base = lumAt(c, r);
        const detail = base - localMean(c, r);
        const inHand = hand && pointInPoly(c / cols, r / rows, hand);
        const lum = clamp(base + detail * 1.6, 0, 1);

        const cell = { c, r, R, G, B, lum };
        // Face oval distance (1 = on the edge). Hair = darker cells outside the face.
        const fd = Math.hypot((c - fcx) / (face.w * cols), (r - fcy) / (face.h * rows));
        const onBody = (settings.body || []).some((poly) => pointInPoly(c / cols, r / rows, poly));
        cell.hair = fd > 1 && lum < 0.33 && !onBody ? clamp((fd - 1) * 1.4, 0, 1) * smooth(fcy - face.h * rows, rows * 0.7, r) : 0;
        cell.body = r / rows;   // 0 at the top → 1 at the bottom (used for breathing)
        // Drone show: Step 1 (ground -> sky canopy), Step 2 (face), Step 3 (outer portrait).
        initDrone(cell, fd / 3.2);
        cell.seed = hash(r, c, 7);
        if (inHand && fingers.length) {
          // Find the nearest finger line (distance in character heights) and how far along it we are.
          let d1 = 1e9, d2 = 1e9, best = -1, along = 0;
          fingers.forEach((line, fi) => {
            const [d, u] = distToLine(c, r, line);
            if (d < d1) { d2 = d1; d1 = d; best = fi; along = u; } else if (d < d2) d2 = d;
          });
          if (d1 < 2.2) {
            cell.finger = best;                 // which finger (0 = index)
            cell.along = along;                 // 0 at the knuckle → 1 at the tip
            cell.crease = d2 - d1 < 0.6;        // halfway between two fingers = the gap
            cell.core = d1 < 0.7;               // the middle of the finger
          }
        }
        if (cell.hair) {
          // Split hair into thin strands that follow the hair's gentle curve.
          // Every strand gets its own speed, swing and timing so they move independently.
          const strand = Math.floor((c + Math.sin(r * 0.08) * 2.5) / 1.5);
          cell.sPhase = hash(strand, 1) * 6.283;
          cell.sSpeed = 0.6 + hash(strand, 2) * 0.8;
          // Only some strands catch the wind: about 1 in 4, plus loose strands at the outer
          // edge on the windward side. The rest stay almost still, like real hair.
          // (worked out below, once we know which cells are at the edge)
          cell.strand = strand;
          cell.windSide = smooth(face.x - 0.05, face.x + 0.3, c / cols);   // 0 = sheltered side
        }
        cells.push(cell);
        grid[r][c] = cell;
      }
    }

    // Backdrop grid: bigger, faint characters. Skip spots hidden behind the portrait.
    bg.h = cellH * 2; bg.w = bg.h * CHAR_ASPECT;
    bg.cols = Math.ceil(stage.w / bg.w); bg.rows = Math.ceil(stage.h / bg.h);
    bg.skip = new Uint8Array(bg.cols * bg.rows);
    for (let r = 0; r < bg.rows; r++) for (let c = 0; c < bg.cols; c++) {
      const gc = Math.floor((stage.x + (c + 0.5) * bg.w - offsetX) / cellW);
      const gr = Math.floor((stage.y + (r + 0.5) * bg.h - offsetY) / cellH);
      if (grid[gr] && grid[gr][gc]) bg.skip[r * bg.cols + c] = 1;
    }

    // Stretch the tones so the darkest 3% and brightest 3% use the full ramp.
    const sorted = cells.map((k) => k.lum).sort((a, b) => a - b);
    const lo = sorted[Math.floor(sorted.length * 0.03)] || 0, hi = sorted[Math.floor(sorted.length * 0.97)] || 1;
    for (const k of cells) if (!k.hand) k.lum = clamp((k.lum - lo) / (hi - lo || 1), 0, 1);

    // Feather: how many cells each character is from the background (or the photo's edge).
    // Scaled to grid size so small mobile portraits stay crisp and bright.
    const FEATHER = clamp(Math.round(Math.min(cols, rows) * 0.08), 3, 7);
    const dist = new Float32Array(cols * rows).fill(FEATHER);
    const queue = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (bgMask[i]) { dist[i] = 0; queue.push(i); }
      else {
        const edge = Math.min(c + 1, cols - c, r + 1, rows - r);   // distance to the photo's border
        if (edge < FEATHER) { dist[i] = edge; queue.push(i); }
      }
    }
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q], c = i % cols, r = (i / cols) | 0, d = dist[i] + 1;
      if (d >= FEATHER) continue;
      for (const j of [c > 0 ? i - 1 : -1, c < cols - 1 ? i + 1 : -1, r > 0 ? i - cols : -1, r < rows - 1 ? i + cols : -1]) {
        if (j >= 0 && dist[j] > d) { dist[j] = d; queue.push(j); }
      }
    }
    for (const k of cells) {
      const f = smooth(0, FEATHER, dist[k.r * cols + k.c]);
      k.fade = f;
      if (k.hair) {
        const loose = f < 0.9;
        const active = hash(k.strand, 4) > 0.75 || (loose && hash(k.strand, 5) > 0.4);
        k.sAmp = active ? (0.6 + hash(k.strand, 3) * 0.9) * (0.3 + 0.7 * k.windSide) : 0.08;
      }
    }

    addFlyaways();
    applyTheme();
    buildEyes();
  }

  // Flyaway hairs: thin strands that reach out over the photo's white background.
  // They are only a pixel or two wide, so we look at the photo in finer detail (4×4 samples
  // per character), measure how much of each background spot is covered by dark hair, and
  // work out which way the strand runs so it can be drawn as - / | \ .
  function addFlyaways() {
    const SUB = 4, w = cols * SUB, h = rows * SUB;
    const hi = document.createElement("canvas");
    hi.width = w; hi.height = h;
    const hctx = hi.getContext("2d", { willReadFrequently: true });
    hctx.drawImage(image, 0, 0, w, h);
    const d = hctx.getImageData(0, 0, w, h).data;
    const dark = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const j = i * 4;
      if (d[j + 3] < 128) continue;
      if ((0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]) / 255 < 0.8) dark[i] = 1;
    }
    const face = settings.face || { x: 0.5 };
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (grid[r][c]) continue;   // already a normal character
        // Skip spots touching the hair's solid edge, otherwise the edge itself would be traced
        // as an outline. Real flyaways reach further out than that.
        let touching = false;
        for (let y = r - 1; y <= r + 1 && !touching; y++) for (let x = c - 1; x <= c + 1; x++) if (grid[y]?.[x]) { touching = true; break; }
        if (touching) continue;
        // How much of this spot is hair, and the average hair colour.
        let n = 0, R = 0, G = 0, B = 0;
        for (let y = r * SUB; y < (r + 1) * SUB; y++) for (let x = c * SUB; x < (c + 1) * SUB; x++) {
          const i = y * w + x;
          if (dark[i]) { n++; R += d[i * 4]; G += d[i * 4 + 1]; B += d[i * 4 + 2]; }
        }
        const cover = n / (SUB * SUB);
        if (cover < 0.06 || cover > 0.55) continue;   // thin strands only, not solid hair
        // Direction of the strand: spread of dark samples in a 3×3-character window.
        let m = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
        for (let y = (r - 1) * SUB; y < (r + 2) * SUB; y++) for (let x = (c - 1) * SUB; x < (c + 2) * SUB; x++) {
          if (x < 0 || y < 0 || x >= w || y >= h || !dark[y * w + x]) continue;
          const X = x * CHAR_ASPECT, Y = y;   // undo the narrow character shape
          m++; sx += X; sy += Y; sxx += X * X; syy += Y * Y; sxy += X * Y;
        }
        const mx = sx / m, my = sy / m;
        const cxx = sxx / m - mx * mx, cyy = syy / m - my * my, cxy = sxy / m - mx * my;
        const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);           // strand direction
        const spread = Math.sqrt((cxx - cyy) ** 2 + 4 * cxy * cxy) / (cxx + cyy + 1e-6);
        let ch = "~";
        if (spread > 0.35) {
          const a = ((angle % Math.PI) + Math.PI) % Math.PI;          // 0..π, y points down
          ch = a < Math.PI / 8 || a > (7 * Math.PI) / 8 ? "-" : a < (3 * Math.PI) / 8 ? "\\" : a < (5 * Math.PI) / 8 ? "|" : "/";
        }
        const strand = Math.floor((c + Math.sin(r * 0.08) * 2.5) / 1.5);
        const flyCell = {
          c, r, R: R / n, G: G / n, B: B / n, lum: 0.3, wisp: ch,
          fade: clamp(cover * 2.2, 0.25, 0.85),          // thin strands are faint
          hair: 1, strand, body: r / rows,
          sPhase: hash(strand, 1) * 6.283, sSpeed: 0.6 + hash(strand, 2) * 0.8,
          // Flyaways always catch the wind, more on the windward side.
          sAmp: (0.7 + hash(strand, 3) * 0.8) * (0.4 + 0.6 * smooth(face.x - 0.05, face.x + 0.3, c / cols)),
          seed: hash(r, c, 7),
        };
        initDrone(flyCell, 0.95);
        cells.push(flyCell);
      }
    }
  }

  // Character + colour for every cell depend on the theme.
  function applyTheme() {
    document.body.dataset.theme = theme;
    for (const cell of cells) {
      const { lum, R, G, B } = cell;
      // High contrast: shadows thin out, skin and highlights become bright solid glyphs.
      const n = clamp(((theme === "dark" ? lum : 1 - lum) - 0.04) / 0.92, 0, 1);
      // Dark hair still gets light strokes; edge characters get lighter so the outline dissolves.
      const ink = (0.2 + 0.8 * Math.pow(n, 0.85)) * (0.45 + 0.55 * cell.fade);
      cell.ink = ink;
      cell.ch = cell.wisp || RAMP[clamp(Math.round(ink * (RAMP.length - 1)), 0, RAMP.length - 1)];

      // Colour: vibrant photo colour, high contrast and bright highlights.
      const grey = (R + G + B) / 3, sat = 1.55;
      let r = grey + (R - grey) * sat, g = grey + (G - grey) * sat, b = grey + (B - grey) * sat;
      const m = Math.max(r, g, b, 1);
      const value = theme === "dark" ? 155 + ink * 100 : 100 - ink * 95;
      r = clamp((r / m) * value, 0, 255) | 0; g = clamp((g / m) * value, 0, 255) | 0; b = clamp((b / m) * value, 0, 255) | 0;
      cell.color = `rgb(${r},${g},${b})`;
    }
    // Film grain texture, made once.
    grain = document.createElement("canvas");
    grain.width = grain.height = 160;
    const g = grain.getContext("2d");
    const img = g.createImageData(160, 160);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = Math.random() * 255;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    grain = ctx.createPattern(grain, "repeat");
  }

  // Collect the cells inside each eye so we can blink and move the pupils.
  function buildEyes() {
    eyes = (settings.eyes || []).map((e) => {
      const cx = e.x * cols, cy = e.y * rows, rx = (e.w * cols) / 2, ry = Math.max((e.h * rows) / 2, 1.5);
      const list = [];
      for (let r = Math.floor(cy - ry); r <= Math.ceil(cy + ry); r++) {
        for (let c = Math.floor(cx - rx); c <= Math.ceil(cx + rx); c++) {
          const cell = grid[r] && grid[r][c];
          if (!cell) continue;
          const u = (c - cx) / rx, v = (r - cy) / ry;
          if (u * u + v * v <= 1) { cell.eye = { u, v }; list.push(cell); }
        }
      }
      // Eyelid colour = skin just above the eye.
      const lid = grid[Math.round(cy - ry - 1.5)]?.[Math.round(cx)] || list[0];
      for (const cell of list) cell.eye.lid = lid;
      return { cells: list, cx, cy, rx, ry };
    });
  }

  // 0 = open, 1 = closed. Blinks every few seconds, sometimes twice.
  function blinkAmount(t) {
    const period = 4.2;
    const n = Math.floor(t / period);
    const local = t - n * period - hash(n, 3) * 1.5;
    const one = (x) => (x > 0 && x < 0.22 ? Math.sin((x / 0.22) * Math.PI) : 0);
    return Math.max(one(local), hash(n, 9) > 0.7 ? one(local - 0.3) : 0);
  }

  // ---------- Draw one frame ----------
  function frame(now) {
    requestAnimationFrame(frame);
    const W = window.innerWidth, H = window.innerHeight;
    const t = (now - startTime) / 1000;
    const motion = calib && !calib.done ? 0 : 1;   // hold still during set-up
    const dark = theme === "dark";
    const S = stage;

    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.beginPath(); ctx.rect(S.x, S.y, S.w, S.h); ctx.clip();
    ctx.fillStyle = dark ? "#050505" : "#f2f2f2";
    ctx.fillRect(S.x, S.y, S.w, S.h);
    if (!cells.length) { ctx.restore(); return; }

    // Smooth mouse: glide toward the pointer, fade in/out.
    mouse.sx += (mouse.x - mouse.sx) * 0.14;
    mouse.sy += (mouse.y - mouse.sy) * 0.14;
    mouse.presence += ((mouse.active ? 1 : 0) - mouse.presence) * 0.06;

    drawBackdrop(t, motion, dark);

    // Camera: starts wide to watch the stepped drone swarm launch and assemble,
    // then gently pushes in with a slow drift.
    const face = settings.face || { x: 0.5, y: 0.35 };
    const intro = easeOut(t / (REVEAL_SECONDS + 0.8));
    const fx = offsetX + face.x * cols * cellW;
    const fy = offsetY + face.y * rows * cellH;
    const zoom = (1 - (1 - intro) * 0.12 * motion) *
                 (1 + motion * 0.05 * smooth(REVEAL_SECONDS, REVEAL_SECONDS + 5, t) * (0.5 - 0.5 * Math.cos(t * 0.14)));
    const driftX = Math.sin(t * 0.21) * 8 * motion, driftY = Math.cos(t * 0.17) * 5 * motion;
    const breathe = Math.sin(t * 1.25) * motion;  // ~12 breaths a minute
    ctx.save();
    ctx.translate(fx + driftX, fy + driftY);
    ctx.scale(zoom, zoom);
    ctx.translate(-fx, -fy);

    // Screen → portrait space (so the cursor lines up even while zoomed).
    const toWorld = (sx, sy) => [(sx - fx - driftX) / zoom + fx, (sy - fy - driftY) / zoom + fy];
    const [mx, my] = toWorld(mouse.sx, mouse.sy);
    const R = mouseRadius / zoom, pres = mouse.presence;

    // Soft spotlight under the cursor.
    if (pres > 0.01) {
      const spot = ctx.createRadialGradient(mx, my, 0, mx, my, R * 1.3);
      spot.addColorStop(0, dark ? `rgba(255,255,255,${0.12 * pres})` : `rgba(255,255,255,${0.5 * pres})`);
      spot.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = spot;
      ctx.fillRect(mx - R * 1.3, my - R * 1.3, R * 2.6, R * 2.6);
    }

    // Eyes follow the cursor (or wander when idle).
    const eyeMidX = offsetX + (eyes.length ? eyes.reduce((s, e) => s + e.cx, 0) / eyes.length : 0) * cellW;
    const eyeMidY = offsetY + (eyes.length ? eyes[0].cy : 0) * cellH;
    const wanderX = Math.sin(t * 0.4) * 0.4, wanderY = Math.sin(t * 0.3) * 0.2;
    const targetX = wanderX + (clamp((mx - eyeMidX) / 300, -1, 1) - wanderX) * pres;
    const targetY = wanderY + (clamp((my - eyeMidY) / 300, -1, 1) - wanderY) * pres;
    gaze.x += (targetX - gaze.x) * 0.08; gaze.y += (targetY - gaze.y) * 0.08;
    const blink = blinkAmount(t);
    const wind = settings.wind || { x: 1, y: 0 };
    const chestX = offsetX + cols * cellW * 0.5;

    for (let i = ripples.length - 1; i >= 0; i--) if (t - ripples[i].t > 2.5) ripples.splice(i, 1);
    const rippleWorld = ripples.map((rp) => { const [x, y] = toWorld(rp.x, rp.y); return { x, y, age: t - rp.t }; });

    ctx.font = `bold ${cellH * 1.1}px ${FONT}`;
    ctx.textBaseline = "top";
    let lastColor = "", lastAlpha = -1;
    const glowing = [];   // characters to re-draw with a light overlay

    const cubicEase = (u) => (u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2);

    for (const cell of cells) {
      // Multi-step drone takeoff:
      // Step 1: Ground staging -> Sky canopy constellation
      // Step 2 & 3: Sky canopy -> Face & eyes first, then hair & outer portrait
      const skipFlight = calib && !calib.done;
      const t1 = skipFlight ? 1 : clamp((t - cell.step1Delay) / cell.step1Dur, 0, 1);
      const t2 = skipFlight ? 1 : clamp((t - cell.step2Delay) / cell.step2Dur, 0, 1);
      if (!skipFlight && t < 0.05) continue;
      const e1 = cubicEase(t1), e2 = cubicEase(t2);
      const inFlight = (t1 > 0 && t1 < 1) || (t2 > 0 && t2 < 1);

      let ch = cell.ch, color = cell.color, alpha = cell.fade;
      if (t1 === 0) {
        // Step 0: Ground standby LED pulsing before launch.
        alpha *= 0.25 + 0.15 * Math.sin(t * 4 + cell.seed * 20);
        ch = ".";
      } else if (t2 < 0.92) {
        // In Step 1 (sky canopy) or Step 2/3 (locking into formation): glowing drone dot/glyph.
        alpha *= 0.45 + 0.55 * Math.max(e1 * 0.7, e2);
        ch = t2 < 0.65 ? "•" : SCRAMBLE[(Math.floor(t * 24 + cell.seed * 100)) % SCRAMBLE.length];
      }

      let x = offsetX + cell.c * cellW;
      let y = offsetY + cell.r * cellH;
      let glow = 0;

      // Shoulders rise and fall a little with each breath.
      const lower = smooth(0.45, 1, cell.body);
      y -= breathe * 3.2 * lower;
      x += (x - chestX) * 0.006 * breathe * lower + Math.sin(t * 0.55) * 1.6 * lower * motion;

      // Hair sways like it is caught in a soft breeze.
      if (cell.hair) {
        const w = cell.hair * motion * cell.sAmp;
        const sp = cell.sSpeed, ph = cell.sPhase;
        const gust = Math.pow(0.5 + 0.5 * Math.sin(t * sp + ph - cell.r * 0.09), 2);   // 0..1
        const flutter = Math.sin(t * sp * 3.1 + cell.r * 0.35 + ph * 2) * 0.25;
        x += (wind.x * gust * 2.4 + flutter) * w * cellW;
        y += (wind.y * gust * 2.4) * w * cellH * 0.6;
      }

      // Apply 2-stage curved flight: Ground -> Rotating 3D Globe -> Portrait.
      if (t2 < 1) {
        const targetX = x, targetY = y;
        const globeR = Math.min(stage.w, stage.h) * 0.24;
        const spin = t * 0.75;
        const sinPhi = Math.sin(cell.spherePhi);
        const gx = stage.w * 0.5 + globeR * sinPhi * Math.cos(cell.sphereTheta + spin);
        const gy = stage.h * 0.38 + globeR * Math.cos(cell.spherePhi) * 0.88 + globeR * 0.18 * sinPhi * Math.sin(cell.sphereTheta + spin);
        const gz = sinPhi * Math.sin(cell.sphereTheta + spin); // -1..1 depth on globe

        if (t2 === 0) {
          const arc1 = Math.sin(t1 * Math.PI);
          x = cell.startX + (gx - cell.startX) * e1 + cell.arcX * 0.45 * arc1;
          y = cell.startY + (gy - cell.startY) * e1 + cell.arcY * 0.45 * arc1;
          if (t1 >= 1 && gz > 0.2) glow = Math.max(glow, gz * 0.45);
          if (t1 > 0 && t1 < 1) {
            glow = Math.max(glow, 0.4 * arc1);
            const pt = Math.max(0, t1 - 0.05), pe = cubicEase(pt), pa = Math.sin(pt * Math.PI);
            glowing.push(cell.startX + (gx - cell.startX) * pe + cell.arcX * 0.45 * pa,
                         cell.startY + (gy - cell.startY) * pe + cell.arcY * 0.45 * pa, cellW * 0.35, 0.3 * arc1 * cell.fade);
          }
        } else {
          const arc2 = Math.sin(t2 * Math.PI);
          x = gx + (targetX - gx) * e2 + cell.arcX * arc2;
          y = gy + (targetY - gy) * e2 + cell.arcY * arc2;
          glow = Math.max(glow, 0.55 * arc2);
          const pt = Math.max(0, t2 - 0.05), pe = cubicEase(pt), pa = Math.sin(pt * Math.PI);
          glowing.push(gx + (targetX - gx) * pe + cell.arcX * pa,
                       gy + (targetY - gy) * pe + cell.arcY * pa, cellW * 0.42, 0.4 * arc2 * cell.fade);
        }
      }

      // Independent drone hover micro-motion once in formation.
      const hover = e2 * motion;
      if (hover > 0) {
        x += Math.sin(t * cell.hoverSpeed + cell.hoverPhaseX) * 1.4 * hover;
        y += Math.cos(t * cell.hoverSpeed * 0.87 + cell.hoverPhaseY) * 1.4 * hover;
      }

      // Stepped 8-act choreographed drone light show once assembled.
      if (t2 >= 1 && motion > 0) {
        const actLen = 5.0;
        const cycle = Math.max(0, t - REVEAL_SECONDS) % (actLen * 8);
        const act = Math.floor(cycle / actLen);
        const actT = (cycle % actLen) / actLen;        // 0..1 within current act
        const prog = actT * 1.4 - 0.2;
        const u = cell.c / cols, v = cell.r / rows;
        if (act === 5) {
          // Act 5: Synchronized Checkerboard Matrix Strobe
          const pulse = Math.max(0, Math.sin(actT * Math.PI * 3));
          if (((cell.c + cell.r) & 1) === (Math.floor(actT * 3) & 1)) glow = Math.max(glow, pulse * 0.45);
        } else if (act === 6) {
          // Act 6: 3D Rippling Curtain Wave
          const wave = Math.sin(u * 10 + t * 2.1) * Math.cos(v * 8 - t * 1.6);
          const env = Math.sin(actT * Math.PI);
          y -= wave * 3.2 * env * motion;
          if (wave > 0.35) glow = Math.max(glow, (wave - 0.35) * 0.8 * env);
        } else if (act === 7) {
          // Act 7: Starlight Twinkle Finale
          const tw = Math.sin(t * 4.5 + cell.seed * 40);
          if (tw > 0.6) glow = Math.max(glow, (tw - 0.6) * 1.6 * Math.sin(actT * Math.PI));
        } else {
          const du = u - face.x, dv = v - face.y;
          const ang = (Math.atan2(dv, du) + Math.PI) / (Math.PI * 2);
          const metric = act === 0 ? u
                       : act === 1 ? Math.hypot(du, dv) * 1.45
                       : act === 2 ? (u + v) * 0.5
                       : act === 3 ? v
                       : ang; // act === 4: Spiral Vortex Sweep
          const band = 1 - Math.abs(metric - prog) * 5.5;
          if (band > 0) {
            glow = Math.max(glow, band * 0.5);
            if (act === 1) { const d = Math.hypot(du, dv) || 1; x += (du / d) * band * 3.5 * motion; y += (dv / d) * band * 3.5 * motion; }
            if (act === 3) y -= band * 4.5 * motion;
            if (act === 4) { x += -dv * band * 6 * motion; y += du * band * 6 * motion; }
          }
        }
      }

      const p = t2;

      // Fingers: a dark gap between them, a brighter core, and a glint that runs
      // from knuckle to fingertip, one finger after another.
      if (cell.finger !== undefined && p >= 1) {
        if (cell.crease) { ch = ":"; alpha *= 0.5; }
        else {
          if (cell.core) ch = "@";
          const wave = (t * 0.7 - cell.finger * 0.18) % 2.5;         // each finger a little later
          const glint = 1 - Math.abs(wave * 1.6 - cell.along) * 4;      // bright spot sliding along
          glow = Math.max(glow, cell.core ? 0.25 : 0.1, glint > 0 ? glint * 0.9 : 0);
        }
      }

      // Eyes: move pupils toward the gaze, close the lids when blinking.
      if (cell.eye && p >= 1) {
        const src = grid[cell.r - Math.round(gaze.y)]?.[cell.c - Math.round(gaze.x * 2)];
        if (src && src.eye && Math.abs(cell.eye.u) < 0.85) { ch = src.ch; color = src.color; }
        const lidLine = -1 + 2.2 * blink;   // lid moves from top (-1) to bottom
        if (cell.eye.v < lidLine - 0.35) { ch = cell.eye.lid.ch; color = cell.eye.lid.color; }
        else if (cell.eye.v < lidLine + 0.35 && blink > 0.05) { ch = "-"; color = dark ? "#2a2a2a" : "#111"; }
      }

      // Cursor: soft water-like ripples that keep rolling outward from the pointer.
      if (pres > 0.01) {
        const dx = x - mx, dy = y - my, d2 = dx * dx + dy * dy;
        if (d2 < R * R) {
          const d = Math.sqrt(d2) || 1;
          const f = Math.pow(1 - d2 / (R * R), 2) * pres;        // fades out toward the edge
          const wave = Math.sin(d * 0.09 - t * 6);               // rings moving outward
          const push = wave * f * 4.5 * motion;                  // small, subtle movement
          x += (dx / d) * push; y += (dy / d) * push;
          glow = Math.max(0, wave) * f * 0.6;                   // crests catch the light
        }
      }

      // Click ripples: an expanding ring that lifts and lights the characters.
      for (const rp of rippleWorld) {
        const radius = rp.age * 420;
        const rdx = x - rp.x, rdy = y - rp.y, rd = Math.hypot(rdx, rdy);
        const band = 1 - Math.abs(rd - radius) / 50;
        if (band > 0) {
          const k = band * band * (1 - rp.age / 2.5);
          x += (rdx / (rd || 1)) * k * 10; y += (rdy / (rd || 1)) * k * 10 - k * 7;
          glow = Math.max(glow, k * 1.15);
        }
      }

      // Shimmer: a few random particles twinkle each moment.
      if (p >= 1 && hash(cell.c, cell.r, Math.floor(t * 4)) > 0.996) glow = Math.max(glow, 0.6);

      if (ch === " " && t1 > 0 && t2 >= 1) continue;
      if (color !== lastColor) { ctx.fillStyle = color; lastColor = color; }
      if (alpha !== lastAlpha) { ctx.globalAlpha = alpha; lastAlpha = alpha; }
      // Render each cell as a sharp, distinct circular drone/light particle.
      const px = x + cellW * 0.5, py = y + cellH * 0.5;
      const mScale = W < 768 ? 1.18 : 1;
      const rad = (t1 === 0 ? cellW * 0.22
                : t2 < 0.92 ? cellW * 0.36
                : cellW * (0.18 + cell.ink * 0.27)) * mScale;
      ctx.beginPath();
      ctx.arc(px, py, rad, 0, 6.283);
      ctx.fill();
      if (glow > 0.03) glowing.push(px, py, rad * 1.15, glow * cell.fade);
    }

    // Light overlay for glowing particles: fast pre-rendered soft halo sprite.
    if (dark) {
      for (let i = 0; i < glowing.length; i += 4) {
        ctx.globalAlpha = Math.min(1, glowing[i + 3] * 0.85);
        const r = glowing[i + 2] * 1.45;
        ctx.drawImage(glowSprite, glowing[i] - r, glowing[i + 1] - r, r * 2, r * 2);
      }
    } else {
      ctx.fillStyle = "#000000";
      for (let i = 0; i < glowing.length; i += 4) {
        ctx.globalAlpha = Math.min(1, glowing[i + 3] * 0.65);
        ctx.beginPath();
        ctx.arc(glowing[i], glowing[i + 1], glowing[i + 2], 0, 6.283);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    // Guided calibration markers on mobile & desktop.
    if (calib && !calib.done && calib.pts.length) {
      ctx.strokeStyle = "#7dff9e";
      ctx.lineWidth = 1.5;
      for (const [px, py] of calib.pts) {
        const sx = offsetX + px * cols * cellW, sy = offsetY + py * rows * cellH;
        ctx.beginPath();
        ctx.arc(sx, sy, 10, 0, 6.283);
        ctx.moveTo(sx - 15, sy); ctx.lineTo(sx + 15, sy);
        ctx.moveTo(sx, sy - 15); ctx.lineTo(sx, sy + 15);
        ctx.stroke();
      }
    }

    if (debug) {   // press D to check eye/face positions against the photo
      ctx.globalAlpha = 0.4;
      ctx.drawImage(image, offsetX, offsetY, cols * cellW, rows * cellH);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = "lime"; ctx.lineWidth = 1;
      const f = settings.face || {};
      ctx.beginPath();
      ctx.ellipse(offsetX + f.x * cols * cellW, offsetY + f.y * rows * cellH, f.w * cols * cellW, f.h * rows * cellH, 0, 0, 6.29);
      for (const e of eyes) { ctx.moveTo(offsetX + (e.cx + e.rx) * cellW, offsetY + e.cy * cellH); ctx.ellipse(offsetX + e.cx * cellW, offsetY + e.cy * cellH, e.rx * cellW, e.ry * cellH, 0, 0, 6.29); }
      for (const poly of settings.body || []) {
        poly.forEach(([hx, hy], i) => ctx[i ? "lineTo" : "moveTo"](offsetX + hx * cols * cellW, offsetY + hy * rows * cellH));
        ctx.closePath();
      }
      for (const line of settings.fingers || []) {
        line.forEach(([hx, hy], i) => ctx[i ? "lineTo" : "moveTo"](offsetX + hx * cols * cellW, offsetY + hy * rows * cellH));
      }
      if (settings.hand) {
        settings.hand.forEach(([hx, hy], i) => ctx[i ? "lineTo" : "moveTo"](offsetX + hx * cols * cellW, offsetY + hy * rows * cellH));
        ctx.closePath();
      }
      ctx.stroke();
    }
    ctx.restore();

    if (dark) drawBloom(W, H);
    drawLoveShow(t, W, H, dark);
    drawLens(t, dark);
    ctx.restore();
  }

  function spawnHeart(x, y, burst = false) {
    hearts.push({
      x, y,
      vx: (Math.random() - 0.5) * (burst ? 160 : 50),
      vy: -(burst ? 70 + Math.random() * 140 : 45 + Math.random() * 85),
      size: (burst ? 12 : 9) + Math.random() * 16,
      age: 0,
      life: 2.2 + Math.random() * 1.8,
      wobble: Math.random() * 6.283,
      rot: (Math.random() - 0.5) * 0.5,
      color: HEART_COLORS[Math.floor(Math.random() * HEART_COLORS.length)],
    });
  }

  function drawHeartShape(x, y, size, rot, color, alpha) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.scale(size / 16, size / 16);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, 4);
    ctx.bezierCurveTo(0, -3, -10, -3, -10, 4);
    ctx.bezierCurveTo(-10, 10, 0, 14, 0, 17);
    ctx.bezierCurveTo(0, 14, 10, 10, 10, 4);
    ctx.bezierCurveTo(10, -3, 0, -3, 0, 4);
    ctx.fill();
    ctx.restore();
  }

  // Word-by-word "I love you" pop-up + continuous popping hearts after portrait assembly.
  function drawLoveShow(t, W, H, dark) {
    if (t < LOVE_START) return;
    const lt = t - LOVE_START;

    if (!questionShown && t >= QUESTION_START && loveModal && (!calib || calib.done)) {
      questionShown = true;
      loveModal.hidden = false;
      if (loveError) loveError.hidden = true;
      if (loveInput) loveInput.value = "";
    }

    // Trigger celebratory bursts + sweet rising chimes as each word pops in.
    const wordTimes = [0, 0.75, 1.5];
    const chimeNotes = [523.25, 659.25, 783.99];
    while (loveBurstStage < wordTimes.length && lt >= wordTimes[loveBurstStage]) {
      const bx = W * (0.35 + loveBurstStage * 0.15);
      const by = H * 0.76;
      for (let i = 0; i < 16; i++) spawnHeart(bx + (Math.random() - 0.5) * 60, by + (Math.random() - 0.5) * 30, true);
      playWarmNote(chimeNotes[loveBurstStage], 0.2, 2.2);
      loveBurstStage++;
    }

    // Continuous stream of popping hearts across the scene.
    if (t >= nextHeartTime && hearts.length < 140) {
      spawnHeart(W * (0.12 + Math.random() * 0.76), H * (0.3 + Math.random() * 0.58), false);
      nextHeartTime = t + 0.07;
    }

    // Update & draw hearts.
    const dt = 1 / 60;
    for (let i = hearts.length - 1; i >= 0; i--) {
      const h = hearts[i];
      h.age += dt;
      if (h.age >= h.life) { hearts.splice(i, 1); continue; }
      const p = h.age / h.life;
      h.x += (h.vx + Math.sin(h.age * 3.5 + h.wobble) * 24) * dt;
      h.y += h.vy * dt;
      h.vx *= 0.985;
      const pop = h.age < 0.25 ? Math.sin((h.age / 0.25) * (Math.PI * 0.65)) * 1.25 : 1;
      const alpha = p < 0.15 ? p / 0.15 : p > 0.7 ? (1 - p) / 0.3 : 1;
      drawHeartShape(h.x, h.y, h.size * pop, h.rot + Math.sin(h.age * 2 + h.wobble) * 0.15, h.color, alpha * 0.9);
    }

    // Draw "I love you" popping up word by word.
    const words = ["I", "love", "you"];
    const fontSize = clamp(Math.round(W * 0.075), 28, 62);
    ctx.save();
    ctx.font = `700 ${fontSize}px Georgia, 'Times New Roman', serif`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    const gap = fontSize * 0.36;
    const widths = words.map((w) => ctx.measureText(w).width);
    const totalW = widths.reduce((a, b) => a + b, 0) + gap * (words.length - 1);
    let cx = W * 0.5 - totalW * 0.5;
    const cy = W < 768 ? H * 0.72 : H * 0.77;
    const heartbeat = lt > 2.0 ? 1 + Math.max(0, Math.sin((lt - 2.0) * 3.2)) * 0.05 : 1;

    for (let i = 0; i < words.length; i++) {
      const wt = lt - wordTimes[i];
      const wCenter = cx + widths[i] * 0.5;
      cx += widths[i] + gap;
      if (wt <= 0) continue;
      const popT = clamp(wt / 0.45, 0, 1);
      const scale = (popT < 1 ? Math.sin(popT * Math.PI * 0.72) * 1.22 : 1) * heartbeat;
      const alpha = clamp(wt / 0.25, 0, 1);

      ctx.save();
      ctx.translate(wCenter, cy);
      ctx.scale(scale, scale);
      ctx.globalAlpha = alpha;
      ctx.shadowColor = dark ? "rgba(255, 60, 120, 0.9)" : "rgba(220, 30, 80, 0.45)";
      ctx.shadowBlur = 18;
      ctx.fillStyle = dark ? "#ffe4ec" : "#c81d4e";
      ctx.fillText(words[i], 0, 0);
      ctx.restore();
    }
    ctx.restore();
  }

  // Faint drifting ASCII "fog" behind the portrait, brighter inside a beam of light.
  function drawBackdrop(t, motion, dark) {
    const S = stage;
    ctx.font = `${bg.h * 0.95}px ${FONT}`;
    ctx.textBaseline = "top";
    ctx.fillStyle = dark ? "rgb(200,200,200)" : "rgb(90,90,90)";
    const tm = t * motion;
    const fade = smooth(0, 1.5, t);
    for (let r = 0; r < bg.rows; r++) {
      for (let c = 0; c < bg.cols; c++) {
        if (bg.skip[r * bg.cols + c]) continue;
        // Layered waves = cheap smooth noise.
        const n = Math.sin(c * 0.09 + tm * 0.35) + Math.sin(r * 0.15 - tm * 0.25 + c * 0.03) +
                  Math.sin((c + r) * 0.05 + tm * 0.2);
        const v = (n + 3) / 6;                                   // 0..1
        // Diagonal beam from the top-left corner.
        const u = c / bg.cols, w = r / bg.rows;
        const beam = Math.exp(-Math.pow((u - 0.15 - w * 0.55) * 4.2, 2)) * (1 - w * 0.5);
        const level = v * (0.35 + beam * 0.9);
        if (level < 0.26) continue;
        ctx.globalAlpha = fade * clamp((level - 0.26) * (dark ? 0.9 : 0.6), 0, 0.45);
        ctx.fillText(BG_RAMP[clamp(Math.floor(level * BG_RAMP.length), 1, BG_RAMP.length - 1)], S.x + c * bg.w, S.y + r * bg.h);
      }
    }
    ctx.globalAlpha = 1;

    // Floating dust motes / twinkling night-sky stars.
    for (const d of dust) {
      const twinkle = 0.45 + 0.55 * Math.sin(t * 2.2 + d.p * 3);
      ctx.fillStyle = dark ? `rgba(255,255,255,${0.4 * twinkle})` : `rgba(0,0,0,${0.2 * twinkle})`;
      const x = S.x + ((d.x + t * 0.004 * d.s) % 1) * S.w;
      const y = S.y + ((d.y - t * 0.006 * d.s + 1) % 1) * S.h + Math.sin(t * 0.5 + d.p) * 8;
      ctx.fillRect(x, y, d.s * 1.8, d.s * 1.8);
    }

    // Ground launchpad glow & subtle sky searchlight beams during takeoff.
    if (dark && motion > 0 && t < REVEAL_SECONDS) {
      const launchGlow = Math.sin(clamp(t / REVEAL_SECONDS, 0, 1) * Math.PI);
      const pad = ctx.createLinearGradient(0, S.h * 0.78, 0, S.h);
      pad.addColorStop(0, "rgba(0,0,0,0)");
      pad.addColorStop(1, `rgba(120,180,255,${0.14 * launchGlow})`);
      ctx.fillStyle = pad;
      ctx.fillRect(S.x, S.y + S.h * 0.78, S.w, S.h * 0.22);
    }

    // Occasional patrol drone / shooting star streaking across the backdrop sky.
    if (dark && motion > 0) {
      const st = t % 7.5;
      if (st < 1.1) {
        const p = st / 1.1;
        const seed = Math.floor(t / 7.5);
        const sx = S.x + hash(seed, 1) * S.w * 0.7 + p * S.w * 0.35;
        const sy = S.y + (0.08 + hash(seed, 2) * 0.35) * S.h + p * S.h * 0.14;
        ctx.strokeStyle = `rgba(255,255,255,${Math.sin(p * Math.PI) * 0.55})`;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx - 38, sy - 15);
        ctx.stroke();
      }
    }
  }

  // Glow: low-res downsampled copy added on top for a subtle, crisp bloom without mobile blur lag.
  const bloom = document.createElement("canvas");
  const bctx = bloom.getContext("2d");
  function drawBloom(W, H) {
    const bw = Math.ceil(W / 4), bh = Math.ceil(H / 4);
    if (bloom.width !== bw || bloom.height !== bh) { bloom.width = bw; bloom.height = bh; }
    bctx.drawImage(canvas, 0, 0, bloom.width, bloom.height);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = W < 768 ? 0.24 : 0.16;
    ctx.drawImage(bloom, 0, 0, W, H);
    ctx.restore();
  }

  // Finishing touches over the whole frame: vignette, film grain, fade from black.
  function drawLens(t, dark) {
    const S = stage, cx = S.x + S.w / 2, cy = S.y + S.h / 2;
    const minD = Math.min(S.w, S.h), maxD = Math.max(S.w, S.h);
    const vig = ctx.createRadialGradient(cx, cy, minD * 0.38, cx, cy, maxD * 0.72);
    vig.addColorStop(0, "rgba(0,0,0,0)");
    vig.addColorStop(1, dark ? "rgba(0,0,0,0.6)" : "rgba(0,0,0,0.25)");
    ctx.fillStyle = vig;
    ctx.fillRect(S.x, S.y, S.w, S.h);

    if (grain && stage.w >= 768) {
      ctx.save();
      ctx.globalAlpha = dark ? 0.05 : 0.06;
      ctx.globalCompositeOperation = "overlay";
      ctx.translate(Math.random() * 160, Math.random() * 160);
      ctx.fillStyle = grain;
      ctx.fillRect(S.x - 160, S.y - 160, S.w + 160, S.h + 160);
      ctx.restore();
    }

    const fadeIn = 1 - smooth(0, 1.2, t);
    if (fadeIn > 0) { ctx.fillStyle = `rgba(0,0,0,${fadeIn})`; ctx.fillRect(S.x, S.y, S.w, S.h); }
  }

  function resetShow() {
    startTime = performance.now();
    hearts.length = 0;
    loveBurstStage = 0;
    nextHeartTime = 0;
    questionShown = false;
    if (loveModal) loveModal.hidden = true;
    if (letterModal) letterModal.hidden = true;
  }

  // ---------- Loading photos ----------
  function load(src, newSettings) {
    const img = new Image();
    img.onload = () => {
      image = img;
      if (newSettings) settings = newSettings;
      resetShow();
      build();
    };
    img.src = src;
  }

  // ---------- Choosing a photo in the browser ----------
  // Nothing is uploaded anywhere: the photo is read and drawn right here on your computer.
  const welcome = document.getElementById("welcome");
  const toast = document.getElementById("toast");
  const controls = document.getElementById("controls");
  const loveModal = document.getElementById("love-modal");
  const loveForm = document.getElementById("love-form");
  const loveInput = document.getElementById("love-input");
  const loveError = document.getElementById("love-error");
  const loveClose = document.getElementById("love-close");
  const letterModal = document.getElementById("letter-modal");
  const letterClose = document.getElementById("letter-close");
  const btnSound = document.getElementById("btn-sound");
  const btnLetter = document.getElementById("btn-letter");
  const showToast = (html) => { toast.innerHTML = html; toast.hidden = !html; };

  if (loveClose && loveModal) loveClose.addEventListener("click", () => { loveModal.hidden = true; });
  if (letterClose && letterModal) letterClose.addEventListener("click", () => { letterModal.hidden = true; });
  if (loveForm && loveInput && loveModal) {
    loveForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const clean = loveInput.value.trim().toLowerCase().replace(/\s+/g, "");
      if (clean === "mydove") {
        loveModal.hidden = true;
        if (loveError) loveError.hidden = true;
        for (let i = 0; i < 55; i++) {
          spawnHeart(stage.w * (0.15 + Math.random() * 0.7), stage.h * (0.35 + Math.random() * 0.45), true);
        }
        playLoveChord();
        if (btnLetter) btnLetter.hidden = false;
        if (letterModal) letterModal.hidden = false;
      } else {
        if (loveError) loveError.hidden = false;
        loveForm.classList.remove("shake");
        void loveForm.offsetWidth;
        loveForm.classList.add("shake");
        loveInput.focus();
      }
    });
  }

  function loadFile(file) {
    if (!file || (file.type && !file.type.startsWith("image/"))) return;
    const reader = new FileReader();
    reader.onload = () => {
      // A new photo: keep the wind/clothing defaults, but eyes and hand are unknown until set up.
      const base = window.PORTRAIT_SETTINGS || {};
      load(reader.result, { face: base.face || { x: 0.5, y: 0.42, w: 0.18, h: 0.28 }, wind: base.wind });
      if (welcome) welcome.hidden = true;
      if (controls) controls.hidden = false;
      showToast("Photo loaded. Tap <b>Eyes</b> (or press <b>C</b>) and tap your eyes and chin.");
      setTimeout(() => { if (!calib) showToast(""); }, 6000);
    };
    reader.readAsDataURL(file);
  }
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("drop", (e) => { e.preventDefault(); loadFile(e.dataTransfer.files[0]); });
  const picker = document.getElementById("picker");
  if (picker) picker.addEventListener("change", () => loadFile(picker.files[0]));
  const picker2 = document.getElementById("picker2");
  if (picker2) picker2.addEventListener("change", () => loadFile(picker2.files[0]));
  if (controls) {
    controls.addEventListener("click", (e) => {
      const act = e.target.dataset && e.target.dataset.act;
      if (act === "replay") { ensureAudio(); resetShow(); }
      if (act === "calib") startCalib();
      if (act === "theme") { theme = theme === "dark" ? "paper" : "dark"; localStorage.setItem("ascii-theme", theme); applyTheme(); }
      if (act === "letter" && letterModal) { letterModal.hidden = false; playLoveChord(); }
      if (act === "sound") {
        soundOn = !soundOn;
        if (btnSound) btnSound.textContent = soundOn ? "♪ On" : "♪ Off";
        if (soundOn) ensureAudio();
      }
    });
  }

  // ---------- Set-up mode (press C): click left eye, right eye, chin ----------
  let calib = null;
  const CALIB_STEPS = ["the centre of the eye on the <b>left</b> of the screen",
                       "the centre of the eye on the <b>right</b> of the screen",
                       "the <b>bottom of the chin</b>"];
  function startCalib() {
    if (!image) return;
    calib = { pts: [] };
    startTime = performance.now() - 60000;   // skip the intro so the camera stands still
    showToast(`Set-up 1/3: click ${CALIB_STEPS[0]}. <i>(Esc to cancel)</i>`);
  }
  function calibClick(x, y) {
    // The camera is still during set-up, so screen → photo is a simple mapping.
    calib.pts.push([(x - offsetX) / (cols * cellW), (y - offsetY) / (rows * cellH)]);
    const n = calib.pts.length;
    if (n < 3) { showToast(`Set-up ${n + 1}/3: click ${CALIB_STEPS[n]}.`); return; }
    const [[lx, ly], [rx, ry], [, chinY]] = calib.pts;
    const dx = Math.abs(rx - lx), eyeY = (ly + ry) / 2, aspect = image.width / image.height;
    const r3 = (v) => Math.round(v * 1000) / 1000;
    const ew = r3(dx * 0.45), eh = r3(dx * 0.45 * aspect * 0.42);
    const eyesSet = [{ x: r3(lx), y: r3(ly), w: ew, h: eh }, { x: r3(rx), y: r3(ry), w: ew, h: eh }];
    const faceSet = { x: r3((lx + rx) / 2), y: r3(eyeY + (chinY - eyeY) * 0.25), w: r3(dx), h: r3((chinY - eyeY) * 0.83) };
    settings = Object.assign({}, settings, { eyes: eyesSet, face: faceSet });
    calib = null;
    build();
    const code = `eyes: [\n    ${JSON.stringify(eyesSet[0])},\n    ${JSON.stringify(eyesSet[1])}\n  ],\n  face: ${JSON.stringify(faceSet)},`
      .replace(/"(\w+)":/g, "$1: ").replace(/,(?=\w)/g, ", ");
    if (navigator.clipboard) navigator.clipboard.writeText(code).catch(() => {});
    showToast(`Done! Blinking and eye-tracking are on. To keep these, paste into the settings in
      <b>my-portrait.js</b> (or portrait.js), replacing the eyes/face lines:<pre>${code}</pre>
      <i>Press D to check the green shapes. Click anywhere to close.</i>`);
    calib = { done: true };
  }

  // ---------- Interaction ----------
  const setMouse = (x, y) => {
    if (!mouse.active && mouse.presence < 0.05) { mouse.sx = x; mouse.sy = y; }  // no swoop in from far away
    mouse.x = x; mouse.y = y; mouse.active = true;
  };
  window.addEventListener("pointermove", (e) => setMouse(e.clientX, e.clientY));
  window.addEventListener("pointerup", (e) => { if (e.pointerType === "touch") mouse.active = false; });
  window.addEventListener("pointercancel", () => { mouse.active = false; });
  document.addEventListener("pointerleave", () => { mouse.active = false; });
  window.addEventListener("blur", () => { mouse.active = false; });
  window.addEventListener("pointerdown", (e) => {
    ensureAudio();
    if (e.target.closest && e.target.closest("#welcome, #toast pre, #controls, #love-modal, #letter-modal")) return;
    if (calib && calib.done) { calib = null; showToast(""); return; }
    if (calib) { calibClick(e.clientX, e.clientY); return; }
    setMouse(e.clientX, e.clientY);
    ripples.push({ x: e.clientX, y: e.clientY, t: (performance.now() - startTime) / 1000 });
    if ((performance.now() - startTime) / 1000 >= LOVE_START) {
      for (let i = 0; i < 8; i++) spawnHeart(e.clientX, e.clientY, true);
    }
  });
  window.addEventListener("keydown", (e) => {
    if (e.target && e.target.tagName === "INPUT") return;
    const k = e.key.toLowerCase();
    if (k === "t") { theme = theme === "dark" ? "paper" : "dark"; localStorage.setItem("ascii-theme", theme); applyTheme(); }
    if (k === "s") {   // save the current frame
      const dpr = canvas.width / window.innerWidth;
      const out = document.createElement("canvas");
      out.width = Math.round(stage.w * dpr); out.height = Math.round(stage.h * dpr);
      out.getContext("2d").drawImage(canvas, stage.x * dpr, stage.y * dpr, out.width, out.height, 0, 0, out.width, out.height);
      const a = document.createElement("a");
      a.download = "animated-ascii-portrait.png"; a.href = out.toDataURL("image/png"); a.click();
    }
    if (k === "r") resetShow();
    if (k === "d") debug = !debug;
    if (k === "c") startCalib();
    if (k === "escape" && calib) { calib = null; showToast(""); }
  });
  let resizeTimer;
  window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(build, 150); });

  build();   // size the canvas right away, even before a photo is chosen
  if (window.PORTRAIT_SRC) { load(window.PORTRAIT_SRC); if (controls) controls.hidden = false; }
  else if (welcome) welcome.hidden = false;   // no photo yet: show the "choose a photo" screen
  requestAnimationFrame(frame);
})();
