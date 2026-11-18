// Lingo bytecode virtual machine (Director 5/6 bytecode, as extracted by tools/extract.py).
// The call stack is explicit so a running handler can be suspended (updateStage, alert, long loops)
// and resumed later without blocking the browser — Director games rely on such loops.
import {
  VOID, LFloat, Sym, LList, LPropList, Instance, ScriptRef, WindowRef, LingoError,
  truthy, bool, toStr, equals, compare, arith, negate, numberFromString, toNumber,
} from "./types.js";
import { Lib } from "./lib.js";

const OPS = {
  0x01: "ret", 0x02: "retfactory", 0x03: "pushzero", 0x04: "mul", 0x05: "add", 0x06: "sub", 0x07: "div", 0x08: "mod",
  0x09: "inv", 0x0a: "joinstr", 0x0b: "joinpadstr", 0x0c: "lt", 0x0d: "lteq", 0x0e: "nteq", 0x0f: "eq", 0x10: "gt",
  0x11: "gteq", 0x12: "and", 0x13: "or", 0x14: "not", 0x15: "containsstr", 0x16: "contains0str", 0x17: "getchunk",
  0x18: "hilitechunk", 0x19: "ontospr", 0x1a: "intospr", 0x1b: "getfield", 0x1c: "starttell", 0x1d: "endtell",
  0x1e: "pushlist", 0x1f: "pushproplist", 0x21: "swap",
  0x41: "pushint8", 0x42: "pusharglistnoret", 0x43: "pusharglist", 0x44: "pushcons", 0x45: "pushsymb", 0x46: "pushvarref",
  0x48: "getglobal2", 0x49: "getglobal", 0x4a: "getprop", 0x4b: "getparam", 0x4c: "getlocal", 0x4e: "setglobal2",
  0x4f: "setglobal", 0x50: "setprop", 0x51: "setparam", 0x52: "setlocal", 0x53: "jmp", 0x54: "endrepeat", 0x55: "jmpifz",
  0x56: "localcall", 0x57: "extcall", 0x58: "objcallv4", 0x59: "put", 0x5a: "putchunk", 0x5b: "deletechunk", 0x5c: "get",
  0x5d: "set", 0x5f: "getmovieprop", 0x60: "setmovieprop", 0x61: "getobjprop", 0x62: "setobjprop", 0x63: "tellcall",
  0x64: "peek", 0x65: "pop", 0x66: "thebuiltin", 0x67: "objcall", 0x6d: "pushchunkvarref", 0x6e: "pushint16",
  0x6f: "pushint32", 0x70: "getchainedprop", 0x71: "pushfloat32", 0x72: "gettoplevelprop", 0x73: "newobj",
};
const MULT = 8; // D5/D6: arg/local/literal operands are index * 8
const SIGNED = new Set([0x41, 0x6e, 0x6f, 0x64]);

function decode(b64) {
  const bin = atob(b64);
  const code = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) code[i] = bin.charCodeAt(i);
  const ins = [];
  const at = new Map();
  let i = 0;
  while (i < code.length) {
    const pos = i;
    const op = code[i++];
    let base = op, arg = 0;
    if (op >= 0x40) {
      base = 0x40 | (op & 0x3f);
      const size = op < 0x80 ? 1 : op < 0xc0 ? 2 : 4;
      for (let k = 0; k < size; k++) arg = arg * 256 + code[i + k];
      if (SIGNED.has(base) && arg >= 2 ** (size * 8 - 1)) arg -= 2 ** (size * 8);
      i += size;
    }
    at.set(pos, ins.length);
    ins.push({ op: OPS[base] || `op_${base.toString(16)}`, arg, pos });
  }
  return { ins, at };
}

/** Name of a variable pushed by pushvarref / pushsymb for put/objcallv4. */
class VarName { constructor(name) { this.name = name; } }
/** Arg list marker: noret lists come from statement calls (result discarded). */
class ArgList { constructor(items, noret) { this.items = items; this.noret = noret; } }

/** A compiled script member. */
export class Script {
  constructor(member, names, movieName) {
    const s = member.script;
    this.member = member;
    this.name = member.name || `${member.num}`;
    this.type = member.type === "script" ? member.scriptType : "member";
    this.names = names;
    this.literals = s.literals.map(([k, v]) => (k === "float" ? new LFloat(v) : v));
    this.properties = s.properties;
    this.globalsDecl = s.globals;
    this.statics = new Map(); // properties of movie scripts
    this.movieName = movieName;
    this.handlers = new Map();
    this.handlerList = s.handlers.map(h => {
      const d = decode(h.code);
      const hd = { name: h.name, args: h.args, locals: h.locals, ins: d.ins, at: d.at, script: this };
      this.handlers.set(h.name.toLowerCase(), hd);
      return hd;
    });
  }
  handler(name) { return this.handlers.get(String(name).toLowerCase()) || null; }
}

class Frame {
  constructor(h, args, me, player, wantResult) {
    this.h = h;
    this.script = h.script;
    this.pc = 0;
    this.stack = [];
    this.args = args;
    this.locals = new Array(h.locals.length).fill(VOID);
    this.me = me;
    this.basePlayer = player;
    this.wantResult = wantResult;
    this.tells = [];
    this.then = null;
  }
  /** Inside `tell window ...` every command addresses that window's movie. */
  get player() { return this.tells.length ? this.tells[this.tells.length - 1] : this.basePlayer; }
}

export const SUSPEND = Symbol("suspend");

class Task {
  constructor(player, calls, onDone) {
    this.player = player;
    this.calls = calls; // [{ h, args, me, group }]
    this.frames = [];
    this.onDone = onDone;
    this.handledGroups = new Set();
    this.passed = false;
    this.stopped = false;
    this.handled = false;
    this.lastGroup = null;
  }
}

export class VM {
  constructor() {
    this.globals = new Map();
    this.lib = new Lib(this);
    this.current = null; // task being executed
    this.queue = [];
    this.errors = [];
    this.onError = null;
  }

  get busy() { return !!this.current; }

  /** Scripts of a movie (cached on members). */
  scriptOf(member) {
    if (!member || !member.script) return null;
    if (!member._script) member._script = new Script(member, libNames(member), member.cast.base);
    return member._script;
  }

  /**
   * Run event handlers. groups: [[{script, me}]] in message-hierarchy order. In each group every
   * script that has the handler runs; the message stops after a group that handled it unless `pass`.
   * Resolves to true if any handler ran. Calls made while another task is suspended are queued.
   */
  dispatch(player, groups, event, args = [], opts = {}) {
    return new Promise(resolve => {
      const calls = [];
      groups.forEach((g, gi) => {
        for (const { script, me, spriteNum } of g) {
          const h = script && script.handler(event);
          if (h) calls.push({ h, args: me ? [me, ...args] : args.slice(), me: me || null, group: gi, spriteNum });
        }
      });
      if (!calls.length) return resolve(opts.detail ? { handled: false, passed: false } : false);
      const task = new Task(player, calls, () => resolve(opts.detail ? { handled: task.handled, passed: task.passed } : task.handled));
      task.spriteNum = opts.spriteNum || 0;
      task.independent = !!opts.independent;
      this.queue.push(task);
      this.pump();
    });
  }

  /** Call one handler and get its result. */
  callHandler(player, h, args, me = null) {
    return new Promise(resolve => {
      const task = new Task(player, [{ h, args, me, group: 0 }], () => resolve(task.result));
      this.queue.push(task);
      this.pump();
    });
  }

  pump() {
    if (this.current || !this.queue.length) return;
    this.current = this.queue.shift();
    this.run(this.current);
  }

  finish(task) {
    this.current = null;
    task.onDone(task.handled);
    this.pump();
  }

  nextCall(task) {
    while (task.calls.length) {
      const c = task.calls.shift();
      // a group that handled the message (without pass) blocks later groups
      if (!task.independent && task.lastGroup !== null && c.group !== task.lastGroup && task.handled && !task.passed) return false;
      if (task.stopped) return false;
      if (c.group !== task.lastGroup) { task.passed = false; task.lastGroup = c.group; }
      task.handled = true;
      if (c.spriteNum !== undefined) task.spriteNum = c.spriteNum;
      if (this.trace) this.trace.push(`${c.h.name}@${task.spriteNum}:${c.h.script.name}`);
      task.frames.push(new Frame(c.h, c.args, c.me, task.player, true));
      return true;
    }
    return false;
  }

  run(task) {
    const t0 = performance.now();
    let steps = 0;
    try {
      for (;;) {
        let f = task.frames[task.frames.length - 1];
        if (!f) {
          if (!this.nextCall(task)) return this.finish(task);
          continue;
        }
        if (f.pc >= f.h.ins.length) { this.ret(task, VOID); continue; }
        const r = this.step(task, f);
        if (r === SUSPEND) return; // resumed by whoever suspended
        // long-running loop: yield by time, or by work done (the clock can stand still, e.g. virtual time)
        if (r === "backjump" && (++steps > 20000 || performance.now() - t0 > 30)) {
          // long-running loop: give the browser a turn, then continue
          setTimeout(() => this.run(task), 0);
          return;
        }
      }
    } catch (e) {
      this.report(task, e);
      task.frames.length = 0;
      task.calls.length = 0;
      this.finish(task);
    }
  }

  report(task, e) {
    const f = task.frames[task.frames.length - 1];
    const where = f ? `${f.h.name} in script "${f.script.name}" (${f.script.movieName}) @${f.h.ins[Math.max(0, f.pc - 1)]?.pos}` : "?";
    const msg = `Lingo: ${e.message} — ${where}`;
    console.warn(msg, e instanceof LingoError ? "" : e);
    this.errors.push(msg);
    if (this.onError) this.onError(msg);
  }

  /** Suspend the current task; call the returned resume(value) to continue (value pushed if wanted). */
  suspend(task, f, wantValue) {
    return value => {
      if (wantValue) f.stack.push(value);
      this.run(task);
    };
  }

  ret(task, value) {
    const f = task.frames.pop();
    if (f.then) value = f.then(value);
    const caller = task.frames[task.frames.length - 1];
    if (caller) { if (f.wantResult) caller.stack.push(value); }
    else task.result = value;
  }

  pushCall(task, h, args, me, wantResult, player) {
    const fr = new Frame(h, args, me, player || task.player, wantResult);
    task.frames.push(fr);
    return fr;
  }

  // ------------------------------------------------------------ variables
  getProp(f, name) {
    if (f.me instanceof Instance) return f.me.get(name);
    return f.script.statics.has(name.toLowerCase()) ? f.script.statics.get(name.toLowerCase()) : VOID;
  }
  setProp(f, name, v) {
    if (f.me instanceof Instance) f.me.set(name, v);
    else f.script.statics.set(name.toLowerCase(), v);
  }
  getGlobal(name) { return this.globals.get(name.toLowerCase()); }
  setGlobal(name, v) { this.globals.set(name.toLowerCase(), v); }

  /** Resolve a variable by name the way objcallv4 / `value` need it. */
  lookupVar(f, name) {
    const k = name.toLowerCase();
    const ai = f.h.args.findIndex(a => a.toLowerCase() === k);
    if (ai >= 0) return f.args[ai];
    const li = f.h.locals.findIndex(a => a.toLowerCase() === k);
    if (li >= 0) return f.locals[li];
    if (f.me instanceof Instance && f.me.has(k)) return f.me.get(name);
    return this.getGlobal(name);
  }

  /** Read a put/delete target: returns {get(), set(v)} */
  target(f, varType) {
    const st = f.stack;
    if (varType === 6) {
      const castLib = st.pop();
      const id = st.pop();
      const lib = this.lib;
      return { get: () => lib.fieldText(f, id, castLib), set: v => lib.setFieldText(f, id, castLib, v) };
    }
    const id = st.pop();
    switch (varType) {
      case 1: case 2: { const n = id.name ?? toStr(id); return { get: () => this.getGlobal(n), set: v => this.setGlobal(n, v) }; }
      case 3: { const n = id.name ?? toStr(id); return { get: () => this.getProp(f, n), set: v => this.setProp(f, n, v) }; }
      case 4: { const i = toNumber(id) / MULT; return { get: () => f.args[i], set: v => { f.args[i] = v; } }; }
      case 5: { const i = toNumber(id) / MULT; return { get: () => f.locals[i], set: v => { f.locals[i] = v; } }; }
      default: throw new LingoError(`bad var type ${varType}`);
    }
  }

  // ------------------------------------------------------------ calls
  /** Global call by name (extcall/tellcall). Returns value, SUSPEND, or {frame} when a Lingo frame was pushed. */
  callGlobal(task, f, name, args, wantResult, player) {
    const lname = name.toLowerCase();
    const ctx = { task, frame: f, player: player || f.player, wantResult };
    // special forms handled by the VM itself
    if (lname === "return") { this.ret(task, args[0]); return { returned: true }; }
    if (lname === "pass") { task.passed = true; return VOID; }
    if (lname === "stopevent") { task.stopped = true; return VOID; }
    // method of a script instance passed as first argument
    if (args[0] instanceof Instance) {
      const h = this.findMethod(args[0], lname);
      if (h) { this.pushCall(task, h, args, args[0], wantResult, ctx.player); return { pushed: true }; }
    }
    // movie script handlers
    const h = this.movieHandler(ctx.player, lname);
    if (h) { this.pushCall(task, h, args, null, wantResult, ctx.player); return { pushed: true }; }
    const fn = this.lib.fns[lname];
    if (fn) return fn.call(this.lib, ctx, args);
    if (!this.warned) this.warned = new Set();
    if (!this.warned.has(lname)) {
      this.warned.add(lname);
      console.warn(`Lingo: handler "${name}" not defined`);
      if (this.onError) this.onError(`undefined handler "${name}" (${f.script.movieName})`);
    }
    return VOID;
  }

  findMethod(inst, lname) {
    for (let o = inst; o instanceof Instance; o = o.props.get("ancestor")) {
      const h = o.script.handler(lname);
      if (h) return h;
    }
    return null;
  }

  movieHandler(player, lname) {
    const ms = player && player.movieScripts ? player.movieScripts() : [];
    for (const s of ms) { const h = s.handler(lname); if (h) return h; }
    return null;
  }

  // ------------------------------------------------------------ interpreter
  step(task, f) {
    const { op, arg } = f.h.ins[f.pc++];
    const st = f.stack;
    const pop = () => st.pop();
    switch (op) {
      case "ret": case "retfactory": this.ret(task, VOID); return;
      case "pushzero": st.push(0); return;
      case "add": { const b = pop(), a = pop(); st.push(arith("+", a, b)); return; }
      case "sub": { const b = pop(), a = pop(); st.push(arith("-", a, b)); return; }
      case "mul": { const b = pop(), a = pop(); st.push(arith("*", a, b)); return; }
      case "div": { const b = pop(), a = pop(); st.push(arith("/", a, b)); return; }
      case "mod": { const b = pop(), a = pop(); st.push(arith("mod", a, b)); return; }
      case "inv": st.push(negate(pop())); return;
      case "joinstr": { const b = pop(), a = pop(); st.push(toStr(a) + toStr(b)); return; }
      case "joinpadstr": { const b = pop(), a = pop(); st.push(toStr(a) + " " + toStr(b)); return; }
      case "lt": { const b = pop(), a = pop(); st.push(bool(compare(a, b) < 0)); return; }
      case "lteq": { const b = pop(), a = pop(); st.push(bool(compare(a, b) <= 0)); return; }
      case "gt": { const b = pop(), a = pop(); st.push(bool(compare(a, b) > 0)); return; }
      case "gteq": { const b = pop(), a = pop(); st.push(bool(compare(a, b) >= 0)); return; }
      case "eq": { const b = pop(), a = pop(); st.push(bool(equals(a, b))); return; }
      case "nteq": { const b = pop(), a = pop(); st.push(bool(!equals(a, b))); return; }
      case "and": { const b = pop(), a = pop(); st.push(bool(truthy(a) && truthy(b))); return; }
      case "or": { const b = pop(), a = pop(); st.push(bool(truthy(a) || truthy(b))); return; }
      case "not": st.push(bool(!truthy(pop()))); return;
      case "containsstr": { const b = pop(), a = pop(); st.push(bool(toStr(a).toLowerCase().includes(toStr(b).toLowerCase()))); return; }
      case "contains0str": { const b = pop(), a = pop(); st.push(bool(toStr(a).toLowerCase().startsWith(toStr(b).toLowerCase()))); return; }
      case "getchunk": { const s = pop(); st.push(this.lib.chunkGet(toStr(s), this.lib.readChunkSpec(st))); return; }
      case "hilitechunk": { pop(); pop(); this.lib.readChunkSpec(st); return; } // text selection highlight: no-op
      case "ontospr": { const b = pop(), a = pop(); st.push(bool(this.lib.spritesIntersect(f, a, b))); return; }
      case "intospr": { const b = pop(), a = pop(); st.push(bool(this.lib.spriteWithin(f, a, b))); return; }
      case "getfield": { const castLib = pop(), id = pop(); st.push(this.lib.fieldText(f, id, castLib)); return; }
      case "starttell": { const w = pop(); f.tells.push(this.lib.tellTarget(f, w)); return; }
      case "endtell": f.tells.pop(); return;
      case "pushlist": st.push(new LList(pop().items)); return;
      case "pushproplist": {
        const items = pop().items, pl = new LPropList();
        for (let i = 0; i + 1 < items.length; i += 2) { pl.keys.push(items[i]); pl.vals.push(items[i + 1]); }
        st.push(pl);
        return;
      }
      case "swap": { const b = pop(), a = pop(); st.push(b, a); return; }
      case "pushint8": case "pushint16": case "pushint32": st.push(arg); return;
      case "pushfloat32": { const dv = new DataView(new ArrayBuffer(4)); dv.setUint32(0, arg >>> 0); st.push(new LFloat(dv.getFloat32(0))); return; }
      case "pusharglist": case "pusharglistnoret": {
        const items = st.splice(st.length - arg, arg);
        st.push(new ArgList(items, op === "pusharglistnoret"));
        return;
      }
      case "pushcons": st.push(f.script.literals[arg / MULT]); return;
      case "pushsymb": st.push(Sym.get(f.script.names[arg])); return;
      case "pushvarref": st.push(new VarName(f.script.names[arg])); return;
      case "getglobal": case "getglobal2": case "gettoplevelprop": st.push(this.getGlobal(f.script.names[arg])); return;
      case "setglobal": case "setglobal2": this.setGlobal(f.script.names[arg], pop()); return;
      case "getprop": st.push(this.getProp(f, f.script.names[arg])); return;
      case "setprop": this.setProp(f, f.script.names[arg], pop()); return;
      case "getparam": st.push(f.args[arg / MULT]); return;
      case "setparam": f.args[arg / MULT] = pop(); return;
      case "getlocal": st.push(f.locals[arg / MULT]); return;
      case "setlocal": f.locals[arg / MULT] = pop(); return;
      case "jmp": f.pc = f.h.at.get(f.h.ins[f.pc - 1].pos + arg); return;
      case "endrepeat": f.pc = f.h.at.get(f.h.ins[f.pc - 1].pos - arg); return "backjump";
      case "jmpifz": { const c = pop(); if (!truthy(c)) f.pc = f.h.at.get(f.h.ins[f.pc - 1].pos + arg); return; }
      case "localcall": {
        const al = pop();
        const h = f.script.handlerList[arg];
        this.pushCall(task, h, al.items, f.me, !al.noret, f.player);
        return;
      }
      case "extcall": case "tellcall": {
        const al = pop();
        const player = op === "tellcall" || f.tells.length ? f.tells[f.tells.length - 1] || f.player : f.player;
        const r = this.callGlobal(task, f, f.script.names[arg], al.items, !al.noret, player);
        return this.afterBuiltin(task, f, r, !al.noret);
      }
      case "objcallv4": {
        // D4-style call `name(var, ...)`: the target name was pushed as a variable reference and the first
        // argument is a symbol naming a variable whose value must be passed.
        const id = pop();
        const al = pop();
        const name = id instanceof VarName ? id.name : toStr(id);
        const items = al.items.slice();
        if (items[0] instanceof Sym) items[0] = this.lookupVar(f, items[0].name);
        const objVal = this.lookupVar(f, name);
        if (objVal instanceof Instance && items[0] !== VOID) {
          const h = this.findMethod(objVal, items[0] instanceof Sym ? items[0].name : toStr(items[0]));
          if (h) { this.pushCall(task, h, [objVal, ...items.slice(1)], objVal, !al.noret, f.player); return; }
        }
        const r = this.callGlobal(task, f, name, items, !al.noret, f.player);
        return this.afterBuiltin(task, f, r, !al.noret);
      }
      case "objcall": {
        const al = pop();
        const name = f.script.names[arg];
        const [obj, ...rest] = al.items;
        if (obj instanceof Instance) {
          const h = this.findMethod(obj, name);
          if (h) { this.pushCall(task, h, al.items, obj, !al.noret, f.player); return; }
        }
        const r = this.callGlobal(task, f, name, al.items, !al.noret, f.player);
        return this.afterBuiltin(task, f, r, !al.noret);
      }
      case "put": {
        const putType = (arg >> 4) & 15, t = this.target(f, arg & 15), v = pop();
        if (putType === 1) t.set(v);
        else if (putType === 2) t.set(toStr(t.get()) + toStr(v));
        else if (putType === 3) t.set(toStr(v) + toStr(t.get()));
        return;
      }
      case "putchunk": {
        const putType = (arg >> 4) & 15, t = this.target(f, arg & 15), spec = this.lib.readChunkSpec(st), v = pop();
        t.set(this.lib.chunkPut(toStr(t.get()), spec, toStr(v), putType));
        return;
      }
      case "deletechunk": {
        const t = this.target(f, arg), spec = this.lib.readChunkSpec(st);
        t.set(this.lib.chunkDelete(toStr(t.get()), spec));
        return;
      }
      case "pushchunkvarref": st.push(this.target(f, arg).get()); return;
      case "get": { const id = toNumber(pop()); st.push(this.lib.getV4(f, arg, id, st)); return; }
      case "set": { const id = toNumber(pop()); const v = pop(); this.lib.setV4(f, arg, id, v, st); return; }
      case "getmovieprop": st.push(this.lib.getMovieProp(f, f.script.names[arg])); return;
      case "setmovieprop": this.lib.setMovieProp(f, f.script.names[arg], pop()); return;
      case "getobjprop": case "getchainedprop": { const o = pop(); st.push(this.lib.getObjProp(f, o, f.script.names[arg])); return; }
      case "setobjprop": { const v = pop(), o = pop(); this.lib.setObjProp(f, o, f.script.names[arg], v); return; }
      case "peek": st.push(st[st.length - 1 - arg]); return;
      case "pop": st.length -= arg; return;
      case "thebuiltin": { pop(); st.push(this.lib.getMovieProp(f, f.script.names[arg])); return; }
      case "newobj": { pop(); st.push(VOID); return; }
      default: throw new LingoError(`unknown opcode ${op}`);
    }
  }

  /** Handle what a builtin/global call returned. */
  afterBuiltin(task, f, r, wantResult) {
    if (r && typeof r === "object" && (r.pushed || r.returned)) return;
    if (r && typeof r === "object" && r.suspend) {
      // builtin wants to pause the task: it calls resume(value) later
      r.suspend(value => {
        if (wantResult) f.stack.push(value);
        this.run(task);
      });
      return SUSPEND;
    }
    if (r && typeof r === "object" && r.callLingo) {
      const { h, args, me, then } = r.callLingo;
      const fr = this.pushCall(task, h, args, me, wantResult, f.player);
      fr.then = then || null;
      return;
    }
    if (wantResult) f.stack.push(r);
  }
}

function libNames(member) {
  // names table of the cast library the member belongs to (external casts: their own movie.json)
  const data = member.cast.data;
  const srcLib = member.cast.srcLib ?? member.cast.num;
  const lib = data.castLibs.find(c => c.num === srcLib) || data.castLibs[0];
  return lib.lingoNames || [];
}

export { VarName, ArgList, numberFromString };
