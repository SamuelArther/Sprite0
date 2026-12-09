// Bus: connects the CPU to everything else.
// When the CPU reads or writes an address, the bus decides WHERE that goes.
//
// NES CPU memory map:
//   $0000-$07FF  2KB of RAM (mirrored 4 times up to $1FFF)
//   $2000-$3FFF  PPU registers (graphics chip) - 8 of them, mirrored
//   $4000-$4017  APU (sound) + controllers + OAM DMA
//   $4020-$FFFF  the cartridge (mapper decides what's there)
//
// "Open bus": reading an address nothing answers returns whatever byte was
// last on the data bus. Some games (and lots of test ROMs) depend on that.

export class Bus {
  constructor(mapper) {
    this.mapper = mapper;
    this.ram = new Uint8Array(2048);
    this.openBus = 0;
    this.ppu = null;
    this.apu = null;
    this.cpu = null;
    this.pads = [null, null]; // controllers
    this.lateRead = false; // a PPU register read that finishes at the end of the CPU cycle
    // the address of the previous bus cycle. a controller only shifts to its next button when
    // the CPU STOPS reading its port, so back-to-back reads of $4016 (which happen when DMA
    // halts the CPU in the middle of one) only count as one read
    this.prevAddr = -1;
    this.padValue = 0; // what the port answered at the start of the current back-to-back run
    // the 2A03 actually has TWO data buses: the outside one (cartridge, RAM, PPU: "openBus") and
    // its own inside one. almost every access updates both, but: reading $4015 only updates the
    // inside bus, and DMA reads only update the outside bus. bit 5 of a $4015 read comes from
    // the inside bus (AccuracyCoin "Internal Data Bus" test)
    this.internalBus = 0;
    // $4016 writes go to a latch whose output pins (the controllers' strobe) only change when
    // a get cycle ends (AccuracyCoin "Controller Strobing")
    this.outLatch = 0; this.outPins = 0;
  }

  read(addr, dma = false) {
    this.lateRead = false;
    let v;
    if (addr < 0x2000) v = this.ram[addr & 0x07ff];
    else if (addr < 0x4000) { v = this.ppu ? this.ppu.readReg(addr & 7) : this.openBus; this.lateRead = !dma && this.ppu && this.ppu.lateReg !== 0; if (dma && this.ppu) this.ppu.lateReg = 0; }
    else if (addr === 0x4016 || addr === 0x4017) {
      const pad = this.pads[addr & 1];
      if (this.prevAddr !== addr) this.padValue = pad ? pad.read() : 0;
      v = (this.openBus & 0xe0) | this.padValue; // only bits 0-4 are driven
    } else if (addr === 0x4015) {
      v = this.apu ? (this.apu.readStatus() & 0xdf) | (this.internalBus & 0x20) : this.openBus;
    } else if (addr < 0x4020) v = this.openBus;
    else {
      const m = this.mapper.cpuRead(addr);
      v = m === null || m === undefined ? this.openBus : m;
    }
    // $4015 is inside the CPU chip, so reading it doesn't change the outside bus
    if (addr !== 0x4015) this.openBus = v;
    if (!dma) this.internalBus = v;
    this.prevAddr = addr;
    return v;
  }

  // finish a PPU register read at the end of the CPU's read cycle (see PPU.finishRead)
  finishRead(v) {
    this.lateRead = false;
    v = this.ppu.finishRead(v);
    this.openBus = this.internalBus = v;
    return v;
  }

  write(addr, v) {
    this.openBus = this.internalBus = v;
    this.prevAddr = -1;
    if (addr < 0x2000) this.ram[addr & 0x07ff] = v;
    else if (addr < 0x4000) { if (this.ppu) this.ppu.writeReg(addr & 7, v); }
    else if (addr === 0x4014) { if (this.cpu) this.cpu.dmaPage = v; } // OAM DMA
    else if (addr === 0x4016) this.outLatch = v;
    else if (addr < 0x4018) { if (this.apu) this.apu.writeReg(addr, v); }
    else if (addr >= 0x4020) this.mapper.cpuWrite(addr, v);
  }
  // called at the end of every get cycle: the $4016 latch reaches the controller port pins
  updateOutPins() {
    if (this.outPins === this.outLatch) { if (this.outPins & 1) for (const p of this.pads) if (p) p.strobe(1); return; }
    this.outPins = this.outLatch;
    for (const p of this.pads) if (p) p.strobe(this.outPins & 1);
  }
}
