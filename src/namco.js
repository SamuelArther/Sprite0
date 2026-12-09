// Namco's own mapper chips:
//   Namco 129/163 (mapper 19): Megami Tensei II, Erika to Satoru no Yume Bouken, Rolling Thunder (J),
//     King of Kings, Final Lap...  The 163 has up to 8 extra wavetable sound channels.
//   Namco 175 / 340 (mapper 210): Famista '92, Wagan Land 2/3, Splatterhouse: Wanpaku Graffiti
// Written from the nesdev wiki pages "Namco 163", "Namco 163 audio" and "INES Mapper 210".
import { Mapper } from "./mapper-base.js";

// ---------------- Namco 129 / 163 ----------------
// Twelve 1KB "windows" ($8000-$DFFF, one register per $800) cover the 8 pattern table slots
// AND the 4 nametables, so a game can even show tiles from the cartridge's ROM as a background
// screen. Values $E0-$FF mean "use the console's own nametable RAM" instead.
//
// The sound: 128 bytes of RAM inside the chip hold both the waveforms (as 4-bit samples) and
// the channel settings. The chip has ONE sound output, so it plays the channels one at a time,
// switching every 15 CPU cycles. With all 8 on, each channel only gets 1/8 of the time (that's
// why 8-channel songs are quieter and buzz a bit on real hardware). We output what that
// fast switching averages out to.
export class Namco163 extends Mapper {
  constructor(cart) {
    super(cart);
    this.chrRegs = new Uint8Array(12); // 8 pattern slots + 4 nametables
    this.ciramForLow = true; this.ciramForHigh = true; // $E800 bits 6/7 (clear = $E0+ means CIRAM)
    this.ram = new Uint8Array(128);   // the chip's own RAM (sound + some games save here)
    this.ramAddr = 0; this.autoInc = false;
    this.protect = 0;                 // $F800: PRG RAM write protect
    this.irqCounter = 0; this.irqEnabled = false;
    this.soundOff = false;
    this.soundTimer = 0; this.soundCh = 7;
    this.chOut = new Float32Array(8); // each channel's latest output
    this.prgRegs = new Uint8Array(3);
    this.setPrg8(3, -1);
    this.chrRegs.fill(0xe0, 8); this.chrRegs[9] = this.chrRegs[11] = 0xe1;
  }
  cpuRead(addr) {
    if (addr >= 0x4800 && addr < 0x5000) {
      const v = this.ram[this.ramAddr];
      if (this.autoInc) this.ramAddr = (this.ramAddr + 1) & 0x7f;
      return v;
    }
    if (addr >= 0x5000 && addr < 0x5800) return this.irqCounter & 0xff;
    if (addr >= 0x5800 && addr < 0x6000) return (this.irqCounter >> 8) | (this.irqEnabled ? 0x80 : 0);
    return super.cpuRead(addr);
  }
  cpuWrite(addr, v) {
    if (addr < 0x6000) {
      if (addr >= 0x4800 && addr < 0x5000) { this.ram[this.ramAddr] = v; if (this.autoInc) this.ramAddr = (this.ramAddr + 1) & 0x7f; }
      else if (addr >= 0x5000 && addr < 0x5800) { this.irqCounter = (this.irqCounter & 0x7f00) | v; this.irq = false; }
      else if (addr >= 0x5800) { this.irqCounter = (this.irqCounter & 0xff) | ((v & 0x7f) << 8); this.irqEnabled = !!(v & 0x80); this.irq = false; }
      return;
    }
    if (addr < 0x8000) {
      // writes need $F800's top bits = %0100, and the 2KB piece's protect bit clear
      if ((this.protect & 0xf0) === 0x40 && !(this.protect & (1 << ((addr >> 11) & 3)))) super.cpuWrite(addr, v);
      return;
    }
    if (addr < 0xe000) { this.chrRegs[(addr - 0x8000) >> 11] = v; return; }
    switch (addr & 0xf800) {
      case 0xe000: this.setPrg8(0, v & 0x3f); this.soundOff = !!(v & 0x40); break;
      case 0xe800: this.setPrg8(1, v & 0x3f); this.ciramForLow = !(v & 0x40); this.ciramForHigh = !(v & 0x80); break;
      case 0xf000: this.setPrg8(2, v & 0x3f); break;
      case 0xf800: this.protect = v; this.ramAddr = v & 0x7f; this.autoInc = !!(v & 0x80); break;
    }
  }
  // a pattern-table slot: a CHR bank, or (values $E0+) one of the console's 2 nametable pages
  ppuRead(addr) {
    const r = this.chrRegs[addr >> 10];
    if (r >= 0xe0 && (addr & 0x1000 ? this.ciramForHigh : this.ciramForLow)) return this.ppu.vram[((r & 1) << 10) | (addr & 0x3ff)];
    return this.chr[((r * 0x400) % this.chr.length) + (addr & 0x3ff)];
  }
  ppuWrite(addr, v) {
    const r = this.chrRegs[addr >> 10];
    if (r >= 0xe0 && (addr & 0x1000 ? this.ciramForHigh : this.ciramForLow)) this.ppu.vram[((r & 1) << 10) | (addr & 0x3ff)] = v;
    else if (this.cart.chrIsRAM) this.chr[((r * 0x400) % this.chr.length) + (addr & 0x3ff)] = v;
  }
  ntRead(addr) {
    const r = this.chrRegs[8 + ((addr >> 10) & 3)];
    if (r >= 0xe0) return this.ppu.vram[((r & 1) << 10) | (addr & 0x3ff)];
    return this.chr[((r * 0x400) % this.chr.length) + (addr & 0x3ff)];
  }
  ntWrite(addr, v) {
    const r = this.chrRegs[8 + ((addr >> 10) & 3)];
    if (r >= 0xe0) this.ppu.vram[((r & 1) << 10) | (addr & 0x3ff)] = v;
    else if (this.cart.chrIsRAM) this.chr[((r * 0x400) % this.chr.length) + (addr & 0x3ff)] = v;
  }
  cpuClock() {
    // IRQ: counts up every cycle and stops at $7FFF, firing there
    if (this.irqEnabled && this.irqCounter < 0x7fff && ++this.irqCounter === 0x7fff) this.irq = true;
    // sound: one channel gets updated every 15 CPU cycles, going 7, 6, 5... down to the last active one
    if (++this.soundTimer < 15) return;
    this.soundTimer = 0;
    const active = ((this.ram[0x7f] >> 4) & 7) + 1;
    if (this.soundCh < 8 - active) this.soundCh = 7;
    this.updateChannel(this.soundCh);
    if (--this.soundCh < 8 - active) this.soundCh = 7;
  }
  updateChannel(c) {
    const m = this.ram, b = 0x40 + c * 8;
    const freq = m[b] | (m[b + 2] << 8) | ((m[b + 4] & 3) << 16);
    const length = (256 - (m[b + 4] & 0xfc)) << 16;
    let phase = m[b + 1] | (m[b + 3] << 8) | (m[b + 5] << 16);
    phase = (phase + freq) % length;
    m[b + 1] = phase & 0xff; m[b + 3] = (phase >> 8) & 0xff; m[b + 5] = phase >> 16;
    const idx = ((phase >> 16) + m[b + 6]) & 0xff;
    const sample = (m[idx >> 1] >> ((idx & 1) << 2)) & 0x0f; // 2 samples per byte, low half first
    this.chOut[c] = (sample - 8) * (m[b + 7] & 0x0f);
  }
  audioOut() {
    if (this.soundOff) return 0;
    const active = ((this.ram[0x7f] >> 4) & 7) + 1;
    let s = 0;
    for (let c = 8 - active; c < 8; c++) s += this.chOut[c];
    // level matched to hardware recordings: about 16dB louder than an APU pulse (real boards
    // range from about 12 to 19dB, depending on the game)
    return (s / active) * 0.00414;
  }
}

// ---------------- Namco 175 / 340 (mapper 210) ----------------
// The 163's banking without the sound, IRQ or nametable tricks. The 175 has save RAM and
// soldered mirroring; the 340 has no RAM but picks its mirroring with $E000 bits 6-7.
// NES 2.0 submapper 1 = 175, 2 = 340. Without that we guess from the header's RAM/battery.
export class Namco175 extends Mapper {
  constructor(cart) {
    super(cart);
    this.is340 = cart.submapper === 2 || (cart.submapper !== 1 && !cart.battery);
    this.ramOn = false;
    if (this.is340) this.hasPrgRam = false;
    this.setPrg8(3, -1);
  }
  cpuRead(addr) {
    if (addr >= 0x6000 && addr < 0x8000) return this.ramOn && this.hasPrgRam ? this.prgRam[addr & 0x7ff] : null; // 2KB, repeated
    return super.cpuRead(addr);
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) { if (addr >= 0x6000 && this.ramOn && this.hasPrgRam) this.prgRam[addr & 0x7ff] = v; return; }
    if (addr < 0xc000) { this.setChr1((addr - 0x8000) >> 11, v); return; }
    switch (addr & 0xf800) {
      case 0xc000: if (!this.is340) this.ramOn = !!(v & 1); break;
      case 0xe000: this.setPrg8(0, v & 0x3f); if (this.is340) this.mirroring = ["single0", "vertical", "single1", "horizontal"][v >> 6]; break;
      case 0xe800: this.setPrg8(1, v & 0x3f); break;
      case 0xf000: this.setPrg8(2, v & 0x3f); break;
    }
  }
}
