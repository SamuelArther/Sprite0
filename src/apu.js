// APU: the NES sound chip (inside the same 2A03 chip as the CPU).
//
// 5 sound channels:
//   2 pulse (square) waves  - melody
//   1 triangle wave         - bass
//   1 noise                 - drums, explosions
//   1 DMC                   - plays 1-bit samples straight from the cartridge (voices, drum kits)
// plus a "frame counter" that ticks the envelopes/sweeps/length counters about
// 240 times a second, and can fire an IRQ.
//
// Everything runs on CPU cycles. clock() is called once per CPU cycle.

// how long a note lasts, indexed by the 5-bit value games write
const LENGTHS = [10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26, 14,
  12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32, 30];
const DUTY = [[0, 1, 0, 0, 0, 0, 0, 0], [0, 1, 1, 0, 0, 0, 0, 0], [0, 1, 1, 1, 1, 0, 0, 0], [1, 0, 0, 1, 1, 1, 1, 1]];
const TRIANGLE = [15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
const NOISE_PERIODS = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068];
const DMC_RATES = [428, 380, 340, 320, 286, 254, 226, 214, 190, 160, 142, 128, 106, 84, 72, 54];

// ---------- shared building blocks ----------
class Envelope { // volume that fades out (or a constant volume)
  constructor() { this.start = false; this.divider = 0; this.decay = 0; this.loop = false; this.constant = false; this.volume = 0; }
  clock() {
    if (this.start) { this.start = false; this.decay = 15; this.divider = this.volume; return; }
    if (this.divider > 0) { this.divider--; return; }
    this.divider = this.volume;
    if (this.decay > 0) this.decay--; else if (this.loop) this.decay = 15;
  }
  output() { return this.constant ? this.volume : this.decay; }
}

class LengthCounter { // silences the channel after a set time
  constructor() { this.count = 0; this.halt = false; this.enabled = false; this.newHalt = false; this.reload = 0; this.prevCount = 0; }
  load(i) { if (this.enabled) { this.reload = LENGTHS[i]; this.prevCount = this.count; } }
  clock() { if (this.count > 0 && !this.halt) this.count--; }
  // writes land after the half-frame clock of the same cycle (real chip behavior)
  commit() {
    if (this.reload) { if (this.count === this.prevCount) this.count = this.reload; this.reload = 0; }
    this.halt = this.newHalt;
  }
  setEnabled(on) { this.enabled = on; if (!on) this.count = 0; }
}

class Pulse {
  constructor(ones) {
    this.ones = ones; // pulse 1 negates the sweep with ones' complement, pulse 2 with two's
    this.env = new Envelope(); this.len = new LengthCounter();
    this.duty = 0; this.step = 0; this.timer = 0; this.period = 0;
    this.sweepOn = false; this.sweepPeriod = 0; this.sweepNeg = false; this.sweepShift = 0; this.sweepDiv = 0; this.sweepReload = false;
  }
  write(reg, v) {
    switch (reg) {
      case 0: this.duty = v >> 6; this.len.newHalt = this.env.loop = !!(v & 0x20); this.env.constant = !!(v & 0x10); this.env.volume = v & 15; break;
      case 1: this.sweepOn = !!(v & 0x80); this.sweepPeriod = (v >> 4) & 7; this.sweepNeg = !!(v & 8); this.sweepShift = v & 7; this.sweepReload = true; break;
      case 2: this.period = (this.period & 0x700) | v; break;
      case 3: this.period = (this.period & 0xff) | ((v & 7) << 8); this.len.load(v >> 3); this.step = 0; this.env.start = true; break;
    }
  }
  target() {
    const change = this.period >> this.sweepShift;
    return this.sweepNeg ? this.period - change - (this.ones ? 1 : 0) : this.period + change;
  }
  muted() { return this.period < 8 || this.target() > 0x7ff; }
  clockSweep() {
    if (this.sweepDiv === 0 && this.sweepOn && this.sweepShift && !this.muted()) this.period = this.target();
    if (this.sweepDiv === 0 || this.sweepReload) { this.sweepDiv = this.sweepPeriod; this.sweepReload = false; } else this.sweepDiv--;
  }
  clockTimer() { // every other CPU cycle
    if (this.timer === 0) { this.timer = this.period; this.step = (this.step + 1) & 7; } else this.timer--;
  }
  output() {
    if (!this.len.count || this.muted() || !DUTY[this.duty][this.step]) return 0;
    return this.env.output();
  }
}

class Triangle {
  constructor() { this.len = new LengthCounter(); this.step = 0; this.timer = 0; this.period = 0; this.linear = 0; this.linearReload = 0; this.reloadFlag = false; this.control = false; }
  write(reg, v) {
    switch (reg) {
      case 0: this.control = !!(v & 0x80); this.len.newHalt = this.control; this.linearReload = v & 0x7f; break;
      case 2: this.period = (this.period & 0x700) | v; break;
      case 3: this.period = (this.period & 0xff) | ((v & 7) << 8); this.len.load(v >> 3); this.reloadFlag = true; break;
    }
  }
  clockLinear() {
    if (this.reloadFlag) this.linear = this.linearReload; else if (this.linear > 0) this.linear--;
    if (!this.control) this.reloadFlag = false;
  }
  clockTimer() { // every CPU cycle
    if (this.timer === 0) {
      this.timer = this.period;
      if (this.len.count && this.linear) this.step = (this.step + 1) & 31;
    } else this.timer--;
  }
  // very low periods are ultrasonic; real hardware outputs a mess there, most players hear the midpoint
  output() { return this.period < 2 ? 7.5 : TRIANGLE[this.step]; }
}

class Noise {
  constructor() { this.env = new Envelope(); this.len = new LengthCounter(); this.shift = 1; this.mode = false; this.timer = 0; this.periods = NOISE_PERIODS; this.period = NOISE_PERIODS[0]; }
  write(reg, v) {
    switch (reg) {
      case 0: this.len.newHalt = this.env.loop = !!(v & 0x20); this.env.constant = !!(v & 0x10); this.env.volume = v & 15; break;
      case 2: this.mode = !!(v & 0x80); this.period = this.periods[v & 15]; break;
      case 3: this.len.load(v >> 3); this.env.start = true; break;
    }
  }
  clockTimer() { // every other CPU cycle
    if (this.timer === 0) {
      this.timer = this.period / 2 - 1;
      const fb = (this.shift & 1) ^ ((this.shift >> (this.mode ? 6 : 1)) & 1);
      this.shift = (this.shift >> 1) | (fb << 14);
    } else this.timer--;
  }
  output() { return this.len.count && !(this.shift & 1) ? this.env.output() : 0; }
}

class DMC {
  constructor(apu) {
    this.apu = apu;
    this.irqOn = false; this.loop = false; this.rate = DMC_RATES[0]; this.timer = DMC_RATES[0] >> 1;
    this.level = 0; this.sampleAddr = 0xc000; this.sampleLen = 1;
    this.addr = 0xc000; this.remaining = 0;
    this.stoppedAt = -10; // APU cycle count when the sample last stopped (ran out, or switched off)
    this.buffer = 0; this.bufferFull = false;
    this.shift = 0; this.bits = 8; this.silent = true;
    this.irq = false;
  }
  write(reg, v) {
    switch (reg) {
      case 0: this.irqOn = !!(v & 0x80); this.loop = !!(v & 0x40); this.rate = this.apu.dmcRates[v & 15]; if (!this.irqOn) this.irq = false; break;
      case 1: this.level = v & 0x7f; break;
      case 2: this.sampleAddr = 0xc000 | (v << 6); break;
      case 3: this.sampleLen = (v << 4) | 1; break;
    }
  }
  restart() { this.addr = this.sampleAddr; this.remaining = this.sampleLen; }
  // the DMC grabs sample bytes by pausing the CPU (DMA). the CPU calls back here with the byte
  needsByte() { return !this.bufferFull && this.remaining > 0; }
  receive(byte) {
    this.buffer = byte; this.bufferFull = true;
    this.addr = this.addr === 0xffff ? 0x8000 : this.addr + 1;
    if (this.remaining === 0) return; // fetched after the DMC was switched off: nothing left to count
    if (--this.remaining === 0) {
      this.stoppedAt = this.apu.cycle; // the sample just ran out (see the "aborted DMA" notes below)
      if (this.loop) this.restart();
      else if (this.irqOn) this.irq = true;
    }
  }
  // the DMC's timer runs on APU cycles (every other CPU cycle), so the rates (in CPU cycles) are halved.
  // that also means it always runs out on the same kind of cycle (a "get"), which decides when its DMA lands
  clockTimer() {
    if (--this.timer > 0) return;
    this.timer = this.rate >> 1;
    if (!this.silent) {
      if (this.shift & 1) { if (this.level <= 125) this.level += 2; } else if (this.level >= 2) this.level -= 2;
    }
    this.shift >>= 1;
    if (--this.bits === 0) {
      this.bits = 8;
      if (this.bufferFull) { this.silent = false; this.shift = this.buffer; this.bufferFull = false; this.apu.reloadDma(); }
      else this.silent = true;
    }
  }
  output() { return this.level; }
}

// ======================= the APU =======================
export class APU {
  constructor() {
    this.pulse1 = new Pulse(true); this.pulse2 = new Pulse(false);
    this.tri = new Triangle(); this.noise = new Noise(); this.dmc = new DMC(this);
    this.cycle = 0;          // CPU cycles since power, for even/odd
    // TV-system timing (region.js). NTSC until the NES says otherwise
    this.cpuHz = 1789773; this.dmcRates = DMC_RATES; this.steps = [7457, 14913, 22371, 29828, 37281];
    this.frameCycle = 0;     // position in the frame counter sequence
    this.fiveStep = false; this.irqInhibit = false; this.frameIrq = false;
    this.pending4017 = -1; this.pending4017Delay = 0;
    this.cpu = null;         // set by the NES (for DMC DMA)
    this.dmcDmaRequest = false;
    this.dmcLoadDelay = 0;      // counts down to a "load" DMA after $4015 starts the DMC
    this.dmcAbortAt = -1;       // an aborted 1-cycle DMA wants to halt the CPU on this cycle
    this.frameIrqClear = false; // $4015 was read: clear the frame IRQ flag at the end of the next put cycle
    this.extAudio = null;    // cartridge sound chip (MMC5, Sunsoft 5B), plugged in by the NES

    // audio out
    this.sampleRate = 44100;
    this.samples = new Float32Array(4096); this.sampleCount = 0;
    this.sampleAcc = 0;
    this.hp1 = new Filter(); this.hp2 = new Filter(); this.lp = new Filter();
    this.setSampleRate(44100);
  }

  setSampleRate(rate) {
    this.sampleRate = rate;
    this.cyclesPerSample = this.cpuHz / rate;
    this.rateNudge = 1;
    // the real console's output circuit: two high-pass filters and a low-pass
    this.hp1.highPass(90, rate); this.hp2.highPass(440, rate); this.lp.lowPass(14000, rate);
  }

  // make slightly more/fewer samples (a fraction of a percent, you can't hear it) so the
  // sound card and the screen never drift apart. that's what kills crackles and stutter
  nudgeRate(ratio) { this.rateNudge = ratio; this.cyclesPerSample = this.cpuHz / (this.sampleRate * ratio); }
  setRegion(r) {
    this.cpuHz = r.cpuHz; this.dmcRates = r.dmc; this.noise.periods = r.noise; this.steps = r.steps;
    this.noise.period = r.noise[0]; this.dmc.rate = r.dmc[0]; this.dmc.timer = r.dmc[0] >> 1;
    this.setSampleRate(this.sampleRate);
  }

  // the frame counter's flag can be set for a moment even when its IRQ is switched off ($4017 bit 6),
  // but then it doesn't actually interrupt the CPU
  get irq() { return (this.frameIrq && !this.irqInhibit) || this.dmc.irq; }
  // is the cycle about to run a "get" (true) or a "put" (false)? (see the DMA notes in cpu.js)
  isGet() { return (this.cycle & 1) === 1; }

  // ---------- registers ----------
  writeReg(addr, v) {
    if (addr <= 0x4003) this.pulse1.write(addr & 3, v);
    else if (addr <= 0x4007) this.pulse2.write(addr & 3, v);
    else if (addr <= 0x400b) this.tri.write(addr & 3, v);
    else if (addr <= 0x400f) this.noise.write(addr & 3, v);
    else if (addr <= 0x4013) {
      this.dmc.write(addr & 3, v);
    } else if (addr === 0x4015) {
      this.pulse1.len.setEnabled(!!(v & 1)); this.pulse2.len.setEnabled(!!(v & 2));
      this.tri.len.setEnabled(!!(v & 4)); this.noise.len.setEnabled(!!(v & 8));
      this.dmc.irq = false;
      if (!(v & 0x10)) { if (this.dmc.remaining) this.dmc.stoppedAt = this.cycle + 1; this.dmc.remaining = 0; }
      else if (this.dmc.remaining === 0) {
        this.dmc.restart();
        // the channel only really switches on a little later (3 CPU cycles after a write on a put
        // cycle, 4 after a write on a get cycle). Then, if the sample buffer is empty, it fetches
        // its first byte (a "load" DMA, landing on a get cycle)
        this.dmcLoadDelay = this.isGet() ? 4 : 3;
      }
    } else if (addr === 0x4017) {
      // takes effect 3 CPU cycles later if written on a put cycle, 4 if written on a get cycle
      this.pending4017 = v;
      this.pending4017Delay = this.isGet() ? 4 : 3;
      this.irqInhibit = !!(v & 0x40);
      if (this.irqInhibit) this.frameIrq = false;
    }
  }
  readStatus() {
    const v = (this.pulse1.len.count ? 1 : 0) | (this.pulse2.len.count ? 2 : 0) | (this.tri.len.count ? 4 : 0) |
      (this.noise.len.count ? 8 : 0) | (this.dmc.remaining ? 0x10 : 0) | (this.frameIrq ? 0x40 : 0) | (this.dmc.irq ? 0x80 : 0);
    // reading $4015 acknowledges the frame IRQ, but the flag only actually clears when a put cycle ends
    this.frameIrqClear = true;
    return v;
  }
  requestDmc() { if (this.dmc.needsByte()) this.dmcDmaRequest = true; }
  // the sample buffer just emptied into the output: fetch the next byte (a "reload" DMA).
  // the DMC's "is it still playing" signal lags a couple of cycles behind, which real chips show:
  //  - stopped on this very cycle: the DMA still happens in full
  //  - stopped 1-2 cycles ago: the DMA starts, halts the CPU for 1 cycle, then gives up (an
  //    "aborted" DMA). if the CPU is writing on that cycle, it doesn't happen at all
  //  - stopped earlier: no DMA
  // (nesdev wiki, DMA page: explicit and implicit aborts)
  //  - the channel is still switching on (a $4015 write just now): the DMA waits for it
  //    (AccuracyCoin "Delta Modulation Channel" L and M)
  reloadDma() {
    if (this.dmcLoadDelay) return; // requestDmc runs when the switch-on lands
    const dmc = this.dmc, since = this.cycle - dmc.stoppedAt;
    if (dmc.remaining > 0 || since === 0) this.dmcDmaRequest = true;
    else if (since <= 2) this.dmcAbortAt = this.cycle + 1;
  }
  // the CPU side of DMC DMA
  dmaPort() {
    const apu = this;
    return {
      pending: () => apu.dmcDmaRequest,
      aborting: () => apu.dmcAbortAt === apu.cycle + 1,
      address: () => apu.dmc.addr,
      receive: (b) => { apu.dmcDmaRequest = false; apu.dmc.receive(b); },
      // "get" and "put" cycles take turns (see the DMA notes in cpu.js). this.cycle counts
      // finished cycles, so an even count means the cycle about to run is a get
      isGet: () => apu.isGet(),
    };
  }

  // reset button: all channels off, frame counter restarts with its last mode
  reset() {
    this.writeReg(0x4015, 0);
    this.frameIrq = false; this.dmc.irq = false;
    this.pending4017 = this.fiveStep ? 0x80 : 0; this.pending4017Delay = 3;
  }

  // ---------- frame counter: quarter frame = envelopes + linear, half frame = length + sweep ----------
  quarter() { this.pulse1.env.clock(); this.pulse2.env.clock(); this.noise.env.clock(); this.tri.clockLinear(); }
  half() {
    this.pulse1.len.clock(); this.pulse2.len.clock(); this.tri.len.clock(); this.noise.len.clock();
    this.pulse1.clockSweep(); this.pulse2.clockSweep();
  }

  // one CPU cycle
  clock() {
    this.cycle++;
    // a $4015 read clears the frame IRQ flag when a put cycle ends. if the frame counter
    // sets the flag on this same cycle, the set wins (it happens after)
    if (this.frameIrqClear && (this.cycle & 1) === 1) { this.frameIrq = false; this.frameIrqClear = false; } // the cycle that just ran was a put
    // frame sequencer (in CPU cycles; the step times depend on the TV system, see region.js)
    const f = ++this.frameCycle, st = this.steps;
    if (!this.fiveStep) {
      if (f === st[0] || f === st[2]) this.quarter();
      else if (f === st[1]) { this.quarter(); this.half(); }
      // the IRQ flag gets set on 3 cycles in a row (so a $4015 read can't clear it in the middle).
      // with IRQs switched off it still shows up for the first 2, then the 3rd cycle clears it
      else if (f === st[3]) this.frameIrq = true;
      else if (f === st[3] + 1) { this.quarter(); this.half(); this.frameIrq = true; }
      else if (f === st[3] + 2) { this.frameIrq = !this.irqInhibit; this.frameCycle = 0; }
    } else {
      if (f === st[0] || f === st[2]) this.quarter();
      else if (f === st[1] || f === st[4]) { this.quarter(); this.half(); }
      else if (f === st[4] + 1) this.frameCycle = 0;
    }
    // delayed $4017 write
    if (this.pending4017 >= 0 && --this.pending4017Delay === 0) {
      this.fiveStep = !!(this.pending4017 & 0x80);
      this.frameCycle = 0;
      if (this.fiveStep) { this.quarter(); this.half(); }
      this.pending4017 = -1;
    }
    for (const len of [this.pulse1.len, this.pulse2.len, this.tri.len, this.noise.len]) len.commit();

    // channel timers
    this.tri.clockTimer();
    const wasGet = (this.cycle & 1) === 0; // this.cycle already counts the cycle that just ran
    if (wasGet) { this.dmc.clockTimer(); this.pulse1.clockTimer(); this.pulse2.clockTimer(); this.noise.clockTimer(); }
    if (this.dmcLoadDelay && --this.dmcLoadDelay === 0) this.requestDmc();

    // audio sample out
    this.sampleAcc += 1;
    if (this.sampleAcc >= this.cyclesPerSample) {
      this.sampleAcc -= this.cyclesPerSample;
      if (this.sampleCount < this.samples.length) this.samples[this.sampleCount++] = this.mix();
    }
  }

  // the NES mixes channels with resistors, which isn't linear. these are the measured formulas
  mix() {
    const p = this.pulse1.output() + this.pulse2.output();
    const pulse = p ? 95.88 / (8128 / p + 100) : 0;
    const t = this.tri.output() / 8227 + this.noise.output() / 12241 + this.dmc.output() / 22638;
    const tnd = t ? 159.79 / (1 / t + 100) : 0;
    let s = pulse + tnd;
    if (this.extAudio) s += this.extAudio();
    s = this.hp1.run(s); s = this.hp2.run(s); s = this.lp.run(s);
    return s;
  }
  takeSamples() { const out = this.samples.slice(0, this.sampleCount); this.sampleCount = 0; return out; }
}

// simple one-pole filter
class Filter {
  constructor() { this.a = 0; this.prevIn = 0; this.prevOut = 0; this.type = "hp"; }
  highPass(hz, rate) { this.type = "hp"; const rc = 1 / (2 * Math.PI * hz), dt = 1 / rate; this.a = rc / (rc + dt); }
  lowPass(hz, rate) { this.type = "lp"; const rc = 1 / (2 * Math.PI * hz), dt = 1 / rate; this.a = dt / (rc + dt); }
  run(x) {
    if (this.type === "hp") this.prevOut = this.a * (this.prevOut + x - this.prevIn);
    else this.prevOut = this.prevOut + this.a * (x - this.prevOut);
    this.prevIn = x;
    return this.prevOut;
  }
}
