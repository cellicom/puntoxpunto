// Lingo built-in functions, "the" properties, object properties and chunk expressions.
// Every function receives ctx = { task, frame, player, wantResult } and the evaluated arguments.
import {
  VOID, LFloat, Sym, LList, LPropList, LPoint, LRect, MemberRef, CastLibRef, SpriteRef, WindowRef, XtraRef,
  ScriptRef, Instance, LingoError, truthy, bool, toStr, repr, equals, compare, toNumber, num, numberFromString, duplicate,
} from "./types.js";

const SPRITE_PROP = { 1: "type", 2: "backColor", 3: "bottom", 4: "castNum", 5: "constraint", 6: "cursor", 7: "foreColor", 8: "height",
  10: "ink", 11: "left", 12: "lineSize", 13: "locH", 14: "locV", 18: "puppet", 19: "right", 22: "stretch", 23: "top", 24: "trails",
  25: "visible", 27: "width", 28: "blend", 29: "scriptNum", 30: "moveableSprite", 31: "editableText", 33: "loc", 34: "rect",
  35: "memberNum", 36: "castLibNum", 37: "member", 38: "scriptInstanceList" };
const ANIM_PROP = { 6: "colorDepth", 12: "doubleClick", 13: "key", 14: "lastClick", 15: "lastEvent", 16: "keyCode", 17: "lastKey",
  18: "lastRoll", 19: "timeoutLapsed", 25: "soundEnabled", 26: "soundLevel", 27: "stageColor", 34: "timer", 22: "quickTimePresent" };
const MEMBER_PROP = { 1: "name", 2: "text", 3: "textStyle", 4: "textFont", 5: "textHeight", 6: "textAlign", 7: "textSize", 8: "picture",
  9: "hilite", 10: "number", 11: "size", 12: "loop", 13: "duration", 17: "foreColor", 18: "backColor", 19: "type" };
const MOVIE_PROP_V4 = { 6: "short time", 7: "abbr time", 8: "long time", 9: "short date", 10: "abbr date", 11: "long date" };

// ------------------------------------------------------------------ chunks
const SPLIT = {
  line: s => s.split("\r"),
  item: (s, d) => s.split(d),
  word: s => s.split(/[ \t\r\n]+/).filter(w => w !== ""),
  char: s => [...s],
};

function chunkRange(len, first, last) {
  let f = toNumber(first), l = last === 0 || last === VOID ? f : toNumber(last);
  if (f < 0 || l < 0) { f = len; l = len; } // the last chunk
  return [Math.max(1, f), Math.min(len, l)];
}

/** Locate a chunk inside s: returns [start, end] character offsets (end exclusive) or null. */
function locate(s, type, first, last, delim) {
  if (type === "char") {
    const [f, l] = chunkRange(s.length, first, last);
    return f > s.length ? [s.length, s.length] : [f - 1, l];
  }
  if (type === "word") {
    const re = /[^ \t\r\n]+/g;
    const spans = [];
    let m;
    while ((m = re.exec(s))) spans.push([m.index, m.index + m[0].length]);
    const [f, l] = chunkRange(spans.length, first, last);
    if (!spans.length || f > spans.length) return null;
    return [spans[f - 1][0], spans[l - 1][1]];
  }
  const sep = type === "line" ? "\r" : delim;
  const parts = s.split(sep);
  const [f, l] = chunkRange(parts.length, first, last);
  if (f > parts.length) return null;
  let start = 0;
  for (let i = 0; i < f - 1; i++) start += parts[i].length + sep.length;
  let end = start;
  for (let i = f - 1; i < l; i++) end += parts[i].length + (i < l - 1 ? sep.length : 0);
  return [start, end];
}

export class Lib {
  static types = { LList, LPropList, Sym };
  constructor(vm) {
    this.vm = vm;
    this.itemDelimiter = ",";
    this.searchPath = new LList();
    this.fns = makeBuiltins(this);
  }

  // -------------------------------------------------------------- chunk ops
  readChunkSpec(st) {
    const lastLine = st.pop(), firstLine = st.pop(), lastItem = st.pop(), firstItem = st.pop();
    const lastWord = st.pop(), firstWord = st.pop(), lastChar = st.pop(), firstChar = st.pop();
    const spec = [];
    // applied outermost first: line, item, word, char
    for (const [type, f, l] of [["line", firstLine, lastLine], ["item", firstItem, lastItem], ["word", firstWord, lastWord], ["char", firstChar, lastChar]]) {
      if (toNumber(f) !== 0) spec.push([type, f, l]);
    }
    return spec;
  }

  chunkGet(s, spec) {
    for (const [type, f, l] of spec) {
      const r = locate(s, type, f, l, this.itemDelimiter);
      s = r ? s.slice(r[0], r[1]) : "";
    }
    return s;
  }

  /** Replace/insert into the chunk designated by spec (putType 1 into, 2 after, 3 before). */
  chunkPut(s, spec, value, putType = 1) {
    if (!spec.length) return putType === 1 ? value : putType === 2 ? s + value : value + s;
    const [type, f, l] = spec[0];
    let r = locate(s, type, f, l, this.itemDelimiter);
    if (!r) {
      // putting into a chunk past the end extends the string with delimiters
      const sep = type === "line" ? "\r" : type === "item" ? this.itemDelimiter : type === "word" ? " " : "";
      const count = type === "char" ? s.length : (SPLIT[type](s, this.itemDelimiter)).length || (s === "" ? 0 : 1);
      const need = Math.max(0, toNumber(f) - Math.max(count, s === "" ? 0 : 1));
      s = s + sep.repeat(s === "" ? Math.max(0, toNumber(f) - 1) : need);
      r = [s.length, s.length];
    }
    const inner = this.chunkPut(s.slice(r[0], r[1]), spec.slice(1), value, putType);
    return s.slice(0, r[0]) + inner + s.slice(r[1]);
  }

  chunkDelete(s, spec) {
    if (!spec.length) return "";
    if (spec.length > 1) {
      const [type, f, l] = spec[0];
      const r = locate(s, type, f, l, this.itemDelimiter);
      if (!r) return s;
      return s.slice(0, r[0]) + this.chunkDelete(s.slice(r[0], r[1]), spec.slice(1)) + s.slice(r[1]);
    }
    const [type, f, l] = spec[0];
    const r = locate(s, type, f, l, this.itemDelimiter);
    if (!r) return s;
    let [a, b] = r;
    // deleting a line/item/word also removes one adjacent delimiter
    if (type !== "char") {
      const sep = type === "line" ? "\r" : type === "item" ? this.itemDelimiter : " ";
      if (s.slice(b, b + sep.length) === sep) b += sep.length;
      else if (a >= sep.length && s.slice(a - sep.length, a) === sep) a -= sep.length;
    }
    return s.slice(0, a) + s.slice(b);
  }

  chunkCount(s, type) {
    s = toStr(s);
    if (type === 1) return s.length;
    if (type === 2) return SPLIT.word(s).length;
    if (type === 3) return s === "" ? 0 : s.split(this.itemDelimiter).length;
    if (type === 4) return s === "" ? 0 : s.split("\r").length;
    return 0;
  }

  // -------------------------------------------------------------- members / fields
  movie(f) { return f.player.movie; }

  castLibNum(player, castLib) {
    if (castLib === VOID || castLib === 0) return 0;
    if (castLib instanceof CastLibRef) return castLib.num;
    if (typeof castLib === "string") {
      const i = player.movie.castLibs.findIndex(c => c && c.name.toLowerCase() === castLib.toLowerCase());
      return i > 0 ? i : 0;
    }
    return toNumber(castLib);
  }

  /** member(id, castLib) -> MemberRef (num 0 when not found). */
  memberRef(player, id, castLib) {
    if (id instanceof MemberRef) return id;
    if (id instanceof LFloat) id = Math.round(id.v);
    const mv = player.movie;
    const lib = this.castLibNum(player, castLib);
    if (typeof id === "number") return new MemberRef(lib || 1, id);
    const name = toStr(id); // a string always names the member, even "2"
    const libs = lib ? [lib] : mv.castLibs.map((c, i) => i).filter(i => mv.castLibs[i]);
    for (const l of libs) {
      const m = mv.castLibs[l] && mv.castLibs[l].findByName(name);
      if (m) return new MemberRef(l, m.num);
    }
    return new MemberRef(lib || 1, 0);
  }

  memberData(player, ref) { return ref && ref.num ? player.movie.member(ref.lib, ref.num) : null; }

  fieldText(f, id, castLib) {
    const m = this.memberData(f.player, this.memberRef(f.player, id, castLib));
    return m ? (m.text || "").replace(/\n/g, "\r") : "";
  }

  setFieldText(f, id, castLib, v) {
    const m = this.memberData(f.player, this.memberRef(f.player, id, castLib));
    if (m) { m.text = toStr(v); f.player.dirty = true; }
  }

  // -------------------------------------------------------------- sprites
  spriteNum(v) { return v instanceof SpriteRef ? v.n : toNumber(v); }

  spritesIntersect(f, a, b) { return f.player.spritesIntersect(this.spriteNum(a), this.spriteNum(b)); }

  spriteWithin(f, a, b) {
    const r1 = f.player.spriteBounds(this.spriteNum(a)), r2 = f.player.spriteBounds(this.spriteNum(b));
    return r1 && r2 && r1[0] >= r2[0] && r1[1] >= r2[1] && r1[2] <= r2[2] && r1[3] <= r2[3];
  }

  getSpriteProp(player, n, prop) {
    const s = player.sprite(n);
    const b = () => player.spriteBounds(n) || [0, 0, 0, 0];
    switch (prop) {
      case "member": return s && s.member ? new MemberRef(s.member[0], s.member[1]) : new MemberRef(0, 0);
      case "memberNum": case "castNum": return s && s.member ? s.member[1] : 0;
      case "castLibNum": return s && s.member ? s.member[0] : 0;
      case "locH": return s ? s.x : 0;
      case "locV": return s ? s.y : 0;
      case "loc": return new LPoint(s ? s.x : 0, s ? s.y : 0);
      case "visible": return bool(!s || s.visible !== false);
      case "ink": return s ? s.ink : 0;
      case "blend": return s ? (s.blendPct ?? (s.blend ? Math.round(100 - s.blend * 100 / 255) : 100)) : 100;
      case "puppet": return bool(player.isPuppet(n));
      case "foreColor": return s ? s.fore : 255;
      case "backColor": return s ? s.back : 0;
      case "left": return b()[0];
      case "top": return b()[1];
      case "right": return b()[2];
      case "bottom": return b()[3];
      case "width": { const r = b(); return r[2] - r[0]; }
      case "height": { const r = b(); return r[3] - r[1]; }
      case "rect": { const r = b(); return new LRect(r[0], r[1], r[2], r[3]); }
      case "type": return s && s.member && s.member[1] ? 16 : 0;
      case "spriteNum": return n;
      case "scriptInstanceList": return new LList(player.behaviorInstances(n));
      case "moveableSprite": return bool(s && s.moveable);
      case "editableText": case "editable": return bool(s && s.editable);
      case "trails": return bool(s && s.trails);
      case "stretch": return bool(s && s.stretch);
      default: return VOID;
    }
  }

  setSpriteProp(player, n, prop, v) {
    const patch = {};
    switch (prop) {
      case "member": {
        const ref = v instanceof MemberRef ? v : this.memberRef(player, v);
        patch.member = [ref.lib, ref.num];
        break;
      }
      case "memberNum": case "castNum": {
        const s = player.sprite(n);
        if (v instanceof MemberRef) patch.member = [v.lib, v.num];
        else patch.member = [s && s.member && s.member[0] ? s.member[0] : 1, toNumber(v)];
        break;
      }
      case "locH": patch.x = Math.round(num(v)); break;
      case "locV": patch.y = Math.round(num(v)); break;
      case "loc": if (v instanceof LPoint) { patch.x = Math.round(num(v.x)); patch.y = Math.round(num(v.y)); } break;
      case "visible": player.setVisible(n, truthy(v)); return;
      case "ink": patch.ink = toNumber(v); break;
      case "blend": patch.blendPct = toNumber(v); break;
      case "foreColor": patch.fore = toNumber(v); break;
      case "backColor": patch.back = toNumber(v); break;
      case "puppet": player.puppetSprite(n, truthy(v)); return;
      case "width": case "height": {
        const r = player.spriteBounds(n) || [0, 0, 0, 0];
        patch.stretch = true;
        patch.w = prop === "width" ? toNumber(v) : r[2] - r[0];
        patch.h = prop === "height" ? toNumber(v) : r[3] - r[1];
        break;
      }
      case "rect": if (v instanceof LRect) Object.assign(patch, player.rectToSprite(n, v)); break;
      case "moveableSprite": patch.moveable = truthy(v); break;
      case "editableText": case "editable": patch.editable = truthy(v); break;
      case "trails": patch.trails = truthy(v); break;
      case "stretch": patch.stretch = truthy(v); break;
      case "cursor": player.setCursor(v); return;
      default: return;
    }
    player.setSprite(n, patch);
  }

  // -------------------------------------------------------------- the-properties (V4 get/set)
  getV4(f, type, id, st) {
    const p = f.player;
    switch (type) {
      case 0:
        if (id > 11) { const s = toStr(st.pop()); return this.chunkGet(s, [[["char", "word", "item", "line"][id - 12], -1, -1]]); }
        return this.getMovieProp(f, MOVIE_PROP_V4[id] || `prop${id}`);
      case 1: return this.chunkCount(st.pop(), id);
      case 4: { const ch = toNumber(st.pop()); return p.sound.channelVolume(ch); }
      case 6: return this.getSpriteProp(p, this.spriteNum(st.pop()), SPRITE_PROP[id]);
      case 7: return this.getMovieProp(f, ANIM_PROP[id] || `anim${id}`);
      case 8: {
        if (id === 2) { const lib = st.pop(); const c = p.movie.castLibs[this.castLibNum(p, lib) || 1]; return c ? Math.max(0, ...c.members.keys()) : 0; }
        if (id === 4) return p.movie.castLibs.filter(Boolean).length;
        return 0;
      }
      default: {
        if (type >= 9 && type <= 21) {
          const castLib = st.pop(), memberId = st.pop();
          const ref = this.memberRef(p, memberId, castLib);
          const spec = type === 10 || type === 12 || type === 21 ? this.readChunkSpec(st) : null;
          const v = this.getMemberProp(p, ref, MEMBER_PROP[id]);
          return spec ? this.chunkGet(toStr(v), spec) : v;
        }
        return VOID;
      }
    }
  }

  setV4(f, type, id, v, st) {
    const p = f.player;
    switch (type) {
      case 4: { const ch = toNumber(st.pop()); p.sound.setChannelVolume(ch, toNumber(v)); return; }
      case 6: this.setSpriteProp(p, this.spriteNum(st.pop()), SPRITE_PROP[id], v); return;
      case 7: this.setMovieProp(f, ANIM_PROP[id] || `anim${id}`, v); return;
      default:
        if (type >= 9 && type <= 21) {
          const castLib = st.pop(), memberId = st.pop();
          const ref = this.memberRef(p, memberId, castLib);
          if (type === 10 || type === 12 || type === 21) {
            const spec = this.readChunkSpec(st);
            const cur = toStr(this.getMemberProp(p, ref, MEMBER_PROP[id]));
            this.setMemberProp(p, ref, MEMBER_PROP[id], this.chunkPut(cur, spec, toStr(v)));
          } else this.setMemberProp(p, ref, MEMBER_PROP[id], v);
        }
    }
  }

  getMemberProp(player, ref, prop) {
    const m = this.memberData(player, ref);
    switch (prop) {
      case "name": return m ? m.name || "" : "";
      case "text": return m ? (m.text || "").replace(/\n/g, "\r") : "";
      case "number": return m ? (ref.lib - 1) * 65536 + ref.num : -1;
      case "memberNum": return ref.num;
      case "castLibNum": return ref.lib;
      case "type": return Sym.get(m ? ({ bitmap: "bitmap", text: "field", richtext: "text", script: "script", sound: "sound",
        shape: "shape", filmloop: "filmLoop", palette: "palette", button: "button", transition: "transition", xtra: "quickTimeMedia" })[m.type] || m.type : "empty");
      case "hilite": return bool(m && m.hilite);
      case "width": return m ? m.width || 0 : 0;
      case "height": return m ? m.height || 0 : 0;
      case "rect": return m ? new LRect(0, 0, m.width || 0, m.height || 0) : new LRect(0, 0, 0, 0);
      case "regPoint": return m ? new LPoint(m.regX || 0, m.regY || 0) : new LPoint(0, 0);
      case "scrollTop": return m ? m.scrollTop || 0 : 0;
      case "loop": return bool(m && m.loop);
      case "duration": return m && m.duration ? Math.round(m.duration * 60) : 0;
      case "textFont": return m && m.runs && m.runs[0] ? m.runs[0].font : "";
      case "textSize": return m && m.runs && m.runs[0] ? m.runs[0].size : 12;
      case "textHeight": return m && m.runs && m.runs[0] ? m.runs[0].height : 12;
      case "foreColor": return 255;
      case "backColor": return 0;
      default: return VOID;
    }
  }

  setMemberProp(player, ref, prop, v) {
    const m = this.memberData(player, ref);
    if (!m) return;
    switch (prop) {
      case "text": m.text = toStr(v); break;
      case "name": m.name = toStr(v); break;
      case "hilite": m.hilite = truthy(v); break;
      case "scrollTop": m.scrollTop = toNumber(v); break;
      case "loop": m.loop = truthy(v); break;
      default: return;
    }
    player.dirty = true;
  }

  // -------------------------------------------------------------- movie properties
  getMovieProp(f, name) {
    const p = f.player, k = name.toLowerCase(), inp = p.input;
    switch (k) {
      case "frame": return p.pendingFrame ?? p.jumpFrame ?? p.frame; // go moves the playhead at once in Director
      case "framelabel": { const l = p.movie.labels.filter(x => x.frame === p.frame)[0]; return l ? l.label : 0; }
      case "moviename": return p.movie.name + ".dir";
      case "moviepath": return "C:\\punto\\data\\";
      case "searchpath": case "searchpaths": return this.searchPath;
      case "stage": return new WindowRef("stage");
      case "platform": return "Windows,32";
      case "machinetype": return 256;
      case "currentspritenum": return this.vm.current ? this.vm.current.spriteNum || 0 : 0;
      case "mouseh": return inp.x;
      case "mousev": return inp.y;
      case "mousedown": case "stilldown": return bool(inp.down);
      case "mouseup": return bool(!inp.down);
      case "doubleclick": return bool(inp.doubleClick);
      case "key": return inp.key || "";
      case "keycode": return inp.keyCode || 0;
      case "lastkey": case "lastclick": case "lastevent": case "lastroll": return Math.round((performance.now() - (inp.lastEvent || 0)) * 60 / 1000);
      case "mouseline": return p.mouseLine ? p.mouseLine() : -1;
      case "mousemember": { const n = p.spriteAt(inp.x, inp.y); const s = n ? p.sprite(n) : null; return s ? new MemberRef(s.member[0], s.member[1]) : VOID; }
      case "rollover": return p.spriteAt(inp.x, inp.y) || 0;
      case "clickon": return p.clickOn || 0;
      case "stageleft": case "stagetop": return 0;
      case "stageright": return 640;
      case "stagebottom": return 480;
      case "timer": return Math.round((performance.now() - p.root.timerStart) * 60 / 1000);
      case "ticks": return Math.round(performance.now() * 60 / 1000);
      case "milliseconds": return Math.round(performance.now());
      case "time": case "short time": case "abbr time": case "long time": {
        const d = new Date();
        return d.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
      }
      case "date": case "short date": case "abbr date": case "long date": return new Date().toLocaleDateString("it-IT");
      case "colordepth": return 32;
      case "soundenabled": return 1;
      case "soundlevel": return Math.round(p.sound.volume * 7);
      case "stagecolor": return p.movie.stage.color;
      case "pausestate": return bool(p.paused);
      case "quicktimepresent": return 1;
      case "itemdelimiter": return this.itemDelimiter;
      case "floatprecision": return 4;
      case "exitlock": return 0;
      case "lastframe": return p.states.length;
      case "result": return VOID;
      case "selection": case "selstart": case "selend": return 0;
      default: return VOID;
    }
  }

  setMovieProp(f, name, v) {
    const k = name.toLowerCase();
    if (k === "itemdelimiter") this.itemDelimiter = toStr(v) || ",";
    else if (k === "soundlevel") f.player.sound.setVolume(toNumber(v) / 7);
    else if (k === "stagecolor") f.player.movie.stage.color = toNumber(v);
    else if (k === "timeoutlength" || k === "idlehandlerperiod" || k === "idleloadmode" || k === "exitlock" || k === "keydownscript"
      || k === "mousedownscript" || k === "mouseupscript" || k === "timeoutscript" || k === "floatprecision" || k === "soundenabled"
      || k === "centerstage" || k === "fixstagesize" || k === "updatelock" || k === "beepon" || k === "colordepth") { /* accepted, no effect */ }
    else console.debug(`Lingo: set the ${name} ignored`);
  }

  // -------------------------------------------------------------- object properties (dot / "the x of obj")
  getObjProp(f, o, name) {
    const k = name.toLowerCase(), p = f.player;
    if (o instanceof Instance) return k === "spritenum" && !o.has("spritenum") ? o.spriteNum || 0 : o.get(name);
    if (o instanceof MemberRef) return this.getMemberProp(p, o, name === "memberNum" ? "memberNum" : name);
    if (o instanceof SpriteRef) return this.getSpriteProp(p, o.n, name === "editable" ? "editable" : name);
    if (o instanceof CastLibRef) {
      const c = p.movie.castLibs[o.num];
      if (k === "name") return c ? c.name : "";
      if (k === "filename") return c ? c.fileName || "" : "";
      if (k === "number") return o.num;
      return VOID;
    }
    if (o instanceof WindowRef) return p.windows.getProp(o.name, k);
    if (o instanceof LList) { if (k === "count") return o.items.length; return VOID; }
    if (o instanceof LPropList) { if (k === "count") return o.keys.length; const i = o.index(Sym.get(name)); return i >= 0 ? o.vals[i] : VOID; }
    if (o instanceof LRect) return { left: o.l, top: o.t, right: o.r, bottom: o.b, width: o.r - o.l, height: o.b - o.t }[k];
    if (o instanceof LPoint) return { loch: o.x, locv: o.y }[k];
    if (typeof o === "string" && k === "length") return o.length;
    return VOID;
  }

  setObjProp(f, o, name, v) {
    const k = name.toLowerCase(), p = f.player;
    if (o instanceof Instance) return o.set(name, v);
    if (o instanceof MemberRef) return this.setMemberProp(p, o, name, v);
    if (o instanceof SpriteRef) return this.setSpriteProp(p, o.n, k === "editable" ? "editable" : name, v);
    if (o instanceof CastLibRef) { if (k === "filename") p.setCastLibFile(o.num, toStr(v)); return; }
    if (o instanceof WindowRef) return p.windows.setProp(o.name, k, v);
    if (o instanceof LPropList) { const i = o.index(Sym.get(name)); if (i >= 0) o.vals[i] = v; else { o.keys.push(Sym.get(name)); o.vals.push(v); } }
  }

  tellTarget(f, w) {
    if (w instanceof WindowRef) return f.player.windows.playerFor(w.name) || f.player;
    return f.player;
  }
}

// ------------------------------------------------------------------ value() parser (literals only)
export function parseValue(s, lookup) {
  let i = 0;
  s = toStr(s);
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  const expr = () => {
    ws();
    if (s[i] === "[") {
      i++; ws();
      if (s[i] === ":") { i++; ws(); i++; return new LPropList(); }
      const items = [], keys = [];
      let isProp = false;
      while (i < s.length && s[i] !== "]") {
        const a = expr(); ws();
        if (s[i] === ":") { i++; isProp = true; keys.push(a); items.push(expr()); }
        else items.push(a);
        ws();
        if (s[i] === ",") i++;
        ws();
      }
      i++;
      return isProp ? new LPropList(keys, items) : new LList(items);
    }
    if (s[i] === '"') { const j = s.indexOf('"', i + 1); const r = s.slice(i + 1, j < 0 ? s.length : j); i = j < 0 ? s.length : j + 1; return r; }
    if (s[i] === "#") { i++; const m = /^[A-Za-z_0-9]+/.exec(s.slice(i)); i += m ? m[0].length : 0; return Sym.get(m ? m[0] : ""); }
    const m = /^[-+]?(\d+\.?\d*|\.\d+)/.exec(s.slice(i));
    if (m) { i += m[0].length; return numberFromString(m[0]); }
    const w = /^[A-Za-z_][A-Za-z_0-9]*/.exec(s.slice(i));
    if (w) {
      i += w[0].length;
      const lw = w[0].toLowerCase();
      if (lw === "true") return 1;
      if (lw === "false") return 0;
      if (lw === "void") return VOID;
      if (lw === "empty") return "";
      if (lw === "point" || lw === "rect") {
        ws(); i++;
        const a = [];
        while (i < s.length && s[i] !== ")") { a.push(num(expr())); ws(); if (s[i] === ",") i++; }
        i++;
        return lw === "point" ? new LPoint(a[0], a[1]) : new LRect(a[0], a[1], a[2], a[3]);
      }
      return lookup ? lookup(w[0]) : VOID;
    }
    i = s.length;
    return VOID;
  };
  const v = expr();
  ws();
  // simple binary arithmetic tail (e.g. "1+2") is not used by the game; anything else -> VOID
  return i >= s.length ? v : v;
}

// ------------------------------------------------------------------ FileIO (browser storage)
const STORE = "pxp:";
const fileKey = path => STORE + toStr(path).replace(/\\/g, "/").split("/").pop().toLowerCase();

function storeGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
function storeSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
function storeDel(k) { try { localStorage.removeItem(k); } catch (e) { /* storage unavailable */ } }

class FileIO {
  constructor() { this.name = ""; this.data = null; this.pos = 0; this.err = 0; this.mode = 0; }
}

// ------------------------------------------------------------------ builtins
function makeBuiltins(L) {
  const list = v => (v instanceof LList ? v : null);
  const plist = v => (v instanceof LPropList ? v : null);
  const ch = ctx => ctx.player;
  const fns = {
    // ---- lists
    list: (ctx, a) => new LList(a.slice()),
    count: (ctx, [l]) => l instanceof LList ? l.items.length : l instanceof LPropList ? l.keys.length : typeof l === "string" ? l.length : 0,
    getat: (ctx, [l, i]) => {
      if (l instanceof LList) return l.items[toNumber(i) - 1];
      if (l instanceof LPropList) return l.vals[toNumber(i) - 1];
      if (l instanceof LPoint) return [l.x, l.y][toNumber(i) - 1];
      if (l instanceof LRect) return [l.l, l.t, l.r, l.b][toNumber(i) - 1];
      throw new LingoError(`getAt on ${repr(l)}`);
    },
    setat: (ctx, [l, i, v]) => {
      const n = toNumber(i);
      if (l instanceof LList) { while (l.items.length < n - 1) l.items.push(0); l.items[n - 1] = v; return VOID; }
      if (l instanceof LPropList) { l.vals[n - 1] = v; return VOID; }
      if (l instanceof LPoint) { l[["x", "y"][n - 1]] = v; return VOID; }
      if (l instanceof LRect) { l[["l", "t", "r", "b"][n - 1]] = v; return VOID; }
      throw new LingoError(`setAt on ${repr(l)}`);
    },
    append: (ctx, [l, v]) => { if (l instanceof LList) l.items.push(v); return VOID; },
    add: (ctx, [l, v]) => { if (l instanceof LList) l.items.push(v); return VOID; },
    addat: (ctx, [l, i, v]) => { if (l instanceof LList) l.items.splice(toNumber(i) - 1, 0, v); return VOID; },
    deleteat: (ctx, [l, i]) => {
      if (l instanceof LList) l.items.splice(toNumber(i) - 1, 1);
      else if (l instanceof LPropList) { l.keys.splice(toNumber(i) - 1, 1); l.vals.splice(toNumber(i) - 1, 1); }
      return VOID;
    },
    deleteone: (ctx, [l, v]) => { if (l instanceof LList) { const i = l.items.findIndex(x => equals(x, v)); if (i >= 0) l.items.splice(i, 1); } return VOID; },
    getone: (ctx, [l, v]) => {
      if (l instanceof LList) return l.items.findIndex(x => equals(x, v)) + 1;
      if (l instanceof LPropList) { const i = l.vals.findIndex(x => equals(x, v)); return i >= 0 ? l.keys[i] : 0; }
      return 0;
    },
    getpos: (ctx, [l, v]) => l instanceof LList ? l.items.findIndex(x => equals(x, v)) + 1 : l instanceof LPropList ? l.vals.findIndex(x => equals(x, v)) + 1 : 0,
    getlast: (ctx, [l]) => l instanceof LList ? l.items[l.items.length - 1] : l instanceof LPropList ? l.vals[l.vals.length - 1] : VOID,
    addprop: (ctx, [l, k, v]) => { if (l instanceof LPropList) { l.keys.push(k); l.vals.push(v); } return VOID; },
    getaprop: (ctx, [l, k]) => {
      if (l instanceof LPropList) { const i = l.index(k); return i >= 0 ? l.vals[i] : VOID; }
      if (l instanceof LList) return l.items[toNumber(k) - 1];
      if (l instanceof Instance) return l.get(toStr(k));
      return VOID;
    },
    getprop: (ctx, [l, k]) => fns.getaprop(ctx, [l, k]),
    setaprop: (ctx, [l, k, v]) => {
      if (l instanceof LPropList) { const i = l.index(k); if (i >= 0) l.vals[i] = v; else { l.keys.push(k); l.vals.push(v); } }
      else if (l instanceof Instance) l.set(toStr(k), v);
      return VOID;
    },
    setprop: (ctx, [l, k, v]) => fns.setaprop(ctx, [l, k, v]),
    deleteprop: (ctx, [l, k]) => { if (l instanceof LPropList) { const i = l.index(k); if (i >= 0) { l.keys.splice(i, 1); l.vals.splice(i, 1); } } return VOID; },
    getpropat: (ctx, [l, i]) => l instanceof LPropList ? l.keys[toNumber(i) - 1] : VOID,
    findpos: (ctx, [l, k]) => l instanceof LPropList ? l.index(k) + 1 || VOID : VOID,
    duplicate: (ctx, [v]) => duplicate(v),
    max: (ctx, a) => { const xs = a.length === 1 && a[0] instanceof LList ? a[0].items : a; return xs.reduce((m, x) => (m === VOID || compare(x, m) > 0 ? x : m), VOID); },
    min: (ctx, a) => { const xs = a.length === 1 && a[0] instanceof LList ? a[0].items : a; return xs.reduce((m, x) => (m === VOID || compare(x, m) < 0 ? x : m), VOID); },
    sort: (ctx, [l]) => { if (l instanceof LList) l.items.sort(compare); return VOID; },
    point: (ctx, [x, y]) => new LPoint(x, y),
    rect: (ctx, a) => a[0] instanceof LPoint ? new LRect(a[0].x, a[0].y, a[1].x, a[1].y) : new LRect(a[0], a[1], a[2], a[3]),
    inside: (ctx, [p, r]) => bool(p.x >= r.l && p.x < r.r && p.y >= r.t && p.y < r.b),

    // ---- types / conversion
    integer: (ctx, [v]) => {
      if (v instanceof LFloat) return Math.round(v.v);
      if (typeof v === "number") return v;
      if (typeof v === "string") { const n = numberFromString(v); return n === VOID ? VOID : Math.round(num(n)); }
      return VOID;
    },
    float: (ctx, [v]) => new LFloat(toNumber(v)),
    string: (ctx, [v]) => toStr(v),
    symbol: (ctx, [v]) => Sym.get(toStr(v)),
    value: (ctx, [v]) => (typeof v === "string" ? parseValue(v, n => L.vm.lookupVar(ctx.frame, n)) : v),
    voidp: (ctx, [v]) => bool(v === VOID),
    objectp: (ctx, [v]) => bool(v instanceof LList || v instanceof LPropList || v instanceof Instance || v instanceof XtraRef || v instanceof FileIO),
    integerp: (ctx, [v]) => bool(typeof v === "number"),
    floatp: (ctx, [v]) => bool(v instanceof LFloat),
    stringp: (ctx, [v]) => bool(typeof v === "string"),
    symbolp: (ctx, [v]) => bool(v instanceof Sym),
    listp: (ctx, [v]) => bool(v instanceof LList || v instanceof LPropList),
    ilk: (ctx, [v]) => Sym.get(v instanceof LList ? "list" : v instanceof LPropList ? "propList" : typeof v === "number" ? "integer" : v instanceof LFloat ? "float" : typeof v === "string" ? "string" : v instanceof Sym ? "symbol" : v === VOID ? "void" : "object"),
    void: () => VOID,
    nothing: () => VOID,
    // Lingo character constants compiled as calls
    space: () => " ",
    quote: () => '"',
    tab: () => "\t",
    enter: () => "\x03",
    backspace: () => "\b",
    empty: () => "",
    abs: (ctx, [v]) => v instanceof LFloat ? new LFloat(Math.abs(v.v)) : Math.abs(toNumber(v)),
    sqrt: (ctx, [v]) => new LFloat(Math.sqrt(num(v))),
    random: (ctx, [n]) => 1 + Math.floor(Math.random() * Math.max(1, toNumber(n))),
    sin: (ctx, [v]) => new LFloat(Math.sin(num(v))),
    cos: (ctx, [v]) => new LFloat(Math.cos(num(v))),
    power: (ctx, [a, b]) => new LFloat(Math.pow(num(a), num(b))),

    // ---- strings
    length: (ctx, [s]) => toStr(s).length,
    chars: (ctx, [s, a, b]) => toStr(s).slice(toNumber(a) - 1, toNumber(b)),
    numtochar: (ctx, [n]) => String.fromCharCode(toNumber(n)),
    chartonum: (ctx, [s]) => (toStr(s).length ? toStr(s).charCodeAt(0) : 0),
    offset: (ctx, [a, b]) => toStr(b).toLowerCase().indexOf(toStr(a).toLowerCase()) + 1,
    contains: (ctx, [a, b]) => bool(toStr(a).toLowerCase().includes(toStr(b).toLowerCase())),

    // ---- references
    member: (ctx, [id, lib]) => L.memberRef(ch(ctx), id, lib),
    field: (ctx, [id, lib]) => L.memberRef(ch(ctx), id, lib),
    sprite: (ctx, [n]) => new SpriteRef(toNumber(n)),
    castlib: (ctx, [id]) => new CastLibRef(L.castLibNum(ch(ctx), id) || toNumber(id)),
    window: (ctx, [name]) => new WindowRef(toStr(name)),
    script: (ctx, [id, lib]) => {
      const ref = L.memberRef(ch(ctx), id, lib);
      const m = L.memberData(ch(ctx), ref);
      const s = m ? L.vm.scriptOf(m) : null;
      return s ? new ScriptRef(s) : VOID;
    },
    xtra: (ctx, [name]) => new XtraRef(toStr(name)),

    // ---- objects
    new: (ctx, [what, ...args]) => {
      if (what instanceof XtraRef) {
        const n = what.name.toLowerCase();
        if (n === "fileio") return new FileIO();
        return new XtraRef(what.name); // MUI etc.: inert instance
      }
      if (what instanceof ScriptRef) {
        const inst = new Instance(what.script);
        const h = what.script.handler("new");
        if (!h) return inst;
        return { callLingo: { h, args: [inst, ...args], me: inst, then: r => (r === VOID ? inst : r) } };
      }
      return VOID;
    },
    call: (ctx, [handler, target, ...args]) => {
      const targets = target instanceof LList ? target.items : [target];
      const name = handler instanceof Sym ? handler.name : toStr(handler);
      // shortcut: calls the handler on the first target only when several are given
      for (const t of targets) {
        if (t instanceof Instance) { const h = L.vm.findMethod(t, name); if (h) return { callLingo: { h, args: [t, ...args], me: t } }; }
        if (t instanceof ScriptRef) { const h = t.script.handler(name); if (h) return { callLingo: { h, args: [t, ...args], me: null } }; }
      }
      return VOID;
    },
    callancestor: (ctx, [handler, target, ...args]) => {
      const name = handler instanceof Sym ? handler.name : toStr(handler);
      const anc = target instanceof Instance ? target.props.get("ancestor") : null;
      if (anc instanceof Instance) { const h = L.vm.findMethod(anc, name); if (h) return { callLingo: { h, args: [target, ...args], me: target } }; }
      return VOID;
    },
    sendsprite: (ctx, [n, handler, ...args]) => {
      const name = handler instanceof Sym ? handler.name : toStr(handler);
      for (const inst of ch(ctx).behaviorInstances(L.spriteNum(n))) {
        const h = L.vm.findMethod(inst, name);
        if (h) return { callLingo: { h, args: [inst, ...args], me: inst } };
      }
      return VOID;
    },
    sendallsprites: (ctx, [handler, ...args]) => {
      const name = handler instanceof Sym ? handler.name : toStr(handler);
      ch(ctx).sendAllSprites(name, args);
      return VOID;
    },

    // ---- navigation / playback
    go: (ctx, [frame, movie]) => { ch(ctx).goLingo(frame, movie); return VOID; },
    play: (ctx, [frame, movie]) => { ch(ctx).goLingo(frame, movie); return VOID; },
    label: (ctx, [name]) => ch(ctx).movie.labelFrame(toStr(name)) || 0,
    marker: (ctx, [n]) => ch(ctx).marker(toNumber(n)),
    updatestage: ctx => ({ suspend: resume => ch(ctx).updateStage(() => resume(VOID)) }),
    delay: (ctx, [ticks]) => { ch(ctx).delayTicks(toNumber(ticks)); return VOID; },
    puppettempo: (ctx, [fps]) => { ch(ctx).fps = toNumber(fps) || ch(ctx).fps; return VOID; },
    puppetsprite: (ctx, [n, on]) => { ch(ctx).puppetSprite(L.spriteNum(n), truthy(on)); return VOID; },
    puppettransition: () => VOID,
    puppetpalette: () => VOID,
    starttimer: ctx => { ch(ctx).root.timerStart = performance.now(); return VOID; },
    cursor: (ctx, [c]) => { ch(ctx).setCursor(c); return VOID; },
    rollover: (ctx, [n]) => {
      const p = ch(ctx);
      return n === VOID ? p.spriteAt(p.input.x, p.input.y) || 0 : bool(p.spriteAt(p.input.x, p.input.y, L.spriteNum(n)));
    },
    beep: ctx => { ch(ctx).sound.beep(); return VOID; },
    put: (ctx, a) => { console.log("put:", a.map(repr).join(" ")); return VOID; },
    alert: (ctx, [msg]) => ({ suspend: resume => ch(ctx).ui.alert(toStr(msg)).then(() => resume(VOID)) }),
    quit: ctx => { ch(ctx).root.quit(); return VOID; },
    halt: ctx => { ch(ctx).root.quit(); return VOID; },
    restart: ctx => { ch(ctx).root.quit(); return VOID; },
    shutdown: ctx => { ch(ctx).root.quit(); return VOID; },
    gotonetpage: (ctx, [url]) => { ch(ctx).root.openURL(toStr(url)); return VOID; },
    getnettext: () => VOID,
    preloadmember: () => VOID,
    preload: () => VOID,
    unload: () => VOID,
    unloadmember: () => VOID,
    pause: ctx => { ch(ctx).paused = true; return VOID; },
    continue: ctx => { ch(ctx).paused = false; return VOID; },
    clearglobals: () => { L.vm.globals.clear(); return VOID; },
    showglobals: () => VOID,

    // ---- sound
    puppetsound: (ctx, args) => {
      const p = ch(ctx);
      let chn = 1, m = args[0];
      if (args.length >= 2) { chn = toNumber(args[0]); m = args[1]; }
      if (m === VOID || m === 0 || (typeof m === "number" && args.length === 1 && m === 0)) { p.sound.release(chn); return VOID; }
      const ref = L.memberRef(p, m);
      const md = L.memberData(p, ref);
      if (md && md.type === "sound") p.sound.play(chn, md, { puppet: true });
      return VOID;
    },
    sound: (ctx, [cmd, chn, arg]) => {
      const p = ch(ctx), c = cmd instanceof Sym ? cmd.name.toLowerCase() : toStr(cmd).toLowerCase(), n = toNumber(chn);
      if (c === "fadeout") p.sound.fade(n, 0, toNumber(arg) || 60);
      else if (c === "fadein") p.sound.fade(n, 1, toNumber(arg) || 60);
      else if (c === "stop") p.sound.stop(n);
      else if (c === "playfile") p.sound.playFile(n, toStr(arg));
      else if (c === "close") p.sound.stop(n);
      return VOID;
    },
    soundbusy: (ctx, [n]) => bool(ch(ctx).sound.busy(toNumber(n))),

    // ---- keyboard (keypoll xtra): Windows virtual-key codes
    bgonekey: (ctx, [code]) => bool(ch(ctx).input.keysDown.has(toNumber(code))),
    bgallkeys: ctx => new LList([...ch(ctx).input.keysDown]),

    // ---- windows (MIAW)
    open: (ctx, [w]) => { if (w instanceof WindowRef) ch(ctx).windows.open(w.name); return VOID; },
    close: (ctx, [w]) => { if (w instanceof WindowRef) ch(ctx).windows.close(w.name); return VOID; },
    forget: (ctx, [w]) => { if (w instanceof WindowRef) ch(ctx).windows.forget(w.name); return VOID; },
    movetofront: () => VOID,
    movetoback: () => VOID,

    // ---- files (FileIO xtra + FileXtra) on browser storage
    getosdirectory: () => "C:\\WINDOWS",
    openfile: (ctx, [fo, path, mode]) => {
      if (!(fo instanceof FileIO)) return VOID;
      fo.name = toStr(path); fo.mode = toNumber(mode); fo.pos = 0;
      const d = storeGet(fileKey(path));
      if (d === null) { fo.err = -37; fo.data = null; } else { fo.err = 0; fo.data = d; }
      return VOID;
    },
    createfile: (ctx, [fo, path]) => {
      if (!(fo instanceof FileIO)) return VOID;
      fo.name = toStr(path); fo.data = ""; fo.pos = 0; fo.err = storeSet(fileKey(path), "") ? 0 : -1;
      return VOID;
    },
    readfile: (ctx, [fo]) => { if (!(fo instanceof FileIO) || fo.data === null) return VOID; const r = fo.data.slice(fo.pos); fo.pos = fo.data.length; return r; },
    readline: (ctx, [fo]) => {
      if (!(fo instanceof FileIO) || fo.data === null) return VOID;
      const i = fo.data.indexOf("\r", fo.pos), end = i < 0 ? fo.data.length : i + 1;
      const r = fo.data.slice(fo.pos, end); fo.pos = end; return r;
    },
    readchar: (ctx, [fo]) => { if (!(fo instanceof FileIO) || fo.data === null || fo.pos >= fo.data.length) return VOID; return fo.data[fo.pos++]; },
    writestring: (ctx, [fo, s]) => {
      if (!(fo instanceof FileIO) || fo.data === null) return VOID;
      fo.data = fo.data.slice(0, fo.pos) + toStr(s) + fo.data.slice(fo.pos + toStr(s).length);
      fo.pos += toStr(s).length;
      storeSet(fileKey(fo.name), fo.data);
      return VOID;
    },
    writechar: (ctx, [fo, c]) => fns.writestring(ctx, [fo, toStr(c).slice(0, 1)]),
    closefile: (ctx, [fo]) => { if (fo instanceof FileIO) { fo.data = null; } return VOID; },
    getlength: (ctx, [fo]) => (fo instanceof FileIO && fo.data !== null ? fo.data.length : 0),
    getposition: (ctx, [fo]) => (fo instanceof FileIO ? fo.pos : 0),
    setposition: (ctx, [fo, n]) => { if (fo instanceof FileIO) fo.pos = toNumber(n); return VOID; },
    status: (ctx, [fo]) => (fo instanceof FileIO ? fo.err : 0),
    error: (ctx, [fo, code]) => (toNumber(code) === 0 ? "OK" : "File not found"),
    filename: (ctx, [fo]) => (fo instanceof FileIO ? fo.name : ""),
    // FileIO delete removes the *currently open* file; after closeFile it only disposes the object
    delete: (ctx, [fo]) => { if (fo instanceof FileIO && fo.data !== null) { storeDel(fileKey(fo.name)); fo.data = null; } return VOID; },
    // FileXtra returns Mac-style error codes: 0 = noErr (the file exists / was deleted), -43 = fnfErr.
    // The game opens its load window when FileExists(...) = 0, which only makes sense with this reading.
    fileexists: (ctx, [path]) => (storeGet(fileKey(path)) !== null ? 0 : -43),
    deletefile: (ctx, [path]) => { const had = storeGet(fileKey(path)) !== null; storeDel(fileKey(path)); return had ? 0 : -43; },
    displayopen: () => "",
    displaysave: () => "",
    setfiltermask: () => VOID,
    setfinderinfo: () => VOID,

    // ---- network (XtraNet / NetLingo): offline build, report failure
    xnetinit: () => 0,
    xnetshutdown: () => 0,
    xnetsetconnectionmsg: () => 0,
    xnetidle: () => 0,
    xnetcancel: () => 0,
    xnetputfile: () => -1,
    xneterror: () => -1,
    netdone: () => 1,
    neterror: () => "OK",
    nettextresult: () => "",
  };
  return fns;
}

export { FileIO };
