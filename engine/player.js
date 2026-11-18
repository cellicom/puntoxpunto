// The playback engine: score state, tempo, cue waits, transitions, sounds, filmloops, videos,
// Lingo events (Director 6 message hierarchy), puppet sprites, windows (MIAW).
import { Movie, CastLib, loadJSON, GAME } from "./cast.js";
import { Stage, Palette, spriteRect, isScrollText } from "./render.js";
import { SoundManager } from "./sound.js";
import { runTransition } from "./transitions.js";
import { VideoInstance } from "./video.js";
import { VM } from "./lingo/vm.js";
import { VOID, Sym, Instance, toStr } from "./lingo/types.js";
import { WindowManager } from "./windows.js";

/** Expand delta-encoded score frames into full per-frame states: { main, sprites[1..n] }. */
export function buildStates(score) {
  const n = score.channels;
  let main = null;
  let sprites = new Array(n + 1).fill(null);
  return score.frames.map(fr => {
    if (fr.main) main = fr.main;
    if (fr.sprites) {
      sprites = sprites.slice();
      for (const [ch, rec] of Object.entries(fr.sprites)) sprites[+ch] = rec;
    }
    return { main, sprites };
  });
}

const EMPTY_SPRITE = { type: 16, member: [0, 0], ink: 0, x: 0, y: 0, w: 0, h: 0, fore: 255, back: 0, blend: 0 };
// project choice: the hand is the default pointer (Director's arrow, -1, maps to it too)
const CURSORS = { "-1": "pointer", 0: "pointer", 1: "text", 2: "crosshair", 3: "crosshair", 4: "wait", 200: "none", 254: "help", 280: "pointer", 290: "grab" };
// cast-only files that Lingo may swap in via castLib.fileName (kept ready so the swap is synchronous)
const CASTS = ["script", "avanti", "caselle", "detectid", "lettere", "quiz", "q_autoit", "q_cineit", "q_gameit", "q_infoit", "q_inteit"];

export class Player {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.stage = new Stage(canvas);
    this.opts = opts;
    this.root = opts.root || this;
    if (this.root === this) {
      this.vm = new VM();
      this.sound = new SoundManager();
      this.ui = opts.ui;
      this.keysDown = new Set();
      this.windows = new WindowManager(this, opts.container);
      this.timerStart = performance.now();
      this.castData = new Map();
    } else {
      ({ vm: this.vm, sound: this.sound, ui: this.ui, keysDown: this.keysDown, windows: this.windows } = this.root);
      this.builtinPalettes = this.root.builtinPalettes;
    }
    this.input = { x: -1, y: -1, down: false, key: "", keyCode: 0, keysDown: this.keysDown, doubleClick: false, lastEvent: 0 };
    this.paused = false;
    this.tick = 0;
    this.filmloops = new Map();
    this.videos = new Map();
    this.stopped = false;
    this.extraDelay = 0;
    this.instances = [];
    this.hidden = new Set();
  }

  async init() {
    const pals = await loadJSON(`${GAME}palettes.json`);
    this.builtinPalettes = pals;
    this.defaultPalette = Object.assign(new Palette(pals["-1"]), { id: "mac" });
    await Promise.all(CASTS.map(n => loadJSON(`${GAME}${n}/movie.json`).then(d => this.castData.set(n, d)).catch(() => {})));
  }

  // ================================================================ movie loading
  async loadMovie(name, frame = 1) {
    this.busy = true;
    this.lateClicks = []; // clicks made while the previous movie was busy do not carry over
    if (this.movie) {
      await this.vm.dispatch(this, [this.movieScriptGroup()], "stopMovie");
      await this.endAllSprites();
    }
    this.stopMedia();
    let movie;
    try { movie = await Movie.load(name); }
    catch (e) { console.warn(`movie "${name}" not available`, e.message); this.busy = false; return; }
    this.movie = movie;
    this.states = buildStates(movie.data.score || { channels: 0, frames: [] });
    this.channels = movie.data.score ? movie.data.score.channels : 0;
    this.fps = movie.stage.frameRate || 15;
    this.palette = this.root.defaultPalette;
    this.waitCue = null;
    this.frame = 0;
    this.pendingFrame = null;
    this.pendingMovie = null;
    this.jumpFrame = null;
    this.overrides = [];
    this.hidden = new Set();
    this.puppets = new Set();
    this.puppetBase = [];
    this.lastRecs = [];
    this.instances = [];
    this.frameScript = null;
    this._movieScripts = null;
    this.rolled = 0;
    this.rolledKey = "";
    await this.vm.dispatch(this, [this.movieScriptGroup()], "prepareMovie");
    const f = typeof frame === "string" ? movie.labelFrame(frame) || 1 : frame || 1;
    await this.enterFrame(f, { startMovie: true });
  }

  stopMedia() {
    this.sound.stopAll();
    for (const v of this.videos.values()) v.stop();
    this.videos.clear();
    this.filmloops.clear();
  }

  start() {
    // Timer-driven (not rAF): frame timing must not depend on display refresh, which browsers
    // throttle or skip (headless, hidden windows). The canvas is presented at the next vsync anyway.
    const loop = () => {
      if (this.stopped) return;
      this.update(performance.now());
      setTimeout(loop, 4);
    };
    loop();
  }

  stop() { this.stopped = true; if (this.root !== this) { for (const v of this.videos.values()) v.stop(); } else this.stopMedia(); }

  // ================================================================ main loop
  update(now) {
    if (!this.movie || this.busy) return;
    let videoChanged = false;
    for (const v of this.videos.values()) videoChanged = v.update() || videoChanged;
    if (this.opts.onTick) this.opts.onTick(this);
    const caret = this.focusField() && Math.floor(now / 500) % 2 === 0;
    if (caret !== this.caretOn) { this.caretOn = caret; this.dirty = true; }
    if (videoChanged || this.dirty) this.render();
    if (this.vm.busy) return; // a handler is running (maybe looping with updateStage)
    this.checkRollover();
    if (this.lateClicks && this.lateClicks.length) { this.pointer(...this.lateClicks.shift()); return; } // one per tick: down, then up
    if (this.pendingMovie) { this.advance(); return; }
    if (this.jumpFrame) { const f = this.jumpFrame; this.jumpFrame = null; this.busy = true; this.enterFrame(f); return; }
    if (this.paused) return;
    if (this.waitCue && this.cueBusy(this.waitCue)) { this.idle(now); return; }
    if (now < this.nextTime) { this.idle(now); return; }
    this.advance();
  }

  idle(now) {
    if (now - (this.lastIdle || 0) < 16) return;
    this.lastIdle = now;
    if (this.hasHandler("idle")) this.vm.dispatch(this, [this.frameScriptGroup(), this.movieScriptGroup()], "idle");
  }

  hasHandler(ev) {
    const fs = this.frameScript && this.frameScript.script;
    if (fs && fs.handler(ev)) return true;
    return this.movieScripts().some(s => s.handler(ev));
  }

  cueBusy({ channel }) {
    if (channel < 0) return this.sound.busy(-channel);
    const v = this.videos.get(String(channel));
    return !!v && !v.done;
  }

  async advance() {
    this.busy = true;
    if (!this.pendingMovie) await this.frameEvent("exitFrame");
    if (this.stopped) return;
    if (this.pendingMovie) {
      const { name, frame } = this.pendingMovie;
      this.pendingMovie = null;
      this.busy = false;
      await this.loadMovie(name, frame);
      return;
    }
    let next = this.pendingFrame ?? this.frame + 1;
    this.pendingFrame = null;
    if (next > this.states.length) {
      // end of score: hold on the last frame
      next = this.states.length;
      if (next === this.frame) { this.nextTime = performance.now() + 1000 / this.fps; this.busy = false; return; }
    }
    await this.enterFrame(next);
  }

  /** Frame events go to every sprite's behaviors, then the frame script, then (if unhandled) movie scripts. */
  async frameEvent(ev) {
    this.inFrameEvent = true;
    await this.vm.dispatch(this, this.spriteGroups(), ev, [], { independent: true });
    await this.vm.dispatch(this, [this.frameScriptGroup(), this.movieScriptGroup()], ev);
    this.inFrameEvent = false;
  }

  async enterFrame(f, opts = {}) {
    this.busy = true;
    this.frame = f;
    this.tick++;
    const st = this.states[f - 1];
    const main = st ? st.main : null;
    this.waitCue = null;
    if (main) {
      if (main.tempo && main.tempo.fps) this.fps = main.tempo.fps;
      if (main.tempo && main.tempo.waitCue) this.waitCue = main.tempo.waitCue;
      this.applyPalette(main.palette);
      this.sound.scoreChannel(1, main.sound1 ? this.movie.member(...main.sound1) : null);
      this.sound.scoreChannel(2, main.sound2 ? this.movie.member(...main.sound2) : null);
    } else {
      this.sound.scoreChannel(1, null);
      this.sound.scoreChannel(2, null);
    }
    await this.updateChannels(st, main);
    if (opts.startMovie) await this.vm.dispatch(this, [this.movieScriptGroup()], "startMovie");
    await this.frameEvent("prepareFrame");
    const trans = main && main.transition ? this.movie.member(...main.transition) : null;
    if (trans && !opts.startMovie) {
      const from = this.stage.snapshot();
      this.render();
      const to = this.stage.snapshot();
      this.stage.ctx.drawImage(from, 0, 0);
      await runTransition(this.stage.ctx, from, to, trans);
    } else {
      this.render();
    }
    await this.frameEvent("enterFrame");
    this.nextTime = performance.now() + 1000 / this.fps + this.extraDelay;
    this.extraDelay = 0;
    this.busy = false;
    if (this.opts.onFrame) this.opts.onFrame(this);
  }

  /** Apply score data to channels; spans start/end. Director 6 "auto-puppets" sprite properties set by Lingo:
   *  they stay in effect until the sprite span ends (the score's per-frame data does not undo them). */
  async updateChannels(st, main) {
    const ended = [], started = [];
    for (let ch = 1; ch <= this.channels; ch++) {
      if (this.puppets.has(ch)) continue;
      const rec = st ? st.sprites[ch] : null;
      this.lastRecs[ch] = rec;
      const span = rec && rec.member && rec.member[1] ? rec.span : null;
      const cur = this.instances[ch];
      if ((cur ? cur.span : null) !== span) {
        this.overrides[ch] = null;
        for (const k of this.filmloops.keys()) if (k === String(ch) || k.startsWith(ch + ".")) this.filmloops.delete(k); // a new sprite restarts its filmloop
        if (cur) ended.push([ch, cur]);
        this.instances[ch] = span !== null ? { span, list: this.makeBehaviors(rec, ch) } : null;
        if (span !== null) started.push(ch);
      }
    }
    // frame script instance (a new instance when the frame script changes)
    const key = main && main.script ? main.script.join(":") : null;
    if ((this.frameScript ? this.frameScript.key : null) !== key) {
      if (this.frameScript) await this.vm.dispatch(this, [this.frameScriptGroup()], "endSprite");
      const m = key ? this.movie.member(...main.script) : null;
      const script = m ? this.vm.scriptOf(m) : null;
      this.frameScript = script ? { key, script, inst: new Instance(script) } : null;
      if (this.frameScript) await this.vm.dispatch(this, [this.frameScriptGroup()], "beginSprite");
    }
    for (const [ch, cur] of ended) {
      if (cur.list.length) await this.vm.dispatch(this, [this.instGroup(cur.list, ch)], "endSprite", [], { independent: true });
    }
    for (const ch of started) {
      const list = this.instances[ch].list;
      if (list.length) await this.vm.dispatch(this, [this.instGroup(list, ch)], "beginSprite", [], { independent: true });
    }
  }

  instGroup(list, ch) { return list.map(inst => ({ script: inst.script, me: inst, spriteNum: ch })); }

  makeBehaviors(rec, ch) {
    const list = [];
    for (const [lib, num] of rec.behaviors || []) {
      const m = this.movie.member(lib, num);
      const script = m ? this.vm.scriptOf(m) : null;
      if (!script) continue;
      const inst = new Instance(script);
      inst.spriteNum = ch;
      if (inst.props.has("spritenum")) inst.props.set("spritenum", ch);
      list.push(inst);
    }
    return list;
  }

  async endAllSprites() {
    for (let ch = 1; ch < this.instances.length; ch++) {
      const cur = this.instances[ch];
      if (cur && cur.list.length) await this.vm.dispatch(this, [this.instGroup(cur.list, ch)], "endSprite", [], { independent: true });
    }
  }

  // ================================================================ script groups
  movieScripts() {
    if (!this._movieScripts) {
      this._movieScripts = [];
      for (const c of this.movie.castLibs) {
        if (!c) continue;
        for (const m of c.members.values()) if (m.type === "script" && m.scriptType === "movie" && m.script) this._movieScripts.push(this.vm.scriptOf(m));
      }
    }
    return this._movieScripts;
  }
  movieScriptGroup() { return this.movie ? this.movieScripts().map(script => ({ script })) : []; }
  frameScriptGroup() { return this.frameScript ? [{ script: this.frameScript.script, me: this.frameScript.inst }] : []; }
  spriteGroups() {
    const g = [];
    for (let ch = 1; ch < this.instances.length; ch++) {
      const cur = this.instances[ch];
      if (cur && cur.list.length) g.push(this.instGroup(cur.list, ch));
    }
    return g;
  }
  behaviorInstances(n) { return this.instances[n] ? this.instances[n].list : []; }

  /** Mouse/rollover hierarchy for sprite n: behaviors, member script, frame script, movie scripts. */
  mouseGroups(n) {
    const groups = [];
    if (n) {
      groups.push(this.instGroup(this.behaviorInstances(n), n));
      const s = this.sprite(n);
      const m = s ? this.movie.member(...s.member) : null;
      groups.push(m && m.type !== "script" && m.script ? [{ script: this.vm.scriptOf(m), spriteNum: n }] : []);
    }
    groups.push(this.frameScriptGroup(), this.movieScriptGroup());
    return groups;
  }

  sendAllSprites(name, args) { this.vm.dispatch(this, this.spriteGroups(), name, args, { independent: true }); }

  // ================================================================ sprites (score + Lingo)
  scoreRec(n) { const st = this.states[this.frame - 1]; return st ? st.sprites[n] : null; }

  sprite(n) {
    const base = this.puppets.has(n) ? this.puppetBase[n] : this.scoreRec(n);
    const ov = this.overrides[n];
    if (!ov && !this.hidden.has(n)) return base || null;
    const out = Object.assign({}, base || EMPTY_SPRITE, ov);
    if (this.hidden.has(n)) out.visible = false;
    return out;
  }

  /** `the visible of sprite` belongs to the channel in Director 6: it survives sprite changes in that channel. */
  setVisible(n, on) {
    if (on) this.hidden.delete(n); else this.hidden.add(n);
    this.dirty = true;
  }

  setSprite(n, patch) {
    this.overrides[n] = Object.assign(this.overrides[n] || {}, patch);
    this.dirty = true;
  }

  puppetSprite(n, on) {
    if (on && !this.puppets.has(n)) {
      this.puppetBase[n] = Object.assign({}, this.sprite(n) || EMPTY_SPRITE);
      delete this.puppetBase[n].visible; // visibility is per channel (this.hidden), not part of the sprite
      this.overrides[n] = null;
      this.puppets.add(n);
    } else if (!on && this.puppets.has(n)) {
      this.puppets.delete(n);
      this.overrides[n] = null;
      this.lastRecs[n] = this.scoreRec(n);
      this.dirty = true;
    }
  }
  isPuppet(n) { return this.puppets.has(n); }

  sprites() {
    const out = new Array(this.channels + 1).fill(null);
    for (let ch = 1; ch <= this.channels; ch++) out[ch] = this.sprite(ch);
    return out;
  }

  spriteBounds(n) { return spriteRect(this.movie, this.sprite(n)); }

  /** Lingo `sprite a intersects b`: bounding rects, refined to opaque pixels when both are matte bitmaps (Director). */
  spritesIntersect(a, b) {
    const r1 = this.spriteBounds(a), r2 = this.spriteBounds(b);
    if (!r1 || !r2) return false;
    const l = Math.max(r1[0], r2[0]), t = Math.max(r1[1], r2[1]), r = Math.min(r1[2], r2[2]), btm = Math.min(r1[3], r2[3]);
    if (l >= r || t >= btm) return false;
    const s1 = this.sprite(a), s2 = this.sprite(b);
    const m1 = this.movie.member(...s1.member), m2 = this.movie.member(...s2.member);
    if (s1.ink !== 8 || s2.ink !== 8 || m1.type !== "bitmap" || m2.type !== "bitmap" || !m1.image || !m2.image) return true;
    const env = this.env();
    const alpha = (m, sp, rect) => {
      const v = this.stage.variant(m, sp, env);
      if (!v.alpha) v.alpha = v.canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, v.canvas.width, v.canvas.height);
      const { width: w, height: h, data } = v.alpha, sx = w / (rect[2] - rect[0]), sy = h / (rect[3] - rect[1]);
      return (x, y) => data[(Math.floor((y - rect[1]) * sy) * w + Math.floor((x - rect[0]) * sx)) * 4 + 3] > 0;
    };
    const o1 = alpha(m1, s1, r1), o2 = alpha(m2, s2, r2);
    for (let y = t; y < btm; y++) for (let x = l; x < r; x++) if (o1(x, y) && o2(x, y)) return true;
    return false;
  }

  rectToSprite(n, r) {
    const s = this.sprite(n);
    const m = s ? this.movie.member(...s.member) : null;
    const w = r.r - r.l, h = r.b - r.t;
    if (m && m.type === "bitmap") return { x: Math.round(r.l + m.regX * w / m.width), y: Math.round(r.t + m.regY * h / m.height), w, h, stretch: true };
    if (m && (m.type === "filmloop" || m.type === "xtra")) return { x: Math.round(r.l + w / 2), y: Math.round(r.t + h / 2), w, h, stretch: true };
    return { x: r.l, y: r.t, w, h, stretch: true };
  }

  /** Topmost visible sprite at (x, y) (or test only channel `only`). activeOnly: skip sprites without scripts,
   *  which Director's mouse messages pass through (an "active" sprite has a behavior or a member script). */
  spriteAt(x, y, only = 0, activeOnly = false) {
    if (!this.movie) return 0;
    const env = this.env();
    for (let ch = only || this.channels; ch >= (only || 1); ch--) {
      const s = this.sprite(ch);
      if (!s || s.visible === false || !s.member || !s.member[1]) continue;
      const m = this.movie.member(...s.member);
      if (!m || m.type === "script" || m.type === "sound") continue;
      if (activeOnly && !this.behaviorInstances(ch).length && !(m.script && m.type !== "script") && !this.isEditable(ch)) continue;
      const r = spriteRect(this.movie, s);
      if (!r || x < r[0] || x >= r[2] || y < r[1] || y >= r[3]) continue;
      if (!this.stage.hitOpaque(m, s, env, r, x, y, String(ch))) continue;
      return ch;
    }
    return 0;
  }

  // ================================================================ navigation (Lingo go)
  goLingo(frame, movie) {
    if (movie !== VOID && movie !== null && toStr(movie) !== "") {
      const name = toStr(movie).replace(/\\/g, "/").split("/").pop().replace(/\.[^.]*$/, "").toLowerCase();
      if (this.root.opts.onGoMovie && this.root.opts.onGoMovie(name)) return; // page-level override (minigame picker)
      this.pendingMovie = { name, frame: frame === VOID ? 1 : typeof frame === "number" ? frame : toStr(frame) };
      return;
    }
    let f = null;
    if (typeof frame === "number") f = frame;
    else if (frame instanceof Sym) {
      const k = frame.name.toLowerCase();
      f = k === "next" ? this.marker(1) : k === "previous" ? this.marker(-1) : k === "loop" ? this.marker(0) : null;
    } else if (frame !== VOID) f = this.movie.labelFrame(toStr(frame));
    if (!f) return;
    this.waitCue = null;
    if (this.inFrameEvent) this.pendingFrame = f;
    else { this.jumpFrame = f; this.pendingFrame = null; } // from mouse/key handlers the playhead moves at once
  }

  marker(n) {
    const frames = this.movie.labels.map(l => l.frame).sort((a, b) => a - b);
    let i = frames.filter(fr => fr <= this.frame).length - 1;
    i += n;
    if (i < 0) return frames[0] || 1;
    if (i >= frames.length) return n > 0 ? this.frame : frames[frames.length - 1];
    return frames[i];
  }

  delayTicks(t) { this.extraDelay += t * 1000 / 60; }

  /** updateStage: draw now, let the browser present it, then continue the handler. */
  updateStage(done) {
    this.render();
    setTimeout(done, 16);
  }

  setCursor(c) {
    if (c === 0) return;
    const css = typeof c === "number" ? CURSORS[c] ?? "default" : "pointer";
    (this.root.opts.container || this.canvas).style.cursor = css;
  }

  setCastLibFile(num, path) {
    const name = toStr(path).replace(/\\/g, "/").split("/").pop().replace(/\.[^.]*$/, "").toLowerCase();
    const data = this.root.castData.get(name);
    if (!data) { console.warn(`cast "${name}" not available`); return; }
    const old = this.movie.castLibs[num];
    const lib = new CastLib(num, old ? old.name : name, data, `${GAME}${name}/`, 1);
    lib.fileName = toStr(path);
    this.movie.castLibs[num] = lib;
    this._movieScripts = null;
    this.movie.preload().then(() => { this.dirty = true; });
  }

  // ================================================================ input
  /** Scroll a scrollable rich text under the pointer (Director's text scrollbar). Returns true if handled. */
  scrollText(x, y, dy) {
    if (this.root === this) { const w = this.windows.at(x, y); if (w) return w.player.scrollText(x - w.rect.l, y - w.rect.t, dy); }
    if (!this.movie) return false;
    for (let ch = this.channels; ch >= 1; ch--) {
      const s = this.sprite(ch);
      const m = s && s.visible !== false && s.member && this.movie.member(...s.member);
      if (!m || !isScrollText(m) || !s.h || m.height <= s.h) continue;
      if (x < s.x || x >= s.x + (s.w || m.width) || y < s.y || y >= s.y + s.h) continue;
      m.scrollTop = Math.max(0, Math.min(m.height - s.h, (m.scrollTop || 0) + dy));
      this.dirty = true;
      return true;
    }
    return false;
  }

  pointer(type, x, y) {
    if (this.root === this) {
      const w = this.windows.at(x, y);
      if (w) return w.player.pointer(type, x - w.rect.l, y - w.rect.t);
      if (this.windows.modal()) return; // a dialog window is open: the stage ignores the mouse
    }
    const inp = this.input;
    inp.x = Math.round(x); inp.y = Math.round(y);
    inp.lastEvent = performance.now();
    if (type === "move" || !this.movie) return;
    if (type === "down") {
      // click on a scrollbar (right 16px of a scrollable text box) pages up/down
      const s = this.sprite(this.spriteAt(inp.x, inp.y));
      const m = s && this.movie.member(...s.member);
      if (m && isScrollText(m) && s.h && m.height > s.h && inp.x >= s.x + (s.w || m.width) - 16) {
        const thumb = s.y + ((m.scrollTop || 0) / m.height) * s.h;
        this.scrollText(inp.x, inp.y, inp.y < thumb ? -s.h + 20 : s.h - 20);
        return;
      }
      const now = performance.now();
      inp.doubleClick = now - (inp.lastDown || 0) < 400;
      inp.lastDown = now;
      inp.down = true;
      if (this.vm.busy || this.busy) return this.lateClick(type);
      const n = this.spriteAt(inp.x, inp.y, 0, true);
      this.clickOn = n;
      if (n && this.isEditable(n)) this.focus = n;
      this.vm.dispatch(this, this.mouseGroups(n), "mouseDown", [], { spriteNum: n });
    } else if (type === "up") {
      inp.down = false;
      if (this.vm.busy || this.busy) return this.lateClick(type);
      const n = this.spriteAt(inp.x, inp.y, 0, true);
      this.vm.dispatch(this, this.mouseGroups(n), "mouseUp", [], { spriteNum: n });
    }
  }

  /** A click while a frame or handler is still running (slow devices, transitions) runs as soon as it ends. */
  lateClick(type) {
    if (!this.lateClicks) this.lateClicks = [];
    if (this.lateClicks.length < 6) this.lateClicks.push([type, this.input.x, this.input.y]);
  }

  key(type, e) {
    if (this.root === this) {
      const w = this.windows.top();
      if (w) return w.player.key(type, e);
    }
    const inp = this.input;
    inp.lastEvent = performance.now();
    if (type === "down") {
      this.keysDown.add(e.keyCode);
      inp.key = e.key.length === 1 ? e.key : { Enter: "\r", Backspace: "\b", Tab: "\t", Escape: "\x1b" }[e.key] || "";
      inp.keyCode = e.keyCode;
      if (this.vm.busy || !this.movie) return;
      const f = this.focusField();
      if (f) {
        // the editable field's scripts see the key first; the field types it unless they handle it without `pass`
        const groups = this.mouseGroups(f).slice(0, 2);
        const key = inp.key;
        this.vm.dispatch(this, groups, "keyDown", [], { spriteNum: f, detail: true }).then(r => {
          if (!r.handled || r.passed) this.editField(f, key);
        });
      } else {
        this.vm.dispatch(this, [this.frameScriptGroup(), this.movieScriptGroup()], "keyDown");
      }
    } else {
      this.keysDown.delete(e.keyCode);
      if (!this.vm.busy && this.movie) this.vm.dispatch(this, [this.frameScriptGroup(), this.movieScriptGroup()], "keyUp");
    }
  }

  /** Lingo `the mouseLine`: line of the text field under the pointer (same geometry as Stage.textCanvas), else -1. */
  mouseLine() {
    const n = this.spriteAt(this.input.x, this.input.y);
    const s = n && this.sprite(n);
    const m = s && this.movie.member(...s.member);
    if (!m || m.type !== "text") return -1;
    const r0 = (m.runs && m.runs[0]) || { size: 12 };
    const lh = r0.height || Math.round(r0.size * 1.2);
    const pad = (m.border || 0) + (m.gutter || 0);
    const lines = (m.text || "").split(/\r\n?|\n/).length;
    return Math.min(lines, Math.max(1, Math.floor((this.input.y - s.y - pad) / lh) + 1));
  }

  // ================================================================ editable fields
  isEditable(n) {
    const s = this.sprite(n);
    if (!s || s.visible === false || !s.member || !s.member[1]) return false;
    const m = this.movie.member(...s.member);
    if (!m || m.type !== "text") return false;
    return s.editable ?? (!!(s.flags & 0x40) || !!(m.textFlags & 1));
  }

  focusField() {
    if (this.focus && this.isEditable(this.focus)) return this.focus;
    this.focus = 0;
    for (let ch = 1; ch <= this.channels; ch++) if (this.isEditable(ch)) { this.focus = ch; break; }
    return this.focus;
  }

  editField(n, key) {
    const s = this.sprite(n);
    const m = s && this.movie.member(...s.member);
    if (!m) return;
    let t = m.text || "";
    if (key === "\b") t = t.slice(0, -1);
    else if (key === "\r") t += "\r";
    else if (key && key.length === 1 && key >= " ") t += key;
    else return;
    m.text = t;
    this.dirty = true;
  }

  checkRollover() {
    if (this.input.x < 0) return;
    const n = this.spriteAt(this.input.x, this.input.y, 0, true);
    // identity = channel + sprite span: a new sprite appearing under a still pointer gets mouseEnter too
    const key = n ? `${n}:${this.instances[n] ? this.instances[n].span : ""}` : "";
    if (key === this.rolledKey) {
      const now = performance.now();
      if (n && now - (this.lastWithin || 0) > 100) { this.lastWithin = now; this.vm.dispatch(this, this.mouseGroups(n).slice(0, 2), "mouseWithin", [], { spriteNum: n }); }
      return;
    }
    const old = this.rolled;
    this.rolled = n;
    this.rolledKey = key;
    if (old) this.vm.dispatch(this, this.mouseGroups(old).slice(0, 2), "mouseLeave", [], { spriteNum: old });
    if (n) this.vm.dispatch(this, this.mouseGroups(n).slice(0, 2), "mouseEnter", [], { spriteNum: n });
  }

  // ================================================================ rendering
  applyPalette(p) {
    if (!p) return;
    const [lib, id] = p;
    if (id > 0 && lib > 0) {
      const m = this.movie.member(lib, id);
      if (m && m.colors) this.palette = Object.assign(new Palette(m.colors), { id: `${lib}:${id}` });
    } else if (id < 0 && this.builtinPalettes[String(id)]) {
      this.palette = Object.assign(new Palette(this.builtinPalettes[String(id)]), { id: String(id) });
    }
  }

  env(used) {
    return {
      movie: this.movie,
      palette: this.palette,
      caret: this.caretOn ? String(this.focus) : null,
      filmloop: (path, m) => this.filmloopFrame(path, m),
      video: path => { if (used) used.add(path); return this.videoFor(path); },
    };
  }

  render() {
    if (!this.movie) return;
    const t0 = performance.now();
    const used = new Set();
    this.dirty = false;
    this.stage.clear(this.palette.css(this.movie.stage.color));
    this.stage.drawSprites(this.sprites(), this.env(used));
    for (const [path, v] of this.videos) if (!used.has(path)) { v.stop(); this.videos.delete(path); }
    this.renderMs = performance.now() - t0;
  }

  filmloopFrame(path, m) {
    if (!m.score) return null;
    if (!m._states) m._states = buildStates(m.score);
    const n = m._states.length;
    if (!n) return null;
    let fl = this.filmloops.get(path);
    if (!fl || fl.member !== m) { fl = { member: m, frame: 0, tick: this.tick }; this.filmloops.set(path, fl); }
    else if (fl.tick !== this.tick) {
      // filmloop flag 0x20 = play once (one-shot animations such as explosions), else loop
      const once = parseInt((m.specRaw || "").slice(16, 24), 16) & 0x20;
      fl.frame = once ? Math.min(fl.frame + 1, n - 1) : (fl.frame + 1) % n;
      fl.tick = this.tick;
    }
    return m._states[fl.frame].sprites;
  }

  videoFor(path) {
    const sprite = this.sprite(+path);
    if (!sprite) return null;
    const m = this.movie.member(...sprite.member);
    if (!m || !m.file) return null;
    let v = this.videos.get(path);
    if (!v || v.url !== GAME + m.file) {
      if (v) v.stop();
      v = new VideoInstance(GAME + m.file, this.sound);
      this.videos.set(path, v);
    }
    return v.ready ? v.canvas : null;
  }

  // ================================================================ projector-level actions
  quit() {
    this.stop();
    for (const w of this.windows.list()) this.windows.forget(w.name);
    if (this.ui) this.ui.quit();
  }
  openURL() { window.open("https://www.google.com", "_blank", "noopener"); } // offline build: "cerca indizi" goes to Google
}
