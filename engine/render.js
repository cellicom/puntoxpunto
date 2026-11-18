// Stage renderer: draws a frame's sprites onto a 2D canvas with Director 6 ink semantics.
// Ink rules follow Director's 32-bit behaviour (cross-checked against ScummVM's implementation):
//  - "applyColor" (sprite fore/back not black/white): image reduced to fore/back colours.
//  - matte-family inks first remove white pixels connected to the image border.
//  - blend amount (byte 0..255) is the share of the *background*: opacity = 1 - blend/255.

export const INK = { COPY: 0, TRANSPARENT: 1, REVERSE: 2, GHOST: 3, NOT_COPY: 4, NOT_TRANS: 5, NOT_REVERSE: 6, NOT_GHOST: 7,
  MATTE: 8, MASK: 9, BLEND: 32, ADD_PIN: 33, ADD: 34, SUB_PIN: 35, BG_TRANS: 36, LIGHTEST: 37, SUB: 38, DARKEST: 39 };

const MATTE_INKS = new Set([INK.MATTE, INK.NOT_COPY, INK.NOT_TRANS, INK.NOT_REVERSE, INK.NOT_GHOST, INK.BLEND,
  INK.ADD_PIN, INK.ADD, INK.SUB_PIN, INK.LIGHTEST, INK.SUB, INK.DARKEST]);

const FONT_MAP = {
  "ms sans serif": "'MS Sans Serif', 'Microsoft Sans Serif', Tahoma, Arial, sans-serif",
  "arial": "Arial, Helvetica, sans-serif",
  "helvetica": "Helvetica, Arial, sans-serif",
  "geneva": "Geneva, Verdana, Tahoma, sans-serif",
  "courier": "'Courier New', Courier, monospace",
  "courier new": "'Courier New', Courier, monospace",
  "monaco": "Monaco, 'Lucida Console', monospace",
  "terminal": "Terminal, 'Lucida Console', monospace",
  "system": "system-ui, sans-serif",
};

export function cssFont(name) {
  return FONT_MAP[(name || "").toLowerCase()] || `'${name}', Arial, sans-serif`;
}

/** Filmloop sub-sprites with "same cast" (lib 0) mean cast 1 *of the file the filmloop is stored in*:
 *  the movie's first cast for internal casts, the external cast itself for an external cast file. */
const filmLib = (m, env) => (m.cast.data === env.movie.data ? 1 : m.cast.num);

/** Rich text with a scrolling box (spec byte 16-17 = 0x0001); only the help text uses it. */
export const isScrollText = m => m.type === "richtext" && (m.specRaw || "").slice(32, 36) === "0001";

/** Stage-space bounds [l, t, r, b] of a top-level sprite record (same geometry as drawSprite). */
export function spriteRect(movie, s, videoSize = 320, selfLib = 0) {
  if (!s || !s.member || !s.member[1]) return null;
  const m = movie.member(s.member[0] || selfLib, s.member[1]);
  if (!m) return null;
  switch (m.type) {
    case "bitmap": {
      const w = s.stretch && s.w ? s.w : m.width, h = s.stretch && s.h ? s.h : m.height;
      const l = s.x - m.regX * (w / m.width), t = s.y - m.regY * (h / m.height);
      return [Math.round(l), Math.round(t), Math.round(l + w), Math.round(t + h)];
    }
    case "richtext": return [s.x, s.y, s.x + Math.max(m.width, s.w || 0), s.y + Math.max(m.height <= (s.h || 0) ? m.height : 0, s.h || m.height)]; // the sprite box
    case "text": case "button": {
      const w = m.rect && m.rect[2] > m.rect[0] ? m.rect[2] - m.rect[0] : s.w;
      const h = m.rect && m.rect[3] > m.rect[1] ? m.rect[3] - m.rect[1] : s.h;
      return [s.x, s.y, s.x + w, s.y + h];
    }
    case "shape": return [s.x, s.y, s.x + (s.w || 0), s.y + (s.h || 0)];
    case "filmloop": {
      const [l, t, r, b] = m.rect;
      const w = s.stretch && s.w ? s.w : r - l, h = s.stretch && s.h ? s.h : b - t;
      return [Math.round(s.x - w / 2), Math.round(s.y - h / 2), Math.round(s.x + w / 2), Math.round(s.y + h / 2)];
    }
    case "xtra": {
      const w = s.stretch && s.w ? s.w : videoSize, h = s.stretch && s.h ? s.h : videoSize;
      return [s.x - w / 2, s.y - h / 2, s.x + w / 2, s.y + h / 2];
    }
    default: return null;
  }
}

export class Palette {
  constructor(colors) { this.colors = colors; }
  rgb(i) { return this.colors[i & 255] || [0, 0, 0]; }
  css(i) { const [r, g, b] = this.rgb(i); return `rgb(${r},${g},${b})`; }
}

function newCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, w); c.height = Math.max(1, h);
  return c;
}

function imageData(img) {
  const c = newCanvas(img.width, img.height);
  const x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(img, 0, 0);
  return x.getImageData(0, 0, c.width, c.height);
}

/** Alpha mask (Uint8Array, 1 = keep) with white pixels connected to the border removed. */
function matteMask(px, w, h) {
  const keep = new Uint8Array(w * h).fill(1);
  const stack = [];
  const isWhite = i => px[i * 4] === 255 && px[i * 4 + 1] === 255 && px[i * 4 + 2] === 255;
  for (let x = 0; x < w; x++) { stack.push(x, x + (h - 1) * w); }
  for (let y = 0; y < h; y++) { stack.push(y * w, y * w + w - 1); }
  while (stack.length) {
    const i = stack.pop();
    if (!keep[i] || !isWhite(i)) continue;
    keep[i] = 0;
    const x = i % w;
    if (x > 0) stack.push(i - 1);
    if (x < w - 1) stack.push(i + 1);
    if (i >= w) stack.push(i - w);
    if (i < w * (h - 1)) stack.push(i + w);
  }
  return keep;
}

const same = (px, i, c) => px[i] === c[0] && px[i + 1] === c[1] && px[i + 2] === c[2];

/**
 * Build the drawable for (bitmap member, ink, fore, back): a canvas with alpha, plus how to composite it.
 * op: "source-over" | "lighten" | "darken" | "or" | "and" (or/and are per-pixel slow paths).
 */
function buildVariant(member, maskMember, ink, fore, back, pal, forceMatte = false) {
  const src = imageData(member.image);
  const { width: w, height: h } = src;
  const px = src.data;
  const out = new ImageData(w, h);
  const o = out.data;
  const black = [0, 0, 0], white = [255, 255, 255];
  const fc = pal.rgb(fore), bc = pal.rgb(back);
  const oneBit = member.bpp === 1;
  const colorize = (ink === INK.COPY || ink === INK.MATTE || ink === INK.MASK || ink === INK.NOT_COPY)
    ? !(same(fc, 0, black) && same(bc, 0, white))
    : [INK.TRANSPARENT, INK.NOT_TRANS, INK.BG_TRANS, INK.GHOST, INK.NOT_GHOST].includes(ink) && !(same(fc, 0, black) && same(bc, 0, white));
  const needsMatte = forceMatte || (MATTE_INKS.has(ink) && !(oneBit && ink !== INK.MATTE));
  const keep = needsMatte ? matteMask(px, w, h) : null;
  let mask = null;
  if (ink === INK.MASK && maskMember && maskMember.image) {
    const m = imageData(maskMember.image);
    mask = new Uint8Array(w * h);
    for (let y = 0; y < Math.min(h, m.height); y++)
      for (let x = 0; x < Math.min(w, m.width); x++) mask[y * w + x] = m.data[(y * m.width + x) * 4] < 128 ? 1 : 0;
  }
  let op = "source-over";
  for (let i = 0, p = 0; i < w * h; i++, p += 4) {
    let r = px[p], g = px[p + 1], b = px[p + 2], a = 255;
    const isBlack = r === 0 && g === 0 && b === 0, isWhite = r === 255 && g === 255 && b === 255;
    switch (ink) {
      case INK.BG_TRANS:
        if (oneBit) { if (isBlack) [r, g, b] = fc; else a = 0; }
        else if (r === bc[0] && g === bc[1] && b === bc[2]) a = 0;
        break;
      case INK.TRANSPARENT:
        if (oneBit || colorize) { if (isBlack) [r, g, b] = fc; else a = 0; }
        else op = "and";
        break;
      case INK.NOT_GHOST:
        if (oneBit || colorize) { if (isWhite) [r, g, b] = bc; else a = 0; }
        else op = "or";
        break;
      case INK.GHOST:
        if (oneBit || colorize) { if (isBlack) [r, g, b] = bc; else a = 0; }
        else { r = 255 - r; g = 255 - g; b = 255 - b; op = "or"; }
        break;
      case INK.LIGHTEST: op = "lighten"; break;
      case INK.DARKEST: op = "darken"; break;
      case INK.ADD_PIN: op = "lighter"; break;
      default: // copy, matte, mask, blend and the rest
        if (colorize && ink !== INK.BLEND) {
          if (isBlack) [r, g, b] = fc; else if (isWhite) [r, g, b] = bc; else a = 0;
        }
    }
    if (keep && !keep[i]) a = 0;
    if (mask && !mask[i]) a = 0;
    o[p] = r; o[p + 1] = g; o[p + 2] = b; o[p + 3] = a;
  }
  const c = newCanvas(w, h);
  c.getContext("2d").putImageData(out, 0, 0);
  return { canvas: c, op, pixels: op === "or" || op === "and" ? out : null };
}

export class Stage {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { willReadFrequently: true });
    this.ctx.imageSmoothingEnabled = false;
    this.variants = new Map();
    this.texts = new Map();
  }

  clear(color) {
    this.ctx.globalCompositeOperation = "source-over";
    this.ctx.globalAlpha = 1;
    this.ctx.fillStyle = color;
    this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /**
   * Draw a list of sprite records. env: { movie, palette, video(channel) -> canvas|null,
   * filmloop(channel, member) -> sub-frame sprite list }. xf = [scaleX, scaleY, offX, offY].
   */
  drawSprites(sprites, env, xf = [1, 1, 0, 0], path = "", selfLib = 0) {
    for (let ch = 1; ch < sprites.length; ch++) {
      const s = sprites[ch];
      if (!s || !s.member || !s.member[1] || s.visible === false) continue;
      const m = env.movie.member(s.member[0] || selfLib, s.member[1]); // lib 0 = filmloop's own cast
      if (!m) continue;
      this.drawSprite(s, m, env, xf, `${path}${ch}`);
    }
  }

  drawSprite(s, m, env, xf, chPath) {
    const ctx = this.ctx;
    const [kx, ky, ox, oy] = xf;
    // blend applies when the sprite's "has blend" flag (thickness byte bit 0x10) is set, or with blend ink;
    // the byte is the background share. A Lingo `the blend` (percent) overrides it.
    const hasBlend = (s.thick & 0x10) || s.ink === INK.BLEND;
    const blendAlpha = s.blendPct !== undefined ? s.blendPct / 100 : hasBlend && s.blend > 0 ? 1 - s.blend / 255 : 1;
    switch (m.type) {
      case "bitmap": {
        if (!m.image) return;
        const w = s.stretch && s.w ? s.w : m.width, h = s.stretch && s.h ? s.h : m.height;
        const sx = w / m.width, sy = h / m.height;
        const x = ox + (s.x - m.regX * sx) * kx, y = oy + (s.y - m.regY * sy) * ky;
        const v = this.variant(m, s, env);
        this.blit(v, x, y, w * kx, h * ky, blendAlpha);
        break;
      }
      case "richtext": {
        if (!m.image) return;
        const v = this.richVariant(m, s, env.palette);
        // rich text is never scaled: the sprite rect is just its box; taller text scrolls inside it
        const bh = s.h || m.height;
        if (!isScrollText(m) || m.height <= bh) { this.blit(v, ox + s.x * kx, oy + s.y * ky, m.width * kx, m.height * ky, blendAlpha); break; }
        const top = Math.max(0, Math.min(m.scrollTop || 0, m.height - bh));
        const x = ox + s.x * kx, y = oy + s.y * ky, ctx = this.ctx;
        ctx.globalAlpha = blendAlpha;
        ctx.globalCompositeOperation = v.op;
        ctx.drawImage(v.canvas, 0, top, m.width, bh, x, y, m.width * kx, bh * ky);
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "source-over";
        // scrollbar in the space right of the text (the sprite box is wider than the text)
        const bx = x + (s.w || m.width + 16) * kx - 14 * kx, bw = 12 * kx;
        ctx.fillStyle = "rgba(255,255,255,0.15)";
        ctx.fillRect(bx, y, bw, bh * ky);
        ctx.fillStyle = "rgba(255,255,255,0.55)";
        ctx.fillRect(bx, y + (top / m.height) * bh * ky, bw, (bh / m.height) * bh * ky);
        break;
      }
      case "text": case "button": {
        const c = this.textCanvas(m, s, env.palette, env.caret === chPath);
        this.blit({ canvas: c, op: "source-over" }, ox + s.x * kx, oy + s.y * ky, c.width * kx, c.height * ky, blendAlpha);
        break;
      }
      case "shape": this.drawShape(m, s, env.palette, xf, blendAlpha); break;
      case "filmloop": {
        const sub = env.filmloop(chPath, m);
        if (!sub) return;
        const [l, t, r, b] = m.rect;
        const fw = r - l, fh = b - t;
        const sx = s.stretch && s.w ? s.w / fw : 1, sy = s.stretch && s.h ? s.h / fh : 1;
        // filmloop reg point = centre of its rect; sub-sprites use the original stage coordinates
        const left = s.x - (fw / 2) * sx, top = s.y - (fh / 2) * sy;
        const nx = [kx * sx, ky * sy, ox + (left - l * sx) * kx, oy + (top - t * sy) * ky];
        this.drawSprites(sub, env, nx, chPath + ".", filmLib(m, env));
        break;
      }
      case "xtra": {
        const c = env.video(chPath);
        if (!c) break;
        // QuickTime sprites: reg point at the centre, natural size unless stretched
        const w = s.stretch && s.w ? s.w : c.width, h = s.stretch && s.h ? s.h : c.height;
        this.blit({ canvas: c, op: "source-over" }, ox + (s.x - w / 2) * kx, oy + (s.y - h / 2) * ky, w * kx, h * ky, 1);
        break;
      }
      default: break; // scripts, sounds, palettes placed as sprites draw nothing
    }
  }

  variant(m, s, env) {
    const blendMatte = s.ink === INK.COPY && (s.thick & 0x10) && m.bpp !== 1; // copy + blend is drawn matted
    const key = `${m.cast.base}${m.num}|${s.ink}|${s.fore}|${s.back}|${env.palette.id}|${blendMatte ? 1 : 0}`;
    let v = this.variants.get(key);
    if (!v) {
      const maskMember = s.ink === INK.MASK ? m.cast.member(m.num + 1) : null;
      v = buildVariant(m, maskMember, s.ink, s.fore, s.back, env.palette, blendMatte);
      this.variants.set(key, v);
    }
    return v;
  }

  richVariant(m, s, pal) {
    const key = `rt|${m.cast.base}${m.num}|${s.ink}|${s.fore}|${s.back}`;
    let v = this.variants.get(key);
    if (v) return v;
    const c = newCanvas(m.width, m.height);
    const x = c.getContext("2d");
    if (s.ink === INK.COPY) { x.fillStyle = pal.css(s.back); x.fillRect(0, 0, c.width, c.height); }
    if (m.colorInImage) x.drawImage(m.image, 0, 0);
    else {
      // glyph coverage tinted with the sprite foreground colour
      const t = newCanvas(m.width, m.height), tx = t.getContext("2d");
      tx.drawImage(m.image, 0, 0);
      tx.globalCompositeOperation = "source-in";
      tx.fillStyle = pal.css(s.fore);
      tx.fillRect(0, 0, t.width, t.height);
      x.drawImage(t, 0, 0);
    }
    v = { canvas: c, op: s.ink === INK.LIGHTEST ? "lighten" : s.ink === INK.DARKEST ? "darken" : "source-over" };
    this.variants.set(key, v);
    return v;
  }

  /** Fields/buttons: rendered with browser fonts (text can change at runtime, so cache by content). */
  textCanvas(m, s, pal, caret = false) {
    const w = m.rect && m.rect[2] > m.rect[0] ? m.rect[2] - m.rect[0] : s.w || 100;
    const runs = m.runs && m.runs.length ? m.runs : [{ start: 0, font: "Arial", size: 12, style: 0, color: [0, 0, 0], ascent: 10, height: 14 }];
    const text = (m.text || "").replace(/\r\n?/g, "\n") + (caret ? "|" : "");
    const key = `${m.cast.base}${m.num}|${w}|${s.ink}|${text}|${JSON.stringify(m.bgColor)}`;
    let c = this.texts.get(key);
    if (c) return c;
    const r0 = runs[0];
    const font = (r = r0) => `${r.style & 2 ? "italic " : ""}${r.style & 1 ? "bold " : ""}${r.size}px ${cssFont(r.font)}`;
    const meas = newCanvas(1, 1).getContext("2d");
    meas.font = font();
    const pad = (m.border || 0) + (m.gutter || 0);
    const lines = [];
    for (const para of text.split("\n")) {
      let line = "";
      for (const word of para.split(/(\s+)/)) {
        const tryLine = line + word;
        if (line && meas.measureText(tryLine).width > w - 2 * pad) { lines.push(line); line = word.trimStart(); }
        else line = tryLine;
      }
      lines.push(line);
    }
    const lh = r0.height || Math.round(r0.size * 1.2);
    const h = Math.max(lh * lines.length + 2 * pad, m.rect ? m.rect[3] - m.rect[1] : lh);
    c = newCanvas(w, h);
    const x = c.getContext("2d");
    const transparentBg = s.ink === INK.BG_TRANS || s.ink === INK.MATTE || s.ink === INK.TRANSPARENT || s.ink === INK.LIGHTEST || s.ink === INK.DARKEST;
    if (!transparentBg) { const [r, g, b] = m.bgColor || [255, 255, 255]; x.fillStyle = `rgb(${r},${g},${b})`; x.fillRect(0, 0, w, h); }
    x.font = font();
    x.textBaseline = "alphabetic";
    const [cr, cg, cb] = r0.color || [0, 0, 0];
    x.fillStyle = `rgb(${cr},${cg},${cb})`;
    x.textAlign = m.align === "center" ? "center" : m.align === "right" ? "right" : "left";
    const tx = m.align === "center" ? w / 2 : m.align === "right" ? w - pad : pad;
    lines.forEach((ln, i) => x.fillText(ln, tx, pad + i * lh + (r0.ascent || r0.size)));
    // shortcut: one style per field (first run); upgrade to per-run styling if a field mixes fonts/colours
    if (this.texts.size > 500) this.texts.clear();
    this.texts.set(key, c);
    return c;
  }

  drawShape(m, s, pal, xf, alpha) {
    const [kx, ky, ox, oy] = xf;
    const ctx = this.ctx;
    const x = ox + s.x * kx, y = oy + s.y * ky, w = (s.w || 0) * kx, h = (s.h || 0) * ky;
    if (w <= 0 && h <= 0) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = ctx.strokeStyle = pal.css(s.fore);
    const lw = Math.max(0, ((s.thick ?? 2) & 0x0f) - 1); // sprite thickness - 1: a value of 1 is an invisible outline (hotspots)
    ctx.lineWidth = lw;
    ctx.beginPath();
    if (m.shapeType === "oval") ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    else if (m.shapeType === "line") { ctx.moveTo(x, y); ctx.lineTo(x + w, y + h); }
    else if (m.shapeType === "roundRect" && ctx.roundRect) ctx.roundRect(x, y, w, h, 8);
    else ctx.rect(x, y, w, h);
    if (m.filled && m.shapeType !== "line") ctx.fill();
    if (lw > 0 && (!m.filled || m.shapeType === "line")) ctx.stroke();
    ctx.restore();
  }

  /** Composite a prepared variant; or/and inks need the destination pixels. */
  blit(v, x, y, w, h, alpha) {
    const ctx = this.ctx;
    x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
    if (w <= 0 || h <= 0) return;
    if (v.op === "or" || v.op === "and") return this.blitBitwise(v, x, y, w, h);
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = v.op;
    ctx.drawImage(v.canvas, x, y, w, h);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }

  blitBitwise(v, x, y, w, h) {
    const cw = this.canvas.width, chh = this.canvas.height;
    const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(cw, x + w), y1 = Math.min(chh, y + h);
    if (x1 <= x0 || y1 <= y0) return;
    const dst = this.ctx.getImageData(x0, y0, x1 - x0, y1 - y0);
    const d = dst.data, sp = v.pixels.data, sw = v.pixels.width, sh = v.pixels.height;
    for (let yy = y0; yy < y1; yy++) {
      const sy = Math.floor((yy - y) * sh / h);
      for (let xx = x0; xx < x1; xx++) {
        const sx = Math.floor((xx - x) * sw / w), si = (sy * sw + sx) * 4;
        if (!sp[si + 3]) continue;
        const di = ((yy - y0) * (x1 - x0) + (xx - x0)) * 4;
        if (v.op === "or") { d[di] |= sp[si]; d[di + 1] |= sp[si + 1]; d[di + 2] |= sp[si + 2]; }
        else { d[di] &= sp[si]; d[di + 1] &= sp[si + 1]; d[di + 2] &= sp[si + 2]; }
      }
    }
    this.ctx.putImageData(dst, x0, y0);
  }

  /** Is stage point (x, y) on an opaque pixel of a matte/bgTransparent bitmap sprite? */
  /** Does stage point (x, y) hit this sprite? Matte-family inks hit only opaque pixels; filmloops hit their sub-sprites. */
  hitOpaque(m, s, env, rect, x, y, path = "") {
    if (m.type === "filmloop") {
      const sub = env.filmloop(path, m);
      if (!sub) return false;
      const [l, t, r, b] = m.rect, fw = r - l, fh = b - t;
      const sx = s.stretch && s.w ? s.w / fw : 1, sy = s.stretch && s.h ? s.h / fh : 1;
      const lx = (x - (s.x - (fw / 2) * sx)) / sx + l, ly = (y - (s.y - (fh / 2) * sy)) / sy + t;
      for (let ch = sub.length - 1; ch >= 1; ch--) {
        const ss = sub[ch];
        if (!ss || !ss.member || !ss.member[1]) continue;
        const sm = env.movie.member(ss.member[0] || filmLib(m, env), ss.member[1]);
        const sr = sm && spriteRect(env.movie, ss, 320, filmLib(m, env));
        if (sr && lx >= sr[0] && lx < sr[2] && ly >= sr[1] && ly < sr[3] && this.hitOpaque(sm, ss, env, sr, lx, ly, `${path}.${ch}`)) return true;
      }
      return false;
    }
    if (m.type !== "bitmap" || !m.image || !(MATTE_INKS.has(s.ink) || s.ink === INK.MASK)) return true; // bgTransparent hits by rect
    const v = this.variant(m, s, env);
    const [l, t, r, b] = rect;
    const px = Math.floor((x - l) * m.width / (r - l)), py = Math.floor((y - t) * m.height / (b - t));
    if (!v.alphaCtx) v.alphaCtx = v.canvas.getContext("2d", { willReadFrequently: true });
    return v.alphaCtx.getImageData(px, py, 1, 1).data[3] > 0;
  }


  snapshot() {
    const c = newCanvas(this.canvas.width, this.canvas.height);
    c.getContext("2d").drawImage(this.canvas, 0, 0);
    return c;
  }
}
