// Minimal QuickTime (.mov) reader for the game's videos: Cinepak video + raw 8-bit PCM audio.
// Port of tools/qt.py.

const CONTAINERS = new Set(["moov", "trak", "mdia", "minf", "stbl", "edts", "dinf"]);

export function parseMov(buf) {
  const d = new Uint8Array(buf);
  const dv = new DataView(buf);
  const u32 = o => dv.getUint32(o);
  const u16 = o => dv.getUint16(o);
  const str = (o, n) => String.fromCharCode(...d.subarray(o, o + n));
  const movie = { tracks: [] };

  const walk = (s, e, trak) => {
    let p = s;
    while (p + 8 <= e) {
      const size = u32(p), typ = str(p + 4, 4);
      if (size < 8 || p + size > e) break;
      const b = p + 8, end = p + size;
      if (typ === "trak") { const t = {}; movie.tracks.push(t); walk(b, end, t); }
      else if (CONTAINERS.has(typ)) walk(b, end, trak);
      else if (typ === "mvhd") { movie.timescale = u32(b + 12); movie.duration = u32(b + 16); }
      else if (typ === "mdhd") { trak.timescale = u32(b + 12); trak.duration = u32(b + 16); }
      else if (typ === "hdlr") { if (!trak.kind) trak.kind = str(b + 8, 4); } // mdia hdlr comes before minf 'alis'
      else if (typ === "stsd") {
        const e0 = b + 8;
        trak.codec = str(e0 + 4, 4);
        if (trak.kind === "vide") { trak.width = u16(e0 + 32); trak.height = u16(e0 + 34); }
        else { trak.channels = u16(e0 + 24); trak.bits = u16(e0 + 26); trak.rate = u32(e0 + 32) >>> 16; }
      } else if (typ === "stts") {
        const n = u32(b + 4); trak.stts = [];
        for (let i = 0; i < n; i++) trak.stts.push([u32(b + 8 + i * 8), u32(b + 12 + i * 8)]);
      } else if (typ === "stsc") {
        const n = u32(b + 4); trak.stsc = [];
        for (let i = 0; i < n; i++) trak.stsc.push([u32(b + 8 + i * 12), u32(b + 12 + i * 12)]);
      } else if (typ === "stsz") {
        const fixed = u32(b + 4), n = u32(b + 8);
        trak.sizes = fixed ? new Array(n).fill(fixed) : Array.from({ length: n }, (_, i) => u32(b + 12 + i * 4));
      } else if (typ === "stco") {
        const n = u32(b + 4);
        trak.chunks = Array.from({ length: n }, (_, i) => u32(b + 8 + i * 4));
      }
      p = end;
    }
  };
  walk(0, d.length, null);

  for (const t of movie.tracks) {
    // per-chunk sample counts -> sample offsets
    t.offsets = [];
    let s = 0;
    const sizes = t.sizes || [], stsc = t.stsc || [];
    (t.chunks || []).forEach((off, ci) => {
      let per = 0;
      for (const [first, spc] of stsc) if (first <= ci + 1) per = spc;
      for (let k = 0; k < per && s < sizes.length; k++) { t.offsets.push(off); off += sizes[s++]; }
    });
  }

  const out = { duration: movie.duration / movie.timescale };
  const v = movie.tracks.find(t => t.kind === "vide");
  if (v) {
    // sample start times (seconds) from stts
    const times = [];
    let t = 0;
    for (const [count, delta] of v.stts) for (let i = 0; i < count; i++) { times.push(t / v.timescale); t += delta; }
    out.video = {
      width: v.width, height: v.height, codec: v.codec,
      frames: v.offsets.map((o, i) => ({ time: times[i] ?? 0, data: d.subarray(o, o + v.sizes[i]) })),
    };
  }
  const a = movie.tracks.find(t => t.kind === "soun");
  if (a && a.codec === "raw ") {
    // 'raw ' = unsigned 8-bit PCM; samples are contiguous within each chunk
    const parts = [];
    let total = 0;
    a.chunks.forEach((off, ci) => {
      let per = 0;
      for (const [first, spc] of a.stsc) if (first <= ci + 1) per = spc;
      const bytes = per * (a.bits / 8) * a.channels;
      parts.push(d.subarray(off, off + bytes)); total += bytes;
    });
    const pcm = new Uint8Array(total);
    let o = 0;
    for (const p of parts) { pcm.set(p, o); o += p.length; }
    out.audio = { rate: a.rate, bits: a.bits, channels: a.channels, pcm };
  }
  return out;
}
