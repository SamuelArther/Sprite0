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
  }

  read(addr) {
    let v;
    if (addr < 0x2000) v = this.ram[addr & 0x07ff];
    else if (addr < 0x4000) v = this.ppu ? this.ppu.readReg(addr & 7) : this.openBus;
    else if (addr === 0x4016 || addr === 0x4017) {
      const pad = this.pads[addr & 1];
      v = (this.openBus & 0xe0) | (pad ? pad.read() : 0); // only bits 0-4 are driven
    } else if (addr === 0x4015) {
      v = this.apu ? (this.apu.readStatus() & 0xdf) | (this.openBus & 0x20) : this.openBus;
    } else if (addr < 0x4020) v = this.openBus;
    else {
      const m = this.mapper.cpuRead(addr);
      v = m === null || m === undefined ? this.openBus : m;
    }
    // $4015 is internal to the CPU chip, so reading it doesn't change open bus
    if (addr !== 0x4015) this.openBus = v;
    return v;
  }

  write(addr, v) {
    this.openBus = v;
    if (addr < 0x2000) this.ram[addr & 0x07ff] = v;
    else if (addr < 0x4000) { if (this.ppu) this.ppu.writeReg(addr & 7, v); }
    else if (addr === 0x4014) { if (this.cpu) this.cpu.dmaPage = v; } // OAM DMA
    else if (addr === 0x4016) { for (const p of this.pads) if (p) p.strobe(v & 1); }
    else if (addr < 0x4018) { if (this.apu) this.apu.writeReg(addr, v); }
    else if (addr >= 0x4020) this.mapper.cpuWrite(addr, v);
  }
}
