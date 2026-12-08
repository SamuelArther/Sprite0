// Bus: connects the CPU to everything else.
// When the CPU reads or writes an address, the bus decides WHERE that goes.
//
// NES CPU memory map:
//   $0000-$07FF  2KB of RAM (mirrored 4 times up to $1FFF)
//   $2000-$3FFF  PPU registers (graphics chip) - 8 of them, mirrored
//   $4000-$401F  APU (sound) + controllers
//   $6000-$7FFF  cartridge save RAM
//   $8000-$FFFF  cartridge ROM (the game code)

export class Bus {
  constructor(cart) {
    this.cart = cart;
    this.ram = new Uint8Array(2048);
    this.prgRam = new Uint8Array(8192);
    this.ppu = null; // plugged in later
  }

  read(addr) {
    if (addr < 0x2000) return this.ram[addr & 0x07ff];
    if (addr < 0x4000) return this.ppu ? this.ppu.readReg(addr & 7) : 0;
    if (addr < 0x4020) return 0; // sound + controllers: not built yet
    if (addr < 0x6000) return 0;
    if (addr < 0x8000) return this.prgRam[addr - 0x6000];
    // mapper 0: 16KB games repeat their code twice, 32KB games fill it
    const prg = this.cart.prg;
    return prg[(addr - 0x8000) % prg.length];
  }

  write(addr, value) {
    if (addr < 0x2000) this.ram[addr & 0x07ff] = value;
    else if (addr < 0x4000) this.ppu && this.ppu.writeReg(addr & 7, value);
    else if (addr < 0x4020) {
      /* sound + controllers: not built yet */
    } else if (addr >= 0x6000 && addr < 0x8000) this.prgRam[addr - 0x6000] = value;
    // writes to ROM do nothing on mapper 0
  }
}
