// Director score transitions (type codes as in Director 6). Each effect draws the blend of the old
// frame (from) and the new frame (to) for progress p in [0,1]. chunkSize = cell size in pixels.

function shuffled(n, seed = 12345) {
  const a = Array.from({ length: n }, (_, i) => i);
  let s = seed;
  for (let i = n - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function clipDraw(ctx, to, rects) {
  ctx.save();
  ctx.beginPath();
  for (const [x, y, w, h] of rects) if (w > 0 && h > 0) ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.drawImage(to, 0, 0);
  ctx.restore();
}

const EFFECTS = {
  // 5 center out horizontal
  5: (ctx, from, to, p, W, H) => { const w = W * p; clipDraw(ctx, to, [[(W - w) / 2, 0, w, H]]); },
  // 6 edges in horizontal
  6: (ctx, from, to, p, W, H) => { const w = W * p / 2; clipDraw(ctx, to, [[0, 0, w, H], [W - w, 0, w, H]]); },
  // 7 center out vertical
  7: (ctx, from, to, p, W, H) => { const h = H * p; clipDraw(ctx, to, [[0, (H - h) / 2, W, h]]); },
  // 8 edges in vertical
  8: (ctx, from, to, p, W, H) => { const h = H * p / 2; clipDraw(ctx, to, [[0, 0, W, h], [0, H - h, W, h]]); },
  // 14 push up: old frame slides out the top, new comes in from the bottom
  14: (ctx, from, to, p, W, H) => { const d = Math.round(H * p); ctx.drawImage(from, 0, -d); ctx.drawImage(to, 0, H - d); },
  // 28 random columns
  28: (ctx, from, to, p, W, H, st) => {
    const cw = st.chunk, n = Math.ceil(W / cw);
    st.order ||= shuffled(n);
    clipDraw(ctx, to, st.order.slice(0, Math.floor(n * p)).map(c => [c * cw, 0, cw, H]));
  },
  // 29 cover down / 33 cover right / 34 cover up: new frame slides over the old one
  29: (ctx, from, to, p, W, H) => { ctx.drawImage(to, 0, Math.round(-H + H * p)); },
  33: (ctx, from, to, p, W, H) => { ctx.drawImage(to, Math.round(-W + W * p), 0); },
  34: (ctx, from, to, p, W, H) => { ctx.drawImage(to, 0, Math.round(H - H * p)); },
  // 47 zoom open / 48 zoom close
  47: (ctx, from, to, p, W, H) => { const w = W * p, h = H * p; clipDraw(ctx, to, [[(W - w) / 2, (H - h) / 2, w, h]]); },
  48: (ctx, from, to, p, W, H) => {
    const w = W * (1 - p), h = H * (1 - p), x = (W - w) / 2, y = (H - h) / 2;
    clipDraw(ctx, to, [[0, 0, W, y], [0, y + h, W, H - y - h], [0, y, x, h], [x + w, y, W - x - w, h]]);
  },
};

// dissolves (23 pixels fast, 24/25 boxy, 50/51/52 bits/pixels): random cells of chunk size
function dissolve(ctx, from, to, p, W, H, st) {
  const c = Math.max(1, st.chunk);
  if (c === 1) {
    if (!st.rand) {
      st.rand = new Float32Array(W * H);
      for (let i = 0; i < st.rand.length; i++) st.rand[i] = Math.random();
      st.fromPx = from.getContext("2d").getImageData(0, 0, W, H).data;
      st.toPx = to.getContext("2d").getImageData(0, 0, W, H).data;
      st.out = new ImageData(W, H);
    }
    const o = st.out.data, a = st.fromPx, b = st.toPx, r = st.rand;
    for (let i = 0, k = 0; i < r.length; i++, k += 4) {
      const s = r[i] < p ? b : a;
      o[k] = s[k]; o[k + 1] = s[k + 1]; o[k + 2] = s[k + 2]; o[k + 3] = 255;
    }
    ctx.putImageData(st.out, 0, 0);
    return;
  }
  const nx = Math.ceil(W / c), ny = Math.ceil(H / c);
  st.order ||= shuffled(nx * ny);
  clipDraw(ctx, to, st.order.slice(0, Math.floor(nx * ny * p)).map(i => [(i % nx) * c, Math.floor(i / nx) * c, c, c]));
}
for (const t of [23, 24, 25, 26, 50, 51, 52]) EFFECTS[t] = dissolve;

/** Run a transition on ctx; resolves when done. Unknown types cut immediately. */
export function runTransition(ctx, from, to, member) {
  const fx = EFFECTS[member.transType];
  const W = ctx.canvas.width, H = ctx.canvas.height;
  const dur = Math.max(0, member.duration || 0);
  if (!fx || dur === 0) { ctx.drawImage(to, 0, 0); return Promise.resolve(); }
  const st = { chunk: member.chunkSize || 1 };
  const t0 = performance.now();
  return new Promise(resolve => {
    // timer-driven like the main loop (rAF can be throttled), ~60 steps per second
    const step = () => {
      const p = Math.min(1, (performance.now() - t0) / dur);
      ctx.drawImage(from, 0, 0);
      fx(ctx, from, to, p, W, H, st);
      if (p < 1) setTimeout(step, 16);
      else { ctx.drawImage(to, 0, 0); resolve(); }
    };
    step();
  });
}
