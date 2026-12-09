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
// Optional hooks (only mappers that need them define these, so the rest pay nothing):
//   ppuBus(addr)            sees every address the PPU puts on its bus (MMC3's scanline counter)
//   ntRead(addr) / ntWrite(addr, v)   PPU $2000-$2FFF: the mapper supplies nametable data itself (MMC5)
//   cpuClock()              called once per CPU cycle (cycle-counting IRQs, expansion audio)
//   audioOut()              expansion sound, added into the APU's mix
//   reset()                 the reset button
// The NES gives every mapper this.ppu (for chips that watch what the PPU is doing).
// All state lives in plain fields (numbers, booleans, typed arrays) so save states can copy it.
// Unknown mappers throw a clear error instead of crashing later.

export class Mapper {
  constructor(cart) {
    this.cart = cart;
    this.prg = cart.prg;
    this.chr = cart.chr;
    this.prgRam = new Uint8Array(Math.max(8192, cart.prgRamSize | 0));
    this.prgRamEnabled = true;
    // RAM at $6000-$7FFF. an NES 2.0 header can say there is none (then reads are open bus)
    this.hasPrgRam = cart.prgRamSize !== 0;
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
    if (addr >= 0x6000) return this.prgRamEnabled && this.hasPrgRam ? this.prgRam[addr - 0x6000] : null;
    return null;
  }
  cpuWrite(addr, v) {
    if (addr >= 0x6000 && addr < 0x8000 && this.prgRamEnabled && this.hasPrgRam) this.prgRam[addr - 0x6000] = v;
  }
  // simple boards (AxROM, GxROM, ...) have no RAM at $6000 unless an NES 2.0 header adds some
  noRamUnlessHeaderSays() { this.hasPrgRam = this.cart.prgRamSize > 0; }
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
