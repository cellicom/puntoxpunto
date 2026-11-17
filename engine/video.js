// QuickTime sprite playback: Cinepak frames decoded on the fly, audio via WebAudio, clocked by the
// audio context so picture and sound stay in sync.
import { parseMov } from "./qtmovie.js";
import { Cinepak } from "./cinepak.js";

const movCache = new Map();

function loadMov(url) {
  if (!movCache.has(url)) movCache.set(url, fetch(url).then(r => r.arrayBuffer()).then(parseMov));
  return movCache.get(url);
}

export class VideoInstance {
  constructor(url, sound) {
    this.url = url;
    this.sound = sound;
    this.canvas = document.createElement("canvas");
    this.ready = false;
    this.done = false;
    this.next = 0; // next frame index to decode
    this.load = loadMov(url).then(mov => this.init(mov)).catch(e => { console.warn("video", url, e); this.done = true; });
  }

  init(mov) {
    this.mov = mov;
    const v = mov.video;
    this.canvas.width = v.width;
    this.canvas.height = v.height;
    this.ctx2d = this.canvas.getContext("2d");
    this.dec = new Cinepak(v.width, v.height);
    this.image = new ImageData(v.width, v.height);
    const ac = this.sound.ctx;
    if (ac && mov.audio) {
      const buf = this.sound.bufferFromPCM8(mov.audio.pcm, mov.audio.rate, mov.audio.channels);
      this.src = ac.createBufferSource();
      this.src.buffer = buf;
      this.src.connect(this.sound.gain);
      this.src.start();
    }
    // clock: the audio clock when sound is running (keeps lip sync), else wall time
    this.audioClock = !!(ac && ac.state === "running" && this.src);
    this.t0 = this.audioClock ? ac.currentTime : performance.now() / 1000;
    this.ready = true; // first frame is decoded by the next update() so the player re-renders
  }

  now() {
    return (this.audioClock ? this.sound.ctx.currentTime : performance.now() / 1000) - this.t0;
  }

  /** Decode up to the current time. Returns true when the picture changed. */
  update() {
    if (!this.ready || this.done) return false;
    const frames = this.mov.video.frames, t = this.now();
    let changed = false;
    while (this.next < frames.length && frames[this.next].time <= t) {
      this.dec.decode(frames[this.next].data);
      this.next++;
      changed = true;
    }
    if (changed) { this.image.data.set(this.dec.rgba); this.ctx2d.putImageData(this.image, 0, 0); }
    if (t >= this.mov.duration) this.done = true;
    return changed;
  }

  stop() {
    this.done = true;
    if (this.src) { try { this.src.stop(); } catch (e) { /* already stopped */ } }
  }
}
