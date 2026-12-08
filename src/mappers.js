// Mappers: the chip on the cartridge that decides what the CPU and PPU see.
//
// Every mapper uses the same banking system underneath:
//   PRG: 4 slots of 8KB covering $8000-$FFFF
//   CHR: 8 slots of 1KB covering PPU $0000-$1FFF
// A mapper just decides which chunk of the ROM goes in each slot.
//
// Interface the rest of the emulator uses:
//   cpuRead(addr) / cpuWrite(addr, v)   $4020-$FFFF (return null = nothing there, open bus)
//   ppuRead(addr) / ppuWrite(addr, v)   PPU $0000-$1FFF
//   ntBank(addr)                        which 1KB nametable page PPU $2000-$2FFF uses
//   irq                                 true while the cart pulls the IRQ line
// Unknown mappers throw a clear error instead of crashing later.

class Mapper {
  constructor(cart) {
    this.cart = cart;
    this.prg = cart.prg;
    this.chr = cart.chr;
    this.prgRam = new Uint8Array(8192);
    this.prgRamEnabled = true;
    this.irq = false;
    this.mirroring = cart.mirroring;
    this.prgSlots = new Int32Array(4); // byte offset into PRG for each 8KB slot
    this.chrSlots = new Int32Array(8); // byte offset into CHR for each 1KB slot
    this.cpuCycles = () => 0;          // the NES plugs in the CPU cycle counter
    this.setPrg32(0);
    this.setChr8(0);
  }

  // ---- banking helpers (bank numbers wrap around the ROM size, like real carts) ----
  prgBanks(size) { return Math.max(1, this.prg.length / size); }
  chrBanks(size) { return Math.max(1, this.chr.length / size); }
  setPrg8(slot, bank) { this.prgSlots[slot] = ((bank % this.prgBanks(0x2000)) + this.prgBanks(0x2000)) % this.prgBanks(0x2000) * 0x2000 % this.prg.length; }
  setPrg16(half, bank) { const n = this.prgBanks(0x4000); bank = ((bank % n) + n) % n; this.setPrg8(half * 2, bank * 2); this.setPrg8(half * 2 + 1, bank * 2 + 1); }
  setPrg32(bank) { this.setPrg16(0, bank * 2); this.setPrg16(1, bank * 2 + 1); }
  setChr1(slot, bank) { const n = this.chrBanks(0x400); this.chrSlots[slot] = (((bank % n) + n) % n) * 0x400; }
  setChr4(half, bank) { for (let i = 0; i < 4; i++) this.setChr1(half * 4 + i, bank * 4 + i); }
  setChr8(bank) { for (let i = 0; i < 8; i++) this.setChr1(i, bank * 8 + i); }

  cpuRead(addr) {
    if (addr >= 0x8000) return this.prg[this.prgSlots[(addr >> 13) & 3] + (addr & 0x1fff)];
    if (addr >= 0x6000) return this.prgRamEnabled ? this.prgRam[addr - 0x6000] : null;
    return null;
  }
  cpuWrite(addr, v) {
    if (addr >= 0x6000 && addr < 0x8000 && this.prgRamEnabled) this.prgRam[addr - 0x6000] = v;
  }
  ppuRead(addr) { return this.chr[this.chrSlots[addr >> 10] + (addr & 0x3ff)]; }
  ppuWrite(addr, v) { if (this.cart.chrIsRAM) this.chr[this.chrSlots[addr >> 10] + (addr & 0x3ff)] = v; }
  ntBank(addr) {
    const page = (addr >> 10) & 3; // which of the 4 logical screens
    switch (this.mirroring) {
      case "vertical": return page & 1;    // A B / A B
      case "horizontal": return page >> 1; // A A / B B
      case "single0": return 0;
      case "single1": return 1;
      default: return page;                // four-screen
    }
  }
  // what the ROM itself would put on the bus (for carts with "bus conflicts")
  romByte(addr) { return this.cpuRead(addr); }
}

// Mapper 0, NROM: no bank switching. SMB1, Donkey Kong, Excitebike, Ice Climber...
class NROM extends Mapper {}

// Mapper 1, MMC1: Zelda, Metroid, Mega Man 2, Final Fantasy...
// Registers are written 1 bit at a time through a 5-bit shift register.
class MMC1 extends Mapper {
  constructor(cart) {
    super(cart);
    this.shift = 0x10; this.control = 0x0c; this.chr0 = 0; this.chr1 = 0; this.prgReg = 0;
    this.lastWriteCycle = -10;
    this.update();
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    // the MMC1 ignores a write on the cycle right after another one
    // (instructions like INC write twice in a row, only the first counts)
    const cyc = this.cpuCycles();
    const back2back = cyc - this.lastWriteCycle === 1;
    this.lastWriteCycle = cyc;
    if (back2back) return;
    if (v & 0x80) { this.shift = 0x10; this.control |= 0x0c; this.update(); return; }
    const full = this.shift & 1;
    this.shift = (this.shift >> 1) | ((v & 1) << 4);
    if (!full) return;
    const val = this.shift;
    this.shift = 0x10;
    switch ((addr >> 13) & 3) {
      case 0: this.control = val; break;
      case 1: this.chr0 = val; break;
      case 2: this.chr1 = val; break;
      case 3: this.prgReg = val; break;
    }
    this.update();
  }
  update() {
    this.mirroring = ["single0", "single1", "vertical", "horizontal"][this.control & 3];
    // 512KB boards (SUROM) use a CHR register bit to pick which 256KB half of PRG
    const outer = this.prg.length > 0x40000 ? (this.chr0 & 0x10) : 0;
    const bank = (this.prgReg & 0x0f) | outer;
    switch ((this.control >> 2) & 3) {
      case 0: case 1: this.setPrg16(0, bank & ~1); this.setPrg16(1, bank | 1); break; // 32KB
      case 2: this.setPrg16(0, outer); this.setPrg16(1, bank); break;              // fix first
      case 3: this.setPrg16(0, bank); this.setPrg16(1, outer | 0x0f); break;       // fix last
    }
    if (this.control & 0x10) { this.setChr4(0, this.chr0); this.setChr4(1, this.chr1); }
    else this.setChr8(this.chr0 >> 1);
    this.prgRamEnabled = !(this.prgReg & 0x10);
  }
}

// Mapper 2, UxROM: Mega Man, Castlevania, Contra, DuckTales. 16KB switchable + last 16KB fixed
class UxROM extends Mapper {
  constructor(cart) { super(cart); this.setPrg16(0, 0); this.setPrg16(1, -1); }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    v &= this.romByte(addr); // bus conflict: the ROM drives the bus at the same time
    this.setPrg16(0, v);
  }
}

// Mapper 3, CNROM: Arkanoid, Gradius, Paperboy. switches 8KB of graphics
class CNROM extends Mapper {
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    v &= this.romByte(addr);
    this.setChr8(v);
  }
}


// Mapper 4, MMC3: Super Mario Bros. 3, Kirby's Adventure, Mega Man 3-6, Batman...
// Fine-grained banking plus a scanline counter that fires an IRQ (SMB3's status bar split).
// The counter is clocked by the PPU's address line A12 going low -> high, which happens
// once per scanline when sprites and background use different pattern tables.
class MMC3 extends Mapper {
  constructor(cart) {
    super(cart);
    this.regs = new Uint8Array(8); this.select = 0;
    this.irqLatch = 0; this.irqCounter = 0; this.irqReload = false; this.irqEnabled = false;
    this.a12 = 0; this.a12LowSince = 0;
    this.ppuTime = () => 0; // PPU dot counter, plugged in by the NES
    this.update();
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    const odd = addr & 1;
    switch (addr & 0xe000) {
      case 0x8000: if (odd) this.regs[this.select & 7] = v; else this.select = v; this.update(); break;
      case 0xa000:
        if (!odd) { if (this.cart.mirroring !== "four") this.mirroring = v & 1 ? "horizontal" : "vertical"; }
        else this.prgRamEnabled = !!(v & 0x80);
        break;
      case 0xc000: if (odd) { this.irqCounter = 0; this.irqReload = true; } else this.irqLatch = v; break;
      case 0xe000: if (odd) this.irqEnabled = true; else { this.irqEnabled = false; this.irq = false; } break;
    }
  }
  update() {
    const r = this.regs;
    if (this.select & 0x40) { this.setPrg8(0, -2); this.setPrg8(2, r[6]); }
    else { this.setPrg8(0, r[6]); this.setPrg8(2, -2); }
    this.setPrg8(1, r[7]); this.setPrg8(3, -1);
    const inv = this.select & 0x80 ? 4 : 0; // CHR inversion swaps the two halves
    this.setChr1(0 ^ inv, r[0] & 0xfe); this.setChr1(1 ^ inv, r[0] | 1);
    this.setChr1(2 ^ inv, r[1] & 0xfe); this.setChr1(3 ^ inv, r[1] | 1);
    for (let i = 0; i < 4; i++) this.setChr1((4 + i) ^ inv, r[2 + i]);
  }
  // every address the PPU puts on its bus comes through here
  ppuBus(addr) {
    const a12 = addr & 0x1000, now = this.ppuTime();
    if (a12 && !this.a12) {
      // only counts if A12 stayed low for a while (filters out the quick blips during a fetch)
      if (now - this.a12LowSince >= 10) this.clockCounter();
    } else if (!a12 && this.a12) this.a12LowSince = now;
    this.a12 = a12;
  }
  clockCounter() {
    if (this.irqCounter === 0 || this.irqReload) { this.irqCounter = this.irqLatch; this.irqReload = false; }
    else this.irqCounter--;
    if (this.irqCounter === 0 && this.irqEnabled) this.irq = true;
  }
  reset() { this.irqEnabled = false; this.irq = false; }
}

const MAPPERS = { 0: NROM, 1: MMC1, 2: UxROM, 3: CNROM, 4: MMC3 };

export function createMapper(cart) {
  const M = MAPPERS[cart.mapper];
  if (!M) throw new Error(`this game uses mapper ${cart.mapper}, which isn't supported yet`);
  return new M(cart);
}
export const supportedMappers = () => Object.keys(MAPPERS).map(Number);
