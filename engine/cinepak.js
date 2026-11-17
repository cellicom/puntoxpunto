// Cinepak ('cvid') decoder. Port of tools/cinepak.py (the reference implementation).
// Frame: flags u8, size u24, width u16, height u16, strips u16.
// Strip: id u16, size u16, y1 x1 y2 x2 (u16), then chunks: id u16, size u16 (incl. header).
//   0x20xx V4 codebook, 0x22xx V1 codebook (bit 0x0100 = partial update with flag words,
//   bit 0x0400 = greyscale 4-byte entries); 0x3000 intra vectors, 0x3100 inter, 0x3200 V1 only.
// Codebook entry = 2x2 block: Y0..Y3 + U,V (signed) -> 4 RGB pixels.

const clip = v => (v < 0 ? 0 : v > 255 ? 255 : v);

export class Cinepak {
  constructor(width, height) {
    this.w = width;
    this.h = height;
    this.rgba = new Uint8ClampedArray(width * height * 4);
    for (let i = 3; i < this.rgba.length; i += 4) this.rgba[i] = 255;
    this.books = []; // per strip: [v4, v1]; each Uint8Array(256 entries * 4 px * 3)
  }

  _codebook(book, d, p, end, cid) {
    const grey = cid & 0x0400, partial = cid & 0x0100;
    const esz = grey ? 4 : 6;
    let i = 0, flags = 0, bits = 0;
    while (p < end && i < 256) {
      if (partial) {
        if (bits === 0) {
          if (p + 4 > end) break;
          flags = ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0;
          p += 4; bits = 32;
        }
        bits--;
        if (!((flags >>> bits) & 1)) { i++; continue; }
      }
      if (p + esz > end) break;
      const o = i * 12;
      if (grey) {
        for (let k = 0; k < 4; k++) book[o + k * 3] = book[o + k * 3 + 1] = book[o + k * 3 + 2] = d[p + k];
      } else {
        const u = (d[p + 4] << 24) >> 24, v = (d[p + 5] << 24) >> 24;
        for (let k = 0; k < 4; k++) {
          const y = d[p + k];
          book[o + k * 3] = clip(y + 2 * v);
          book[o + k * 3 + 1] = clip(y - (u >> 1) - v);
          book[o + k * 3 + 2] = clip(y + 2 * u);
        }
      }
      p += esz; i++;
    }
  }

  _px(x, y, book, e, k) {
    if (x >= this.w || y >= this.h) return;
    const o = (y * this.w + x) * 4, b = e * 12 + k * 3;
    this.rgba[o] = book[b]; this.rgba[o + 1] = book[b + 1]; this.rgba[o + 2] = book[b + 2];
  }

  _v1(bx, by, book, e) {
    for (let j = 0; j < 4; j++)
      for (let i = 0; i < 4; i++) this._px(bx + i, by + j, book, e, (j >> 1) * 2 + (i >> 1));
  }

  _v4(bx, by, book, es) {
    for (let q = 0; q < 4; q++) {
      const ox = bx + (q & 1) * 2, oy = by + (q >> 1) * 2;
      for (let k = 0; k < 4; k++) this._px(ox + (k & 1), oy + (k >> 1), book, es[q], k);
    }
  }

  _vectors(d, p, end, cid, v4, v1, x1, y1, x2, y2) {
    let flags = 0, bits = 0;
    const bit = () => {
      if (bits === 0) {
        flags = ((d[p] << 24) | (d[p + 1] << 16) | (d[p + 2] << 8) | d[p + 3]) >>> 0;
        p += 4; bits = 32;
      }
      bits--;
      return (flags >>> bits) & 1;
    };
    for (let by = y1; by < y2; by += 4) {
      for (let bx = x1; bx < x2; bx += 4) {
        if (p >= end && bits === 0) return;
        if (cid === 0x3100 && !bit()) continue; // inter frame: block unchanged
        if (cid === 0x3200 || !bit()) { this._v1(bx, by, v1, d[p]); p += 1; }
        else { this._v4(bx, by, v4, [d[p], d[p + 1], d[p + 2], d[p + 3]]); p += 4; }
      }
    }
  }

  /** Decode one frame (Uint8Array). Returns the RGBA buffer (persistent: inter frames build on it). */
  decode(d) {
    const u16 = o => (d[o] << 8) | d[o + 1];
    const flags = d[0], nstrips = u16(8);
    while (this.books.length < nstrips) this.books.push([new Uint8Array(256 * 12), new Uint8Array(256 * 12)]);
    let p = 10, y0 = 0;
    for (let s = 0; s < nstrips; s++) {
      if (s && !(flags & 1)) this.books[s] = [this.books[s - 1][0].slice(), this.books[s - 1][1].slice()];
      const ssize = u16(p + 2);
      let sy1 = u16(p + 4), sx1 = u16(p + 6), sy2 = u16(p + 8), sx2 = u16(p + 10);
      if (sy1 === 0) { sy1 = y0; sy2 = y0 + sy2; } // strip heights are relative
      const send = p + ssize;
      let q = p + 12;
      const [v4, v1] = this.books[s];
      while (q + 4 <= send) {
        const cid = u16(q), csize = u16(q + 2);
        if (csize < 4) break;
        const body = q + 4, cend = Math.min(q + csize, send), hi = cid & 0xff00;
        if (hi === 0x2000 || hi === 0x2100 || hi === 0x2400 || hi === 0x2500) this._codebook(v4, d, body, cend, cid);
        else if (hi === 0x2200 || hi === 0x2300 || hi === 0x2600 || hi === 0x2700) this._codebook(v1, d, body, cend, cid);
        else if (cid === 0x3000 || cid === 0x3100 || cid === 0x3200) this._vectors(d, body, cend, cid, v4, v1, sx1, sy1, sx2 || this.w, sy2);
        q += csize;
      }
      y0 = sy2;
      p = send;
    }
    return this.rgba;
  }
}
