// Movies In A Window (MIAW): each window is a child Player drawing on its own canvas, laid over the stage.
// Windows share the VM (globals), sound and keyboard with the stage. Open windows are modal dialogs here.
import { LRect, VOID, toStr, toNumber } from "./lingo/types.js";

export class WindowManager {
  constructor(root, container) {
    this.root = root;
    this.container = container;
    this.wins = new Map(); // lower-case name -> window
  }

  get(name) {
    const k = toStr(name).toLowerCase();
    let w = this.wins.get(k);
    if (!w) { w = { name: toStr(name), fileName: "", rect: new LRect(0, 0, 640, 480), type: 0, open: false, player: null, canvas: null }; this.wins.set(k, w); }
    return w;
  }

  list() { return [...this.wins.values()]; }
  openList() { return this.list().filter(w => w.open); }
  top() { const o = this.openList(); return o[o.length - 1] || null; }
  modal() { return this.openList().length > 0; }

  at(x, y) {
    const o = this.openList();
    for (let i = o.length - 1; i >= 0; i--) {
      const r = o[i].rect;
      if (x >= r.l && x < r.r && y >= r.t && y < r.b) return o[i];
    }
    return null;
  }

  playerFor(name) {
    if (toStr(name).toLowerCase() === "stage") return this.root;
    const w = this.wins.get(toStr(name).toLowerCase());
    return w && w.player ? w.player : null;
  }

  getProp(name, k) {
    if (toStr(name).toLowerCase() === "stage") {
      if (k === "rect") return new LRect(0, 0, 640, 480);
      return VOID;
    }
    const w = this.get(name);
    switch (k) {
      case "rect": return new LRect(w.rect.l, w.rect.t, w.rect.r, w.rect.b);
      case "filename": return w.fileName;
      case "windowtype": return w.type;
      case "visible": return w.open ? 1 : 0;
      case "name": case "title": return w.name;
      default: return VOID;
    }
  }

  setProp(name, k, v) {
    if (toStr(name).toLowerCase() === "stage") return;
    const w = this.get(name);
    if (k === "rect" && v instanceof LRect) { w.rect = v; this.place(w); }
    else if (k === "filename") w.fileName = toStr(v);
    else if (k === "windowtype") w.type = toNumber(v);
    else if (k === "visible") { if (v && !w.open) this.open(name); else if (!v && w.open) this.close(name); }
  }

  place(w) {
    if (!w.canvas) return;
    const r = w.rect;
    Object.assign(w.canvas.style, {
      left: `${(r.l / 640) * 100}%`, top: `${(r.t / 480) * 100}%`,
      width: `${((r.r - r.l) / 640) * 100}%`, height: `${((r.b - r.t) / 480) * 100}%`,
    });
  }

  async open(name) {
    const w = this.get(name);
    if (w.open || !w.fileName) return;
    const movie = w.fileName.replace(/\\/g, "/").split("/").pop().replace(/\.[^.]*$/, "").toLowerCase();
    const c = document.createElement("canvas");
    c.width = Math.max(1, w.rect.r - w.rect.l);
    c.height = Math.max(1, w.rect.b - w.rect.t);
    c.className = "miaw";
    c.style.position = "absolute";
    c.style.imageRendering = "pixelated";
    w.canvas = c;
    this.place(w);
    if (this.container) this.container.appendChild(c);
    w.open = true;
    const { Player } = await import("./player.js");
    w.player = new Player(c, { root: this.root, window: w });
    w.player.defaultPalette = this.root.defaultPalette;
    await w.player.loadMovie(movie, 1);
    w.player.start();
  }

  close(name) {
    const w = this.wins.get(toStr(name).toLowerCase());
    if (!w || !w.open) return;
    w.open = false;
    if (w.player) {
      const p = w.player;
      w.player = null;
      p.stop();
      if (p.movie) p.vm.dispatch(p, [p.movieScriptGroup()], "stopMovie");
    }
    if (w.canvas) { w.canvas.remove(); w.canvas = null; }
  }

  forget(name) {
    this.close(name);
    this.wins.delete(toStr(name).toLowerCase());
  }
}
