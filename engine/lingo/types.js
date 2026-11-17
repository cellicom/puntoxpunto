// Lingo value types and core semantics (Director 6).
// Integers are JS numbers; floats are LFloat so that 7/2 = 3 but 7.0/2 = 3.5, as in Lingo.

export const VOID = undefined;

export class LFloat {
  constructor(v) { this.v = v; }
}

export class Sym {
  static table = new Map();
  constructor(name) { this.name = name; }
  static get(name) {
    const k = String(name).toLowerCase();
    let s = Sym.table.get(k);
    if (!s) { s = new Sym(name); Sym.table.set(k, s); }
    return s;
  }
}

export class LList {
  constructor(items = []) { this.items = items; }
}

export class LPropList {
  constructor(keys = [], vals = []) { this.keys = keys; this.vals = vals; }
  index(prop) { return this.keys.findIndex(k => equals(k, prop)); }
}

export class LPoint { constructor(x, y) { this.x = x; this.y = y; } }
export class LRect { constructor(l, t, r, b) { this.l = l; this.t = t; this.r = r; this.b = b; } }

export class MemberRef { constructor(lib, num) { this.lib = lib; this.num = num; } }
export class CastLibRef { constructor(num) { this.num = num; } }
export class SpriteRef { constructor(n) { this.n = n; } }
export class WindowRef { constructor(name) { this.name = name; } }
export class XtraRef { constructor(name) { this.name = name; } }

/** A compiled script (from a script member) — `script "name"` values are these. */
export class ScriptRef { constructor(script) { this.script = script; } }

/** Instance of a parent script / behavior. */
export class Instance {
  constructor(script) {
    this.script = script;
    this.props = new Map(); // lower-case name -> value
    for (const p of script.properties) this.props.set(p.toLowerCase(), VOID);
  }
  get(name) {
    const k = name.toLowerCase();
    if (this.props.has(k)) return this.props.get(k);
    const anc = this.props.get("ancestor");
    if (anc instanceof Instance) return anc.get(name);
    return VOID;
  }
  set(name, v) {
    const k = name.toLowerCase();
    if (!this.props.has(k)) {
      const anc = this.props.get("ancestor");
      if (anc instanceof Instance && anc.has(k)) return anc.set(name, v);
    }
    this.props.set(k, v);
  }
  has(k) { return this.props.has(k) || (this.props.get("ancestor") instanceof Instance && this.props.get("ancestor").has(k)); }
}

export class LingoError extends Error {}

// ---------------------------------------------------------------- conversions
export const isNum = v => typeof v === "number" || v instanceof LFloat;
export const num = v => (v instanceof LFloat ? v.v : typeof v === "number" ? v : toNumber(v));

export function toNumber(v) {
  if (typeof v === "number") return v;
  if (v instanceof LFloat) return v.v;
  if (v === VOID || v === null) return 0;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string") {
    const t = v.trim();
    if (/^[-+]?\d+$/.test(t)) return parseInt(t, 10);
    const f = parseFloat(t);
    return isNaN(f) ? 0 : f;
  }
  return 0;
}

/** Lingo value of a numeric string: "12" -> 12, "1.5" -> LFloat; otherwise VOID. */
export function numberFromString(s) {
  const t = String(s).trim();
  if (/^[-+]?\d+$/.test(t)) return parseInt(t, 10);
  if (/^[-+]?(\d+\.\d*|\.\d+)([eE][-+]?\d+)?$/.test(t)) return new LFloat(parseFloat(t));
  return VOID;
}

export function truthy(v) {
  if (v === VOID || v === null || v === false) return false;
  if (typeof v === "number") return v !== 0;
  if (v instanceof LFloat) return v.v !== 0;
  if (typeof v === "string") return toNumber(v) !== 0;
  return true;
}

export const bool = b => (b ? 1 : 0);

export function floatStr(f, precision = 4) {
  if (!isFinite(f)) return String(f);
  return f.toFixed(precision);
}

export function toStr(v) {
  if (v === VOID || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  if (v instanceof LFloat) return floatStr(v.v);
  if (v instanceof Sym) return v.name;
  return repr(v);
}

/** Lingo literal syntax (string(list), put). */
export function repr(v) {
  if (v === VOID || v === null) return "<Void>";
  if (typeof v === "string") return `"${v}"`;
  if (typeof v === "number") return String(v);
  if (v instanceof LFloat) return floatStr(v.v);
  if (v instanceof Sym) return "#" + v.name;
  if (v instanceof LList) return "[" + v.items.map(repr).join(", ") + "]";
  if (v instanceof LPropList) return v.keys.length ? "[" + v.keys.map((k, i) => `${repr(k)}: ${repr(v.vals[i])}`).join(", ") + "]" : "[:]";
  if (v instanceof LPoint) return `point(${v.x}, ${v.y})`;
  if (v instanceof LRect) return `rect(${v.l}, ${v.t}, ${v.r}, ${v.b})`;
  if (v instanceof MemberRef) return `(member ${v.num} of castLib ${v.lib})`;
  if (v instanceof SpriteRef) return `(sprite ${v.n})`;
  if (v instanceof CastLibRef) return `(castLib ${v.num})`;
  if (v instanceof WindowRef) return `(window "${v.name}")`;
  if (v instanceof ScriptRef) return `(script "${v.script.name}")`;
  if (v instanceof Instance) return `<offspring "${v.script.name}">`;
  if (v instanceof XtraRef) return `<Xtra "${v.name}">`;
  return String(v);
}

// ---------------------------------------------------------------- comparison
export function equals(a, b) {
  if (a === b) return true;
  if (a === VOID || b === VOID) return false;
  if (isNum(a) && isNum(b)) return num(a) === num(b);
  if (typeof a === "string" && typeof b === "string") return a.toLowerCase() === b.toLowerCase();
  if (isNum(a) && typeof b === "string") return numberFromString(b) !== VOID ? num(a) === toNumber(b) : String(num(a)) === b;
  if (typeof a === "string" && isNum(b)) return equals(b, a);
  if (a instanceof Sym && b instanceof Sym) return a.name.toLowerCase() === b.name.toLowerCase();
  if (a instanceof LList && b instanceof LList) return a.items.length === b.items.length && a.items.every((x, i) => equals(x, b.items[i]));
  if (a instanceof LPoint && b instanceof LPoint) return a.x === b.x && a.y === b.y;
  if (a instanceof LRect && b instanceof LRect) return a.l === b.l && a.t === b.t && a.r === b.r && a.b === b.b;
  if (a instanceof MemberRef && b instanceof MemberRef) return a.lib === b.lib && a.num === b.num;
  if (a instanceof SpriteRef && b instanceof SpriteRef) return a.n === b.n;
  return false;
}

export function compare(a, b) {
  if (typeof a === "string" && typeof b === "string" && (numberFromString(a) === VOID || numberFromString(b) === VOID)) {
    const x = a.toLowerCase(), y = b.toLowerCase();
    return x < y ? -1 : x > y ? 1 : 0;
  }
  const x = num(a), y = num(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

// ---------------------------------------------------------------- arithmetic
function mkNum(v, float) { return float ? new LFloat(v) : Math.trunc(v); }

export function arith(op, a, b) {
  if (a instanceof LPoint || b instanceof LPoint || a instanceof LRect || b instanceof LRect || a instanceof LList || b instanceof LList) {
    return arithCompound(op, a, b);
  }
  if (typeof a === "string") a = numberFromString(a) ?? 0;
  if (typeof b === "string") b = numberFromString(b) ?? 0;
  const float = a instanceof LFloat || b instanceof LFloat;
  const x = num(a), y = num(b);
  switch (op) {
    case "+": return mkNum(x + y, float);
    case "-": return mkNum(x - y, float);
    case "*": return mkNum(x * y, float);
    case "/":
      if (y === 0) { if (float) return new LFloat(x / y); throw new LingoError("Division by zero"); }
      return float ? new LFloat(x / y) : Math.trunc(x / y);
    case "mod":
      if (y === 0) throw new LingoError("Division by zero");
      return float ? new LFloat(x % y) : Math.trunc(x) % Math.trunc(y);
    default: throw new LingoError(`bad op ${op}`);
  }
}

function arithCompound(op, a, b) {
  const parts = v => v instanceof LPoint ? [v.x, v.y] : v instanceof LRect ? [v.l, v.t, v.r, v.b] : v instanceof LList ? v.items : null;
  const pa = parts(a), pb = parts(b);
  const n = pa && pb ? Math.min(pa.length, pb.length) : (pa || pb).length;
  const out = [];
  for (let i = 0; i < n; i++) out.push(arith(op, pa ? pa[i] : a, pb ? pb[i] : b));
  const proto = pa ? a : b;
  if (proto instanceof LPoint) return new LPoint(out[0], out[1]);
  if (proto instanceof LRect) return new LRect(out[0], out[1], out[2], out[3]);
  return new LList(out);
}

export function negate(v) {
  if (v instanceof LFloat) return new LFloat(-v.v);
  if (v instanceof LPoint || v instanceof LRect || v instanceof LList) return arith("*", v, -1);
  return -toNumber(v);
}

/** Deep-ish copy for duplicate(); lists are reference types in Lingo. */
export function duplicate(v) {
  if (v instanceof LList) return new LList(v.items.map(duplicate));
  if (v instanceof LPropList) return new LPropList(v.keys.slice(), v.vals.map(duplicate));
  if (v instanceof LPoint) return new LPoint(v.x, v.y);
  if (v instanceof LRect) return new LRect(v.l, v.t, v.r, v.b);
  return v;
}
