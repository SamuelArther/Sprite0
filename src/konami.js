// Konami's VRC ("Virtual ROM Controller") chips. Konami made their own mappers instead of
// buying Nintendo's, so a lot of Famicom games use these:
//   VRC1  (mapper 75)           Ganbare Goemon!, King Kong 2, Exciting Boxing
//   VRC2  (mappers 22, 23, 25)  Ganbare Goemon 2, Contra (Japanese), Getsu Fuuma Den
//   VRC3  (mapper 73)           Salamander
//   VRC4  (mappers 21, 23, 25)  Gradius II, Ganbare Goemon Gaiden 2, Crisis Force, Teenage Mutant Ninja Turtles (Japanese)
//   VRC6  (mappers 24, 26)      Akumajou Densetsu (Castlevania III in Japan), Madara, Esper Dream 2  + 3 extra sound channels
//   VRC7  (mapper 85)           Lagrange Point (+ a 6-channel FM synthesizer), Tiny Toon Adventures 2
// Written from the nesdev wiki's descriptions of each chip.
import { Mapper } from "./mapper-base.js";

const MIRRORS = ["vertical", "horizontal", "single0", "single1"];

// The VRC IRQ counter (VRC4, VRC6, VRC7 share it). It counts up and fires when it passes $FF.
// "Scanline mode" fakes counting scanlines without watching the PPU: a prescaler counts
// 341 PPU dots worth of CPU cycles (3 dots per CPU cycle), which is exactly one scanline.
class VrcIrq {
  constructor() { this.latch = 0; this.counter = 0; this.prescaler = 341; this.enabled = false; this.enableAfterAck = false; this.cycleMode = false; this.irq = false; }
  writeControl(v) {
    this.enableAfterAck = !!(v & 1); this.enabled = !!(v & 2); this.cycleMode = !!(v & 4);
    if (this.enabled) { this.counter = this.latch; this.prescaler = 341; }
    this.irq = false;
  }
  ack() { this.irq = false; this.enabled = this.enableAfterAck; }
  clock() {
    if (!this.enabled) return;
    if (this.cycleMode) this.count();
    else { this.prescaler -= 3; if (this.prescaler <= 0) { this.prescaler += 341; this.count(); } }
  }
  count() { if (this.counter === 0xff) { this.counter = this.latch; this.irq = true; } else this.counter++; }
}

// ---------------- VRC1 (mapper 75) ----------------
// Three 8KB PRG banks, two 4KB CHR banks (with a 5th bit kept in $9000).
export class VRC1 extends Mapper {
  constructor(cart) {
    super(cart); this.noRamUnlessHeaderSays();
    this.chrLo = new Uint8Array(2); this.chrHi0 = 0; this.chrHi1 = 0; this.setPrg8(3, -1);
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    switch (addr & 0xf000) {
      case 0x8000: this.setPrg8(0, v & 0x0f); break;
      case 0x9000:
        if (this.cart.mirroring !== "four") this.mirroring = v & 1 ? "horizontal" : "vertical";
        this.chrHi0 = (v >> 1) & 1; this.chrHi1 = (v >> 2) & 1; this.updateChr(); break;
      case 0xa000: this.setPrg8(1, v & 0x0f); break;
      case 0xc000: this.setPrg8(2, v & 0x0f); break;
      case 0xe000: this.chrLo[0] = v & 0x0f; this.updateChr(); break;
      case 0xf000: this.chrLo[1] = v & 0x0f; this.updateChr(); break;
    }
  }
  updateChr() { this.setChr4(0, this.chrLo[0] | (this.chrHi0 << 4)); this.setChr4(1, this.chrLo[1] | (this.chrHi1 << 4)); }
}

// ---------------- VRC2 / VRC4 (mappers 21, 22, 23, 25) ----------------
// Each board wired the chip's two register-select pins to different CPU address lines,
// which is why one chip got four mapper numbers. We listen to both wirings at once
// (games only ever use one), like most emulators.
//   21: VRC4a (A1,A2) + VRC4c (A6,A7)      22: VRC2a (A1,A0)
//   23: VRC2b/VRC4f (A0,A1) + VRC4e (A2,A3) 25: VRC2c/VRC4b (A1,A0) + VRC4d (A3,A2)
// VRC2 is the smaller chip: no IRQ, no PRG mode bit, 1-bit mirroring, and a 1-bit
// "microwire" latch at $6000 used by games with no save RAM.
const PIN_WIRING = {
  21: [[0x02, 0x40], [0x04, 0x80]], // [lines that drive select bit 0], [lines that drive select bit 1]
  22: [[0x02], [0x01]],
  23: [[0x01, 0x04], [0x02, 0x08]],
  25: [[0x02, 0x08], [0x01, 0x04]],
};
export class VRC24 extends Mapper {
  constructor(cart) {
    super(cart);
    const m = cart.mapper, sub = cart.submapper;
    this.pins = PIN_WIRING[m];
    // NES 2.0 submappers pin down the exact wiring (and VRC2 vs VRC4)
    if (cart.nes2 && sub) {
      const exact = { 21: { 1: [[0x02], [0x04]], 2: [[0x40], [0x80]] }, 23: { 1: [[0x01], [0x02]], 2: [[0x04], [0x08]], 3: [[0x01], [0x02]] },
        25: { 1: [[0x02], [0x01]], 2: [[0x08], [0x04]], 3: [[0x02], [0x01]] } }[m]?.[sub];
      if (exact) this.pins = exact;
    }
    this.vrc2 = m === 22 || (cart.nes2 && sub === 3 && (m === 23 || m === 25));
    this.chrShift = m === 22 ? 1 : 0; // VRC2a ignores the lowest CHR bank bit
    if (this.vrc2) this.noRamUnlessHeaderSays();
    this.prg0 = 0; this.prg1 = 0; this.swapMode = false; this.chrRegs = new Uint16Array(8);
    this.latch6000 = 0;
    this.irqUnit = new VrcIrq();
    this.updatePrg(); this.updateChr();
  }
  reg(addr) {
    let r = 0;
    for (const a of this.pins[0]) if (addr & a) r |= 1;
    for (const a of this.pins[1]) if (addr & a) r |= 2;
    return r;
  }
  cpuRead(addr) {
    if (addr >= 0x6000 && addr < 0x7000 && this.vrc2 && !this.hasPrgRam) return 0x60 | this.latch6000; // upper bits: open bus (the $6x high byte)
    return super.cpuRead(addr);
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) {
      if (addr >= 0x6000 && addr < 0x7000 && this.vrc2 && !this.hasPrgRam) { this.latch6000 = v & 1; return; }
      return super.cpuWrite(addr, v);
    }
    const r = this.reg(addr);
    switch (addr & 0xf000) {
      case 0x8000: this.prg0 = v & 0x1f; this.updatePrg(); break;
      case 0x9000:
        if (this.vrc2) { this.mirroring = v & 1 ? "horizontal" : "vertical"; break; }
        if (r === 0) this.mirroring = MIRRORS[v & 3];
        else if (r === 2) { this.swapMode = !!(v & 2); this.updatePrg(); }
        break;
      case 0xa000: this.prg1 = v & 0x1f; this.updatePrg(); break;
      case 0xb000: case 0xc000: case 0xd000: case 0xe000: {
        // two registers per 1KB bank: the low 4 bits, then the high bits
        const bank = ((addr >> 12) - 0xb) * 2 + (r >> 1);
        const old = this.chrRegs[bank];
        this.chrRegs[bank] = r & 1 ? (old & 0x0f) | ((v & 0x1f) << 4) : (old & 0x1f0) | (v & 0x0f);
        this.updateChr();
        break;
      }
      case 0xf000:
        if (this.vrc2) break;
        if (r === 0) this.irqUnit.latch = (this.irqUnit.latch & 0xf0) | (v & 0x0f);
        else if (r === 1) this.irqUnit.latch = (this.irqUnit.latch & 0x0f) | ((v & 0x0f) << 4);
        else if (r === 2) this.irqUnit.writeControl(v);
        else this.irqUnit.ack();
        this.irq = this.irqUnit.irq;
        break;
    }
  }
  updatePrg() {
    // swap mode moves the switchable bank from $8000 to $C000 (and the 2nd-to-last bank to $8000)
    if (this.swapMode) { this.setPrg8(0, -2); this.setPrg8(2, this.prg0); }
    else { this.setPrg8(0, this.prg0); this.setPrg8(2, -2); }
    this.setPrg8(1, this.prg1); this.setPrg8(3, -1);
  }
  updateChr() { for (let i = 0; i < 8; i++) this.setChr1(i, this.chrRegs[i] >> this.chrShift); }
  cpuClock() { if (!this.vrc2) { this.irqUnit.clock(); this.irq = this.irqUnit.irq; } }
}

// ---------------- VRC3 (mapper 73) ----------------
// One 16KB PRG register and a 16-bit (or 8-bit) IRQ counter that counts CPU cycles up to $FFFF.
export class VRC3 extends Mapper {
  constructor(cart) {
    super(cart);
    this.irqLatch = 0; this.irqCounter = 0; this.irqEnabled = false; this.irqAfterAck = false; this.irq8bit = false;
    this.setPrg16(0, 0); this.setPrg16(1, -1);
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    const nib = v & 0x0f;
    switch (addr & 0xf000) {
      case 0x8000: this.irqLatch = (this.irqLatch & 0xfff0) | nib; break;
      case 0x9000: this.irqLatch = (this.irqLatch & 0xff0f) | (nib << 4); break;
      case 0xa000: this.irqLatch = (this.irqLatch & 0xf0ff) | (nib << 8); break;
      case 0xb000: this.irqLatch = (this.irqLatch & 0x0fff) | (nib << 12); break;
      case 0xc000:
        this.irqAfterAck = !!(v & 1); this.irqEnabled = !!(v & 2); this.irq8bit = !!(v & 4);
        if (this.irqEnabled) this.irqCounter = this.irqLatch;
        this.irq = false; break;
      case 0xd000: this.irq = false; this.irqEnabled = this.irqAfterAck; break;
      case 0xf000: this.setPrg16(0, v & 7); break;
    }
  }
  cpuClock() {
    if (!this.irqEnabled) return;
    if (this.irq8bit) {
      // 8-bit mode: only the low byte counts; the high byte stays put
      const lo = (this.irqCounter + 1) & 0xff;
      this.irqCounter = (this.irqCounter & 0xff00) | lo;
      if (lo === 0) { this.irqCounter = (this.irqCounter & 0xff00) | (this.irqLatch & 0xff); this.irq = true; }
    } else if (++this.irqCounter > 0xffff) { this.irqCounter = this.irqLatch; this.irq = true; }
  }
}

// ---------------- VRC6 (mappers 24, 26) ----------------
// 16KB + 8KB PRG banks, eight 1KB CHR banks (or 2KB modes), VRC IRQ, and three extra sound
// channels: two pulse waves with 8 duty settings (and a "just output the volume" mode that
// games used to play samples), and a sawtooth wave. Mapper 26 (Madara, Esper Dream 2)
// swaps the A0/A1 address lines.
export class VRC6 extends Mapper {
  constructor(cart) {
    super(cart);
    this.swapLines = cart.mapper === 26;
    this.chrRegs = new Uint8Array(8); this.bankMode = 0;
    this.irqUnit = new VrcIrq();
    // sound: pulses (index 0, 1) and saw
    this.pVol = new Uint8Array(2); this.pDuty = new Uint8Array(2); this.pDigital = new Uint8Array(2);
    this.pPeriod = new Uint16Array(2); this.pEnabled = new Uint8Array(2); this.pTimer = new Int32Array(2); this.pStep = new Uint8Array(2);
    this.sRate = 0; this.sPeriod = 0; this.sEnabled = false; this.sTimer = 0; this.sStep = 0; this.sAcc = 0;
    this.halt = false; this.freqShift = 0;
    this.setPrg16(0, 0); this.setPrg8(2, 0); this.setPrg8(3, -1);
    this.updateChr();
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) { if (this.bankMode & 0x80 || !this.cart.nes2) super.cpuWrite(addr, v); return; }
    let r = addr & 3;
    if (this.swapLines) r = ((r & 1) << 1) | (r >> 1);
    switch (addr & 0xf000) {
      case 0x8000: this.setPrg16(0, v & 0x0f); break;
      case 0x9000: if (r === 3) { this.halt = !!(v & 1); this.freqShift = v & 4 ? 8 : v & 2 ? 4 : 0; } else this.writePulse(0, r, v); break;
      case 0xa000: if (r < 3) this.writePulse(1, r, v); break;
      case 0xb000:
        if (r === 0) this.sRate = v & 0x3f;
        else if (r === 1) this.sPeriod = (this.sPeriod & 0xf00) | v;
        else if (r === 2) { this.sPeriod = (this.sPeriod & 0xff) | ((v & 0x0f) << 8); this.sEnabled = !!(v & 0x80); if (!this.sEnabled) { this.sStep = 0; this.sAcc = 0; } }
        else { this.bankMode = v; this.updateChr(); }
        break;
      case 0xc000: this.setPrg8(2, v & 0x1f); break;
      case 0xd000: this.chrRegs[r] = v; this.updateChr(); break;
      case 0xe000: this.chrRegs[4 + r] = v; this.updateChr(); break;
      case 0xf000:
        if (r === 0) this.irqUnit.latch = v;
        else if (r === 1) this.irqUnit.writeControl(v);
        else if (r === 2) this.irqUnit.ack();
        this.irq = this.irqUnit.irq;
        break;
    }
  }
  updateChr() {
    const r = this.chrRegs, m = this.bankMode;
    // with bit 5 set (what games use), 2KB banks take their lowest bit from the PPU address
    const two = (slot, reg) => { const b = m & 0x20 ? reg & 0xfe : reg; this.setChr1(slot, b); this.setChr1(slot + 1, m & 0x20 ? b | 1 : b); };
    switch (m & 3) {
      case 0: for (let i = 0; i < 8; i++) this.setChr1(i, r[i]); break;
      case 1: for (let i = 0; i < 4; i++) two(i * 2, r[i]); break;
      default: for (let i = 0; i < 4; i++) this.setChr1(i, r[i]); two(4, r[4]); two(6, r[5]); break;
    }
    // mirroring comes from the same register (the chip can also map CHR ROM as nametables;
    // no licensed game does that)
    if (this.cart.mirroring !== "four") this.mirroring = MIRRORS[(m >> 2) & 3];
  }
  writePulse(i, r, v) {
    if (r === 0) { this.pVol[i] = v & 0x0f; this.pDuty[i] = (v >> 4) & 7; this.pDigital[i] = v >> 7; }
    else if (r === 1) this.pPeriod[i] = (this.pPeriod[i] & 0xf00) | v;
    else { this.pPeriod[i] = (this.pPeriod[i] & 0xff) | ((v & 0x0f) << 8); this.pEnabled[i] = v >> 7; if (!this.pEnabled[i]) this.pStep[i] = 15; }
  }
  cpuClock() {
    this.irqUnit.clock(); this.irq = this.irqUnit.irq;
    if (this.halt) return;
    const sh = this.freqShift;
    for (let i = 0; i < 2; i++) {
      if (!this.pEnabled[i]) continue;
      if (--this.pTimer[i] < 0) { this.pTimer[i] = this.pPeriod[i] >> sh; this.pStep[i] = (this.pStep[i] - 1) & 15; }
    }
    if (this.sEnabled && --this.sTimer < 0) {
      this.sTimer = this.sPeriod >> sh;
      // the saw adds its rate every other step, and starts over after 7 adds (14 steps)
      if (++this.sStep === 14) { this.sStep = 0; this.sAcc = 0; }
      else if (!(this.sStep & 1)) this.sAcc = (this.sAcc + this.sRate) & 0xff;
    }
  }
  audioOut() {
    let s = 0;
    for (let i = 0; i < 2; i++) if (this.pEnabled[i] && (this.pDigital[i] || this.pStep[i] <= this.pDuty[i])) s += this.pVol[i];
    if (this.sEnabled) s += this.sAcc >> 3;
    // 0..61. one VRC6 pulse at full volume is about as loud as one APU pulse at full volume
    return s * 0.0098;
  }
}

// ---------------- VRC7 (mapper 85) ----------------
// Banking like the others, plus (on Lagrange Point's board) a 6-channel FM synthesizer: a
// cut-down Yamaha YM2413 (OPLL), the same kind of chip as an FM sound card or a Sega Master
// System's FM unit. Tiny Toon Adventures 2's board (VRC7b) wires A3 instead of A4 and has no sound.
export class VRC7 extends Mapper {
  constructor(cart) {
    super(cart);
    this.irqUnit = new VrcIrq();
    this.control = 0;
    this.fm = new OPLL();
    this.fmDiv = 0; this.fmOut = 0;
    this.setPrg8(3, -1);
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) { if (this.control & 0x80) super.cpuWrite(addr, v); return; }
    const hi = (addr & 0x18) !== 0; // the "second register" line: A4 on VRC7a, A3 on VRC7b
    switch (addr & 0xf000) {
      case 0x8000: this.setPrg8(hi ? 1 : 0, v & 0x3f); break;
      case 0x9000:
        if ((addr & 0x38) === 0) this.setPrg8(2, v & 0x3f);
        else if ((addr & 0x30) === 0x10) this.fm.select = v;   // $9010: sound register number
        else if ((addr & 0x30) === 0x30) this.fm.write(v);     // $9030: sound register value
        break;
      case 0xa000: this.setChr1(hi ? 1 : 0, v); break;
      case 0xb000: this.setChr1(hi ? 3 : 2, v); break;
      case 0xc000: this.setChr1(hi ? 5 : 4, v); break;
      case 0xd000: this.setChr1(hi ? 7 : 6, v); break;
      case 0xe000:
        if (hi) this.irqUnit.latch = v;
        else { this.control = v; if (this.cart.mirroring !== "four") this.mirroring = MIRRORS[v & 3]; } // bit 6 mutes the sound (it keeps running)
        break;
      case 0xf000:
        if (hi) this.irqUnit.ack(); else this.irqUnit.writeControl(v);
        this.irq = this.irqUnit.irq;
        break;
    }
  }
  cpuRead(addr) {
    if (addr >= 0x6000 && addr < 0x8000 && !(this.control & 0x80)) return null;
    return super.cpuRead(addr);
  }
  cpuClock() {
    this.irqUnit.clock(); this.irq = this.irqUnit.irq;
    // the FM chip makes one new sample every 36 CPU cycles (3.58MHz / 72 = 49716Hz)
    if (++this.fmDiv === 36) { this.fmDiv = 0; this.fmOut = this.control & 0x40 ? 0 : this.fm.sample(); }
  }
  audioOut() { return this.fmOut; }
}

// ======================= the VRC7's FM synthesizer =======================
// How FM works: every channel has two "operators", each a sine wave with its own volume
// envelope. The first one (the modulator) isn't heard: it wobbles the PHASE of the second
// one (the carrier), which is what you hear. Wobbling fast adds overtones, so two plain sine
// waves can sound like a piano, a trumpet, a bass... Each sound recipe is a "patch" of 8 bytes.
// The chip has 15 patches built in, plus one the game can write itself (patch 0).
//
// Envelopes work in decibels (that's how the chip does it too: everything is a logarithm,
// added up, then turned back into a level). An envelope goes:
//   attack (getting louder) -> decay (down to the sustain level) -> sustain -> release (key off)
// This is a careful model of the chip's behavior from the nesdev wiki's VRC7 audio page, not
// a gate-by-gate copy, so individual samples won't match a real chip bit-for-bit.
const VRC7_PATCHES = [
  [0, 0, 0, 0, 0, 0, 0, 0], // 0: the game's own
  [0x03, 0x21, 0x05, 0x06, 0xe8, 0x81, 0x42, 0x27], // 1 buzzy bell
  [0x13, 0x41, 0x14, 0x0d, 0xd8, 0xf6, 0x23, 0x12], // 2 guitar
  [0x11, 0x11, 0x08, 0x08, 0xfa, 0xb2, 0x20, 0x12], // 3 wurly
  [0x31, 0x61, 0x0c, 0x07, 0xa8, 0x64, 0x61, 0x27], // 4 flute
  [0x32, 0x21, 0x1e, 0x06, 0xe1, 0x76, 0x01, 0x28], // 5 clarinet
  [0x02, 0x01, 0x06, 0x00, 0xa3, 0xe2, 0xf4, 0xf4], // 6 synth
  [0x21, 0x61, 0x1d, 0x07, 0x82, 0x81, 0x11, 0x07], // 7 trumpet
  [0x23, 0x21, 0x22, 0x17, 0xa2, 0x72, 0x01, 0x17], // 8 organ
  [0x35, 0x11, 0x25, 0x00, 0x40, 0x73, 0x72, 0x01], // 9 bells
  [0xb5, 0x01, 0x0f, 0x0f, 0xa8, 0xa5, 0x51, 0x02], // 10 vibes
  [0x17, 0xc1, 0x24, 0x07, 0xf8, 0xf8, 0x22, 0x12], // 11 vibraphone
  [0x71, 0x23, 0x11, 0x06, 0x65, 0x74, 0x18, 0x16], // 12 tutti
  [0x01, 0x02, 0xd3, 0x05, 0xc9, 0x95, 0x03, 0x02], // 13 fretless
  [0x61, 0x63, 0x0c, 0x00, 0x94, 0xc0, 0x33, 0xf6], // 14 synth bass
  [0x21, 0x72, 0x0d, 0x00, 0xc1, 0xd5, 0x56, 0x06], // 15 sweep
];
const MULTI = [0.5, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 10, 12, 12, 15, 15];
// key scale level: how much quieter high notes get (in dB, for octave 7), indexed by the top 4 bits of F
const KSL_DB = [0, 18, 24, 27.75, 30, 32.25, 33.75, 35.25, 36, 37.5, 38.25, 39, 39.75, 40.5, 41.25, 42];
const KSL_SCALE = [0, 0.5, 1, 2]; // 0, 1.5, 3, 6 dB per octave
const RATE = 49716;
const ATTACK = 0, DECAY = 1, SUSTAIN = 2, RELEASE = 3, OFF = 4;
const MAX_ATT = 48; // the envelope runs from 0dB (loudest) to 48dB (silent)
// how fast an envelope moves at "effective rate" 4..63, in dB per sample. one rate step
// = 2x faster every 4 steps (the slowest decay takes about 20 seconds to fall 48dB)
const dbPerSample = (rate) => (rate < 4 ? 0 : (2.444 * Math.pow(2, (Math.min(rate, 60) >> 2) - 1) * (1 + (rate & 3) / 4)) / RATE);

class Operator {
  constructor() { this.phase = 0; this.env = MAX_ATT; this.stage = OFF; this.out = 0; this.prevOut = 0; }
}

export class OPLL {
  constructor() {
    this.select = 0;
    this.custom = new Uint8Array(8);
    this.fnum = new Uint16Array(6); this.block = new Uint8Array(6);
    this.keyOn = new Uint8Array(6); this.sustainOn = new Uint8Array(6);
    this.instrument = new Uint8Array(6); this.volume = new Uint8Array(6);
    this.ops = Array.from({ length: 12 }, () => new Operator()); // [mod, car] per channel
    this.amPhase = 0; this.vibPhase = 0;
  }
  reset() {
    for (const op of this.ops) { op.stage = OFF; op.env = MAX_ATT; op.out = op.prevOut = 0; }
    this.keyOn.fill(0);
  }
  write(v) {
    const r = this.select;
    if (r < 8) { this.custom[r] = v; return; }
    const ch = r & 0x0f;
    if (ch > 5) return;
    switch (r & 0xf0) {
      case 0x10: this.fnum[ch] = (this.fnum[ch] & 0x100) | v; break;
      case 0x20: {
        this.fnum[ch] = (this.fnum[ch] & 0xff) | ((v & 1) << 8);
        this.block[ch] = (v >> 1) & 7;
        this.sustainOn[ch] = (v >> 5) & 1;
        const on = (v >> 4) & 1;
        if (on && !this.keyOn[ch]) {
          // key on: both operators restart their wave and begin the attack
          for (const op of [this.ops[ch * 2], this.ops[ch * 2 + 1]]) { op.phase = 0; op.stage = ATTACK; }
        } else if (!on && this.keyOn[ch]) {
          // key off: only the carrier (the part you hear) goes into release
          const car = this.ops[ch * 2 + 1];
          if (car.stage !== OFF) car.stage = RELEASE;
        }
        this.keyOn[ch] = on;
        break;
      }
      case 0x30: this.instrument[ch] = v >> 4; this.volume[ch] = v & 0x0f; break;
    }
  }
  patch(ch) { return this.instrument[ch] ? VRC7_PATCHES[this.instrument[ch]] : this.custom; }

  // one 49716Hz sample from all 6 channels
  sample() {
    // tremolo (AM, about 3.7Hz, up to 4.8dB) and vibrato (PM, about 6.4Hz) shared by every channel
    this.amPhase = (this.amPhase + 3.7 / RATE) % 1;
    this.vibPhase = (this.vibPhase + 6.4 / RATE) % 1;
    const amDb = (1 - Math.cos(this.amPhase * 2 * Math.PI)) * 2.4;
    const vibStep = [0, 1, 2, 1, 0, -1, -2, -1][(this.vibPhase * 8) | 0];
    let mix = 0;
    for (let ch = 0; ch < 6; ch++) {
      const p = this.patch(ch);
      const fnum = this.fnum[ch], block = this.block[ch];
      const mod = this.ops[ch * 2], car = this.ops[ch * 2 + 1];
      const keyScale = (block << 1) | (fnum >> 8); // 0..15: higher notes = faster envelopes
      const kslBase = Math.max(0, KSL_DB[fnum >> 5] - 6 * (7 - block));
      // ---- modulator ----
      this.stepEnvelope(mod, p[0], p[4], p[6], keyScale, ch, false);
      const modAtt = mod.env + (p[2] & 0x3f) * 0.75 + kslBase * KSL_SCALE[p[2] >> 6] + (p[0] & 0x80 ? amDb : 0);
      const fb = p[3] & 7;
      const feedback = fb ? ((mod.out + mod.prevOut) / 2) * Math.pow(2, fb - 7) * 2 : 0; // in wave cycles
      mod.phase = (mod.phase + this.step(fnum, block, p[0], vibStep)) % 1;
      mod.prevOut = mod.out;
      mod.out = this.wave(mod.phase + feedback, p[3] & 0x08, modAtt);
      // ---- carrier ----
      this.stepEnvelope(car, p[1], p[5], p[7], keyScale, ch, true);
      const carAtt = car.env + this.volume[ch] * 3 + kslBase * KSL_SCALE[p[3] >> 6] + (p[1] & 0x80 ? amDb : 0);
      car.phase = (car.phase + this.step(fnum, block, p[1], vibStep)) % 1;
      // the modulator's output (-1..1) moves the carrier's phase by up to 4 whole cycles
      car.out = this.wave(car.phase + mod.out * 4, p[3] & 0x10, carAtt);
      mix += car.out;
    }
    // level matched to hardware recordings: a full-volume VRC7 tone is about 11dB louder than an APU pulse
    return mix * 0.292;
  }
  // how far through its wave an operator moves per sample (with vibrato if the patch asks)
  step(fnum, block, flags, vibStep) {
    const f = flags & 0x40 ? fnum + vibStep * (fnum >> 7) : fnum;
    return (f * Math.pow(2, block) * MULTI[flags & 0x0f]) / (1 << 19);
  }
  // a sine wave (or just its top half: "rectified"), turned down by att decibels
  wave(phase, rectified, att) {
    if (att >= MAX_ATT + 60) return 0;
    let s = Math.sin(2 * Math.PI * phase);
    if (rectified && s < 0) s = 0;
    return s * Math.pow(10, -att / 20);
  }
  stepEnvelope(op, flags, ad, sr, keyScale, ch, isCarrier) {
    const rks = flags & 0x10 ? keyScale : keyScale >> 2;
    const rate = (r) => (r ? Math.min(63, r * 4 + rks) : 0);
    const sustainDb = (sr >> 4) * 3;
    const percussive = !(flags & 0x20); // patch's envelope type bit: 0 = the note dies away by itself
    switch (op.stage) {
      case ATTACK: {
        const r = rate(ad >> 4);
        if (r >= 60) op.env = 0;
        else if (r >= 4) op.env -= (op.env + 1.5) * dbPerSample(r) * 0.5; // attack curves in fast, then eases
        if (op.env <= 0) { op.env = 0; op.stage = DECAY; }
        break;
      }
      case DECAY:
        op.env += dbPerSample(rate(ad & 0x0f));
        if (op.env >= sustainDb) { op.env = sustainDb; op.stage = SUSTAIN; }
        break;
      case SUSTAIN:
        // a held note stays put; a percussive one keeps fading at the release rate
        if (percussive) op.env += dbPerSample(rate(sr & 0x0f));
        break;
      case RELEASE: {
        // after key off: the channel's sustain bit forces a slow release (rate 5),
        // otherwise the patch's release rate (percussive patches use rate 7)
        const r = isCarrier && this.sustainOn[ch] ? 5 : !percussive ? sr & 0x0f : 7;
        op.env += dbPerSample(rate(r));
        break;
      }
      default: op.env = MAX_ATT;
    }
    if (op.env >= MAX_ATT) { op.env = MAX_ATT; if (op.stage === RELEASE) op.stage = OFF; }
  }
}
