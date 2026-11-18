// Sound channels on WebAudio. Score semantics: a sound keeps playing while the same member stays in its
// channel; it stops when the channel becomes empty or changes member. Looping comes from the member flag.
// Lingo: puppetSound takes a channel over until released; per-channel volume 0..255; fades.
import { GAME } from "./cast.js";

/** Sounds are stored gzipped; inflate unless the server already did (Content-Encoding). */
export async function inflate(response) {
  const buf = await response.arrayBuffer();
  const b = new Uint8Array(buf, 0, 2);
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf;
  return new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
}

export class SoundManager {
  constructor() {
    this.ctx = null;
    this.buffers = new Map(); // url -> Promise<AudioBuffer>
    this.channels = new Map(); // channel -> { key, source, ended, puppet }
    this.gains = new Map(); // channel -> GainNode (persists: Lingo sets volume before playing)
    this.volumes = new Map(); // channel -> 0..255
    this.volume = 1;
  }

  /** Must be called from a user gesture (browser autoplay policy). */
  unlock() {
    if (!this.ctx) {
      this.ctx = new AudioContext();
      this.gain = this.ctx.createGain();
      this.gain.connect(this.ctx.destination);
      this.analyser = this.ctx.createAnalyser(); // output level meter (debug HUD / tests)
      this.gain.connect(this.analyser);
    }
    if (this.ctx.state === "suspended") this.ctx.resume();
  }

  channelGain(ch) {
    let g = this.gains.get(ch);
    if (!g && this.ctx) {
      g = this.ctx.createGain();
      g.gain.value = (this.volumes.get(ch) ?? 255) / 255;
      g.connect(this.gain);
      this.gains.set(ch, g);
    }
    return g;
  }

  channelVolume(ch) { return this.volumes.get(ch) ?? 255; }

  setChannelVolume(ch, v) {
    v = Math.max(0, Math.min(255, v));
    this.volumes.set(ch, v);
    const g = this.channelGain(ch);
    if (g) { g.gain.cancelScheduledValues(this.ctx.currentTime); g.gain.value = v / 255; }
  }

  fade(ch, to, ticks) {
    const g = this.channelGain(ch);
    if (!g) return;
    const t = this.ctx.currentTime, target = to ? (this.volumes.get(ch) ?? 255) / 255 : 0;
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(to ? 0 : g.gain.value, t);
    g.gain.linearRampToValueAtTime(target, t + ticks / 60);
  }

  load(url) {
    if (!this.buffers.has(url)) {
      this.buffers.set(url, fetch(url).then(inflate).then(b => this.ctx.decodeAudioData(b)));
    }
    return this.buffers.get(url);
  }

  /** Decode raw unsigned 8-bit PCM (QuickTime audio) into an AudioBuffer. */
  bufferFromPCM8(pcm, rate, channels = 1) {
    const n = Math.floor(pcm.length / channels);
    const buf = this.ctx.createBuffer(channels, n, rate);
    for (let c = 0; c < channels; c++) {
      const out = buf.getChannelData(c);
      for (let i = 0; i < n; i++) out[i] = (pcm[i * channels + c] - 128) / 128;
    }
    return buf;
  }

  /** Called every frame for score sound channels 1 and 2 with the member in the channel (or null). */
  scoreChannel(ch, member) {
    const cur = this.channels.get(ch);
    if (cur && cur.puppet) return; // a puppetSound owns the channel until released
    const key = member ? member.cast.base + member.file : null;
    if (cur && cur.key === key) return;
    this.stop(ch);
    if (member && member.file) this.play(ch, member);
  }

  play(ch, member, { puppet = false } = {}) {
    return this.playURL(ch, member.cast.base + member.file, !!member.loop, puppet);
  }

  /** sound playFile: external files converted by the extractor to game/files/<name>.wav */
  playFile(ch, path) {
    const name = path.replace(/\\/g, "/").split("/").pop().replace(/\.[^.]*$/, "").toLowerCase();
    return this.playURL(ch, `${GAME}files/${name}.wav.gz`, false, true);
  }

  async playURL(ch, key, loop, puppet) {
    if (!this.ctx) return;
    const entry = { key, source: null, ended: false, puppet };
    this.stop(ch);
    this.channels.set(ch, entry);
    let buf;
    try { buf = await this.load(key); } catch (e) { console.warn("sound", key, e); entry.ended = true; return; }
    if (this.channels.get(ch) !== entry) return; // replaced while loading
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.loop = loop;
    // a fade belongs to the sound it was applied to: a new sound starts at the channel volume
    this.setChannelVolume(ch, this.channelVolume(ch));
    src.connect(this.channelGain(ch));
    src.onended = () => { entry.ended = true; };
    src.start();
    entry.source = src;
  }

  /** puppetSound 0 / channel release: give the channel back to the score. */
  release(ch) {
    const cur = this.channels.get(ch);
    if (cur && cur.puppet) this.stop(ch);
  }

  stop(ch) {
    const cur = this.channels.get(ch);
    if (!cur) return;
    cur.ended = true;
    if (cur.source) { try { cur.source.stop(); } catch (e) { /* already stopped */ } }
    this.channels.delete(ch);
  }

  stopAll() { for (const ch of [...this.channels.keys()]) this.stop(ch); }

  /** Lingo soundBusy(ch) and tempo "wait for cue" on sound channels. */
  busy(ch) {
    const cur = this.channels.get(ch);
    return !!cur && !cur.ended;
  }

  beep() {
    if (!this.ctx) return;
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.frequency.value = 880; g.gain.value = 0.15;
    o.connect(g); g.connect(this.gain);
    o.start(); o.stop(this.ctx.currentTime + 0.12);
  }

  /** RMS of what is being played right now, 0..1. */
  level() {
    if (!this.analyser) return 0;
    const a = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(a);
    return Math.sqrt(a.reduce((t, x) => t + x * x, 0) / a.length);
  }

  setVolume(v) { this.volume = v; if (this.gain) this.gain.gain.value = v; }
}
