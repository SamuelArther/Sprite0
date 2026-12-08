// Audio output. Runs on the browser's audio thread: plays samples the emulator
// sends over, and reports how many are queued so the main loop can stay in sync.
class HVCAudio extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(1 << 15); this.r = 0; this.w = 0; this.last = 0;
    this.port.onmessage = (e) => {
      const s = e.data;
      for (let i = 0; i < s.length; i++) {
        if (((this.w + 1) & (this.buf.length - 1)) === this.r) break; // full: drop
        this.buf[this.w] = s[i]; this.w = (this.w + 1) & (this.buf.length - 1);
      }
    };
  }
  queued() { return (this.w - this.r) & (this.buf.length - 1); }
  process(_, outputs) {
    const out = outputs[0][0];
    for (let i = 0; i < out.length; i++) {
      if (this.r !== this.w) { this.last = this.buf[this.r]; this.r = (this.r + 1) & (this.buf.length - 1); }
      else this.last *= 0.995; // ran dry: fade instead of clicking
      out[i] = this.last;
    }
    for (let c = 1; c < outputs[0].length; c++) outputs[0][c].set(out);
    this.port.postMessage(this.queued());
    return true;
  }
}
registerProcessor("hvc-audio", HVCAudio);
