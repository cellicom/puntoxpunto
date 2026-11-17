// Movie data + cast resolution + media loading.
// A movie's castLibs are numbered from 1; external casts (e.g. "script" -> game/script/movie.json)
// are loaded once and shared between movies.

const jsonCache = new Map();
export const GAME = "game/";

export async function loadJSON(path) {
  if (!jsonCache.has(path)) {
    jsonCache.set(path, fetch(path).then(r => {
      if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
      return r.json();
    }));
  }
  return jsonCache.get(path);
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`image ${src}`));
    img.src = src;
  });
}

/** One cast library: members keyed by number; `base` is the folder its media files live in. */
export class CastLib {
  constructor(num, name, data, base, srcLib = num) {
    this.num = num;
    this.name = name;
    this.base = base;
    this.data = data; // the movie.json the members come from
    this.srcLib = srcLib; // cast lib number inside that movie.json
    this.members = new Map();
    for (const [key, m] of Object.entries(data.members)) {
      const [lib, num2] = key.split(":").map(Number);
      if (lib !== srcLib) continue;
      m.num = num2;
      m.cast = this;
      this.members.set(num2, m);
    }
  }

  member(num) { return this.members.get(num) || null; }

  findByName(name) {
    const n = String(name).toLowerCase();
    for (const m of this.members.values()) if ((m.name || "").toLowerCase() === n) return m;
    return null;
  }
}

/** A loaded movie: its cast libs (internal + external), score and labels. */
export class Movie {
  static async load(name) {
    const data = await loadJSON(`${GAME}${name}/movie.json`);
    const mv = new Movie();
    mv.name = name;
    mv.data = data;
    mv.stage = data.stage || { width: 640, height: 480, color: 255, frameRate: 15 };
    mv.labels = (data.labels || []).map(([frame, label]) => ({ frame, label }));
    mv.castLibs = [];
    for (const c of data.castLibs) {
      if (c.external) {
        const ext = await loadJSON(`${GAME}${c.external}/movie.json`).catch(() => null);
        // a missing external cast stays empty (Director shows nothing for its members)
        mv.castLibs[c.num] = new CastLib(c.num, c.name, ext || { members: {} }, `${GAME}${c.external}/`, 1);
      } else {
        mv.castLibs[c.num] = new CastLib(c.num, c.name, data, `${GAME}${name}/`);
      }
    }
    await mv.preload();
    return mv;
  }

  member(lib, num) {
    const c = this.castLibs[lib];
    return c ? c.member(num) : null;
  }

  /** Member by name across all casts (Lingo `member "x"`). */
  memberByName(name) {
    for (const c of this.castLibs) {
      if (!c) continue;
      const m = c.findByName(name);
      if (m) return m;
    }
    return null;
  }

  labelFrame(label) {
    const l = this.labels.find(x => x.label.toLowerCase() === String(label).toLowerCase());
    return l ? l.frame : null;
  }

  /** Load every image of the movie's casts (bitmaps + rich text) before playback. */
  async preload() {
    const jobs = [];
    for (const c of this.castLibs) {
      if (!c) continue;
      for (const m of c.members.values()) {
        if (m.file && m.file.endsWith(".png") && !m.image) {
          jobs.push(loadImage(c.base + m.file).then(img => { m.image = img; }).catch(e => console.warn(e.message)));
        }
      }
    }
    await Promise.all(jobs);
  }
}
