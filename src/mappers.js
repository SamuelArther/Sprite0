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

class Mapper {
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
    // the older MMC3 (rev A, NES 2.0 submapper 4) won't fire when the counter is just
    // reloaded with 0; the common rev B fires every time the counter ends up at 0
    this.altIrq = cart.submapper === 4;
    // $A001 bit 6 makes the RAM read-only. only trusted with an NES 2.0 header, since
    // MMC6 games (StarTropics) in old iNES files write $A001 differently
    this.useWriteProtect = cart.nes2 && cart.submapper !== 1;
    this.prgRamWriteProtect = false;
    this.update();
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) { if (!this.prgRamWriteProtect) super.cpuWrite(addr, v); return; }
    const odd = addr & 1;
    switch (addr & 0xe000) {
      case 0x8000: if (odd) this.regs[this.select & 7] = v; else this.select = v; this.update(); break;
      case 0xa000:
        if (!odd) { if (this.cart.mirroring !== "four") this.mirroring = v & 1 ? "horizontal" : "vertical"; }
        else { this.prgRamEnabled = !!(v & 0x80); this.prgRamWriteProtect = this.useWriteProtect && !!(v & 0x40); }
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
    const before = this.irqCounter, reloaded = this.irqReload;
    if (this.irqCounter === 0 || this.irqReload) { this.irqCounter = this.irqLatch; this.irqReload = false; }
    else this.irqCounter--;
    if (this.irqCounter === 0 && this.irqEnabled && (!this.altIrq || before !== 0 || reloaded)) this.irq = true;
  }
  reset() { this.irqEnabled = false; this.irq = false; }
}

// Mapper 7, AxROM: Battletoads, Marble Madness, Wizards & Warriors, Rare's games.
// One register swaps all 32KB of PRG at once, and picks which ONE nametable fills
// the whole background (single-screen mirroring). (The AMROM board also has bus
// conflicts; not emulated, games for it never rely on them.)
class AxROM extends Mapper {
  constructor(cart) { super(cart); this.noRamUnlessHeaderSays(); this.mirroring = "single0"; }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    this.setPrg32(v & 0x0f);
    this.mirroring = v & 0x10 ? "single1" : "single0";
  }
}

// Mapper 9, MMC2: Mike Tyson's Punch-Out!! / Punch-Out!!
// Mapper 10, MMC4: Fire Emblem, Famicom Wars (the same idea with 16KB PRG banks + save RAM).
// Each 4KB half of CHR has TWO banks, and a "latch" picks which one is showing.
// The latch flips by itself when the PPU reads the graphics of tile $FD or $FE,
// so a game can switch graphics partway down the screen with no CPU help at all
// (that's how Punch-Out!! draws its huge boxers).
class MMC2 extends Mapper {
  constructor(cart) {
    super(cart);
    this.isMMC4 = cart.mapper === 10;
    if (!this.isMMC4) this.noRamUnlessHeaderSays(); // Punch-Out!! has no save RAM
    this.prgReg = 0;
    this.chrRegs = new Uint8Array(4); // $B000/$C000 = left half for latch $FD/$FE, $D000/$E000 = right half
    this.latch0 = 0xfe; this.latch1 = 0xfe;
    this.updatePrg(); this.updateChr();
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    switch (addr & 0xf000) {
      case 0xa000: this.prgReg = v & 0x0f; this.updatePrg(); break;
      case 0xb000: case 0xc000: case 0xd000: case 0xe000:
        this.chrRegs[((addr >> 12) & 0xf) - 0xb] = v & 0x1f; this.updateChr(); break;
      case 0xf000: this.mirroring = v & 1 ? "horizontal" : "vertical"; break;
    }
  }
  updatePrg() {
    if (this.isMMC4) { this.setPrg16(0, this.prgReg); this.setPrg16(1, -1); }
    else { this.setPrg8(0, this.prgReg); this.setPrg8(1, -3); this.setPrg8(2, -2); this.setPrg8(3, -1); }
  }
  updateChr() {
    this.setChr4(0, this.chrRegs[this.latch0 === 0xfd ? 0 : 1]);
    this.setChr4(1, this.chrRegs[this.latch1 === 0xfd ? 2 : 3]);
  }
  ppuRead(addr) {
    const v = this.chr[this.chrSlots[addr >> 10] + (addr & 0x3ff)];
    // the latch changes AFTER this fetch, so the trigger tile itself still uses the old bank.
    // MMC2's left half only reacts to exactly $0FD8/$0FE8; everything else to the whole tile row range
    const t = addr & 0x0ff8;
    if (t === 0x0fd8 || t === 0x0fe8) {
      const val = t === 0x0fd8 ? 0xfd : 0xfe;
      if (addr & 0x1000) { if (this.latch1 !== val) { this.latch1 = val; this.updateChr(); } }
      else if ((this.isMMC4 || (addr & 7) === 0) && this.latch0 !== val) { this.latch0 = val; this.updateChr(); }
    }
    return v;
  }
}

// Mapper 11, Color Dreams: Crystal Mines, Bible Adventures, Menace Beach (unlicensed).
// One register: low bits pick 32KB of PRG, high bits pick 8KB of CHR. Has bus conflicts.
class ColorDreams extends Mapper {
  constructor(cart) { super(cart); this.noRamUnlessHeaderSays(); }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    v &= this.romByte(addr);
    this.setPrg32(v & 3); this.setChr8(v >> 4);
  }
}

// Mapper 34, BNROM / NINA-001.
// BNROM (Deadly Towers): writes anywhere in $8000-$FFFF pick 32KB of PRG (with bus conflicts).
// NINA-001 (Impossible Mission II): registers at $7FFD-$7FFF pick 32KB PRG and two 4KB CHR banks,
// on a board with 8KB of RAM. NES 2.0 submapper says which; otherwise CHR ROM > 8KB means NINA.
class BNROM extends Mapper {
  constructor(cart) {
    super(cart);
    this.nina = cart.submapper === 1 || (cart.submapper !== 2 && !cart.chrIsRAM && cart.chr.length > 8192);
    if (!this.nina) this.noRamUnlessHeaderSays();
  }
  cpuWrite(addr, v) {
    if (this.nina) {
      if (addr >= 0x6000 && addr < 0x8000) {
        super.cpuWrite(addr, v); // the RAM underneath still gets the byte
        if (addr === 0x7ffd) this.setPrg32(v & 1);
        else if (addr === 0x7ffe) this.setChr4(0, v & 0x0f);
        else if (addr === 0x7fff) this.setChr4(1, v & 0x0f);
      }
      return;
    }
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    this.setPrg32(v & this.romByte(addr));
  }
}

// Mapper 66, GxROM: Super Mario Bros. + Duck Hunt, Gumshoe, Dragon Power.
// One register: bits 4-5 pick 32KB of PRG, bits 0-1 pick 8KB of CHR. Has bus conflicts.
class GxROM extends Mapper {
  constructor(cart) { super(cart); this.noRamUnlessHeaderSays(); }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    v &= this.romByte(addr);
    this.setPrg32((v >> 4) & 3); this.setChr8(v & 3);
  }
}

// Mapper 71, Camerica / Codemasters: Micro Machines, Fire Hawk, Bee 52, Dizzy games.
// Like UxROM: $C000-$FFFF picks the 16KB bank at $8000, the last 16KB is fixed.
// Fire Hawk's board (BF9097) adds a single-screen mirroring select at $8000-$9FFF (bit 4).
// It's turned on by an NES 2.0 submapper 1, or the first time a game writes to $9000-$9FFF.
class Camerica extends Mapper {
  constructor(cart) {
    super(cart);
    this.noRamUnlessHeaderSays();
    this.fireHawk = cart.submapper === 1;
    this.setPrg16(0, 0); this.setPrg16(1, -1);
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    if (addr >= 0xc000) { this.setPrg16(0, v); return; }
    if (addr >= 0x9000 && addr < 0xa000) this.fireHawk = true;
    if (this.fireHawk && addr < 0xa000) this.mirroring = v & 0x10 ? "single1" : "single0";
  }
}

// Mapper 79, NINA-03 / NINA-06 (AVE): Krazy Kreatures, Dudes with Attitude, Pyramid.
// One register in the odd $4100-$5FFF area: bit 3 picks 32KB of PRG, bits 0-2 pick 8KB of CHR.
class NINA03 extends Mapper {
  constructor(cart) { super(cart); this.noRamUnlessHeaderSays(); }
  cpuWrite(addr, v) {
    if ((addr & 0xe100) === 0x4100) { this.setPrg32((v >> 3) & 1); this.setChr8(v & 7); return; }
    super.cpuWrite(addr, v);
  }
}

// Mapper 206, Namco 108 / DxROM: Gauntlet, Karnov, Fantasy Zone, Pac-Mania, RBI Baseball.
// The chip the MMC3 grew out of: the same 8 bank registers at $8000/$8001, but no IRQ,
// no mode bits, no RAM, and mirroring is soldered on the board.
class Namco108 extends Mapper {
  constructor(cart) {
    super(cart);
    this.noRamUnlessHeaderSays();
    this.regs = new Uint8Array(8); this.select = 0;
    this.update();
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    if (addr >= 0xa000) return;
    if (addr & 1) { this.regs[this.select] = v; this.update(); } else this.select = v & 7;
  }
  update() {
    const r = this.regs;
    this.setChr1(0, r[0] & 0x3e); this.setChr1(1, (r[0] & 0x3e) | 1);
    this.setChr1(2, r[1] & 0x3e); this.setChr1(3, (r[1] & 0x3e) | 1);
    for (let i = 0; i < 4; i++) this.setChr1(4 + i, r[2 + i] & 0x3f);
    this.setPrg8(0, r[6] & 0x0f); this.setPrg8(1, r[7] & 0x0f); this.setPrg8(2, -2); this.setPrg8(3, -1);
  }
}

// Mapper 69, Sunsoft FME-7 (and 5A/5B): Batman: Return of the Joker, Gimmick!, Hebereke.
// Write a command number to $8000, then its value to $A000:
//   0-7: 1KB CHR banks    8: what's at $6000 (a ROM bank, or RAM on/off)
//   9-B: 8KB PRG banks at $8000/$A000/$C000 ($E000 is fixed to the last bank)
//   C: mirroring          D: IRQ control       E/F: IRQ counter low/high
// The IRQ counter counts down once per CPU cycle and fires when it wraps past 0.
// The 5B version (Gimmick!) adds 3 square-wave sound channels at $C000/$E000:
// emulated as tones with volume; its noise and envelope generators are not.
const SUNSOFT_VOL = new Float32Array(16).map((_, i) => (i ? Math.pow(10, -(15 - i) * 3 / 20) : 0) * 0.12);
class FME7 extends Mapper {
  constructor(cart) {
    super(cart);
    this.command = 0;
    this.ramReg = 0;            // command 8: bit 7 RAM enable, bit 6 RAM (1) / ROM (0), bits 0-5 bank
    this.rom6000 = 0;           // byte offset of the ROM bank shown at $6000
    this.irqCounter = 0; this.irqEnabled = false; this.counterEnabled = false;
    // 5B audio
    this.audioSelect = 0;
    this.audioRegs = new Uint8Array(16);
    this.toneTimer = new Int32Array(3); this.toneOut = new Uint8Array(3);
    this.setPrg8(3, -1);
  }
  cpuRead(addr) {
    if (addr >= 0x8000) return this.prg[this.prgSlots[(addr >> 13) & 3] + (addr & 0x1fff)];
    if (addr < 0x6000) return null;
    const r = this.ramReg;
    if (!(r & 0x40)) return this.prg[this.rom6000 + (addr & 0x1fff)];
    if (!(r & 0x80) || !this.hasPrgRam) return null;
    return this.prgRam[(((r & 0x3f) << 13) | (addr & 0x1fff)) % this.prgRam.length];
  }
  cpuWrite(addr, v) {
    if (addr < 0x6000) return;
    if (addr < 0x8000) {
      const r = this.ramReg;
      if ((r & 0xc0) === 0xc0 && this.hasPrgRam) this.prgRam[(((r & 0x3f) << 13) | (addr & 0x1fff)) % this.prgRam.length] = v;
      return;
    }
    switch (addr & 0xe000) {
      case 0x8000: this.command = v & 0x0f; break;
      case 0xa000: this.param(v); break;
      case 0xc000: this.audioSelect = v; break;
      case 0xe000: if (!(this.audioSelect & 0xf0)) this.audioRegs[this.audioSelect & 0x0f] = v; break;
    }
  }
  param(v) {
    const c = this.command;
    if (c < 8) this.setChr1(c, v);
    else if (c === 8) {
      this.ramReg = v;
      const n = this.prgBanks(0x2000);
      this.rom6000 = ((v & 0x3f) % n) * 0x2000;
    } else if (c < 0x0c) this.setPrg8(c - 9, v & 0x3f);
    else if (c === 0x0c) this.mirroring = ["vertical", "horizontal", "single0", "single1"][v & 3];
    else if (c === 0x0d) { this.irqEnabled = !!(v & 1); this.counterEnabled = !!(v & 0x80); this.irq = false; }
    else if (c === 0x0e) this.irqCounter = (this.irqCounter & 0xff00) | v;
    else this.irqCounter = (this.irqCounter & 0x00ff) | (v << 8);
  }
  cpuClock() {
    if (this.counterEnabled) {
      this.irqCounter = (this.irqCounter - 1) & 0xffff;
      if (this.irqCounter === 0xffff && this.irqEnabled) this.irq = true;
    }
    // 5B tones: each square flips every 16 x period CPU cycles
    const a = this.audioRegs;
    for (let ch = 0; ch < 3; ch++) {
      if (--this.toneTimer[ch] <= 0) {
        this.toneTimer[ch] = 16 * Math.max(1, a[ch * 2] | ((a[ch * 2 + 1] & 0x0f) << 8));
        this.toneOut[ch] ^= 1;
      }
    }
  }
  audioOut() {
    const a = this.audioRegs;
    let s = 0;
    for (let ch = 0; ch < 3; ch++) {
      // mixer register 7: a 0 bit turns the tone on
      if (!(a[7] & (1 << ch)) && this.toneOut[ch]) s += SUNSOFT_VOL[a[8 + ch] & 0x0f];
    }
    return s;
  }
}

// Mapper 5, MMC5: Castlevania III, Just Breed, Uncharted Waters, Laser Invasion, Metal Slader Glory.
// Nintendo's biggest mapper chip. It has:
//   - PRG banking in 4 layouts (one 32KB bank ... four 8KB banks), with RAM mappable in most slots
//   - CHR banking in 4 layouts (8KB ... 1KB), with a second set of banks for the background
//     when the game uses 8x16 sprites (so sprites and background can show different graphics)
//   - 1KB of extra RAM inside the chip ("ExRAM"), usable as a 3rd nametable, as plain RAM, or as
//     "extended attributes": a palette and a 4KB graphics bank for every single background tile
//   - per-screen nametable mapping ($5105), including a "fill" screen of one repeated tile
//   - a scanline counter IRQ, found by watching the PPU's fetches (it doesn't need A12 like the MMC3)
//   - an 8x8 -> 16 bit hardware multiplier
//   - expansion sound: two more pulse channels and an 8-bit PCM channel (Famicom only, the NES
//     doesn't route cartridge sound, but we play it anyway)
// Not emulated: the vertical split screen ($5200-$5202, only used by Uchuu Keibitai SDF).
const LENGTHS5 = [10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26, 14,
  12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32, 30];
const DUTY5 = [0b01000000, 0b01100000, 0b01111000, 0b10011111];
class MMC5 extends Mapper {
  constructor(cart) {
    super(cart);
    this.prgRam = new Uint8Array(0x10000); // up to 64KB of work RAM; banks pick 8KB of it
    this.exram = new Uint8Array(1024);
    this.prgMode = 3; this.chrMode = 0;
    this.prgRegs = new Uint8Array(5); this.prgRegs[4] = 0xff; // $5113-$5117
    this.prgOff = new Int32Array(5);   // byte offset for $6000, $8000, $A000, $C000, $E000
    this.prgIsRam = new Uint8Array(5);
    this.protect1 = 1; this.protect2 = 2; // RAM writes need $5102=%10 and $5103=%01
    this.exMode = 0; this.ntMap = 0; this.fillTile = 0; this.fillAttr = 0;
    this.chrRegs = new Uint16Array(12); this.chrUpper = 0; this.lastSetB = false;
    this.chrA = new Int32Array(8); // sprite set ($5120-$5127), also everything with 8x8 sprites
    this.chrB = new Int32Array(8); // background set ($5128-$512B) when sprites are 8x16
    this.exAttr = 0;               // ExRAM byte for the tile being fetched (extended attribute mode)
    // scanline IRQ
    this.irqCompare = 0; this.irqEnable = false; this.irqPending = false;
    this.inFrame = false; this.lineCounter = 0;
    this.lastNtAddr = -1; this.sameCount = 0; this.armed = false; this.lastReadDot = 0;
    this.mulA = 0xff; this.mulB = 0xff;
    // audio: 2 pulses (no sweep) + PCM
    this.sqDuty = new Uint8Array(2); this.sqStep = new Uint8Array(2);
    this.sqTimer = new Uint16Array(2); this.sqPeriod = new Uint16Array(2);
    this.sqLen = new Uint8Array(2); this.sqHalt = new Uint8Array(2); this.sqEnabled = new Uint8Array(2);
    this.sqConst = new Uint8Array(2); this.sqVol = new Uint8Array(2);
    this.sqEnvStart = new Uint8Array(2); this.sqEnvDiv = new Uint8Array(2); this.sqEnvDecay = new Uint8Array(2);
    this.frameDiv = 0; this.oddCycle = false;
    this.pcm = 0; this.pcmReadMode = false; this.pcmIrqEnable = false; this.pcmIrq = false;
    this.updatePrg(); this.updateChr();
  }
  reset() {
    this.prgMode = 3; this.prgRegs[4] = 0xff; this.protect1 = 1; this.protect2 = 2;
    this.irqEnable = false; this.updatePrg(); this.updateIrq();
  }

  // ---------------- CPU side ----------------
  mapSlot(slot, reg, ram) {
    this.prgIsRam[slot] = ram ? 1 : 0;
    if (ram) this.prgOff[slot] = (reg & 7) << 13;
    else this.prgOff[slot] = ((reg & 0x7f) % this.prgBanks(0x2000)) << 13;
  }
  updatePrg() {
    const r = this.prgRegs; // r[0]=$5113 ... r[4]=$5117
    this.mapSlot(0, r[0], true);
    switch (this.prgMode) {
      case 0: { const b = r[4] & 0x7c; for (let i = 0; i < 4; i++) this.mapSlot(1 + i, b | i, false); break; }
      case 1: {
        const b = r[2] & 0x7e, ram = !(r[2] & 0x80), c = r[4] & 0x7e;
        this.mapSlot(1, b, ram); this.mapSlot(2, b | 1, ram); this.mapSlot(3, c, false); this.mapSlot(4, c | 1, false);
        break;
      }
      case 2: {
        const b = r[2] & 0x7e, ram = !(r[2] & 0x80);
        this.mapSlot(1, b, ram); this.mapSlot(2, b | 1, ram);
        this.mapSlot(3, r[3], !(r[3] & 0x80)); this.mapSlot(4, r[4], false);
        break;
      }
      default:
        for (let i = 1; i <= 3; i++) this.mapSlot(i, r[i], !(r[i] & 0x80));
        this.mapSlot(4, r[4], false);
    }
  }
  cpuRead(addr) {
    if (addr >= 0x6000) {
      const slot = (addr - 0x6000) >> 13;
      if (this.prgIsRam[slot]) return this.hasPrgRam ? this.prgRam[this.prgOff[slot] | (addr & 0x1fff)] : null;
      const v = this.prg[this.prgOff[slot] | (addr & 0x1fff)];
      if (addr >= 0xfffa) { if (addr <= 0xfffb) this.leaveFrame(); } // NMI vector fetch = vblank started
      else if (this.pcmReadMode && addr >= 0x8000 && addr < 0xc000) this.pcmWrite(v);
      return v;
    }
    if (addr >= 0x5c00) return this.exMode >= 2 ? this.exram[addr - 0x5c00] : null;
    switch (addr) {
      case 0x5204: {
        const v = (this.irqPending ? 0x80 : 0) | (this.inFrame ? 0x40 : 0);
        this.irqPending = false; this.updateIrq();
        return v;
      }
      case 0x5205: return (this.mulA * this.mulB) & 0xff;
      case 0x5206: return (this.mulA * this.mulB) >> 8;
      case 0x5010: { const v = this.pcmIrq ? 0x80 : 0; this.pcmIrq = false; this.updateIrq(); return v; }
      case 0x5015: return (this.sqLen[0] ? 1 : 0) | (this.sqLen[1] ? 2 : 0);
    }
    return null;
  }
  cpuWrite(addr, v) {
    if (addr >= 0x6000) {
      const slot = (addr - 0x6000) >> 13;
      if (this.prgIsRam[slot] && this.hasPrgRam && (this.protect1 & 3) === 2 && (this.protect2 & 3) === 1)
        this.prgRam[this.prgOff[slot] | (addr & 0x1fff)] = v;
      return;
    }
    if (addr >= 0x5c00) {
      // modes 0/1 (PPU owns it): the CPU can only write while the PPU is drawing. mode 3 = read-only
      if (this.exMode === 2 || (this.exMode < 2 && this.inFrame)) this.exram[addr - 0x5c00] = v;
      return;
    }
    if (addr >= 0x5120 && addr <= 0x512b) {
      this.chrRegs[addr - 0x5120] = v | (this.chrUpper << 8);
      this.lastSetB = addr >= 0x5128;
      this.updateChr();
      return;
    }
    if (addr >= 0x5113 && addr <= 0x5117) { this.prgRegs[addr - 0x5113] = v; this.updatePrg(); return; }
    if (addr >= 0x5000 && addr <= 0x5007) { this.writePulse(addr >> 2 & 1, addr & 3, v); return; }
    switch (addr) {
      case 0x5010: this.pcmReadMode = !!(v & 1); this.pcmIrqEnable = !!(v & 0x80); this.updateIrq(); break;
      case 0x5011: if (!this.pcmReadMode) this.pcmWrite(v); break;
      case 0x5015:
        for (let i = 0; i < 2; i++) { this.sqEnabled[i] = (v >> i) & 1; if (!this.sqEnabled[i]) this.sqLen[i] = 0; }
        break;
      case 0x5100: this.prgMode = v & 3; this.updatePrg(); break;
      case 0x5101: this.chrMode = v & 3; this.updateChr(); break;
      case 0x5102: this.protect1 = v; break;
      case 0x5103: this.protect2 = v; break;
      case 0x5104: this.exMode = v & 3; break;
      case 0x5105: this.ntMap = v; break;
      case 0x5106: this.fillTile = v; break;
      case 0x5107: this.fillAttr = (v & 3) * 0x55; break;
      case 0x5130: this.chrUpper = v & 3; break;
      case 0x5203: this.irqCompare = v; break;
      case 0x5204: this.irqEnable = !!(v & 0x80); this.updateIrq(); break;
      case 0x5205: this.mulA = v; break;
      case 0x5206: this.mulB = v; break;
    }
  }
  updateIrq() { this.irq = (this.irqPending && this.irqEnable) || (this.pcmIrq && this.pcmIrqEnable); }

  // ---------------- PPU side ----------------
  updateChr() {
    const r = this.chrRegs, A = this.chrA, B = this.chrB, n = this.chrBanks(0x400);
    const k = (bank1k) => (bank1k % n) * 0x400;
    for (let i = 0; i < 8; i++) {
      switch (this.chrMode) {
        case 0: A[i] = k(r[7] * 8 + i); B[i] = k(r[11] * 8 + i); break;               // 8KB
        case 1: A[i] = k(r[i < 4 ? 3 : 7] * 4 + (i & 3)); B[i] = k(r[11] * 4 + (i & 3)); break; // 4KB
        case 2: A[i] = k(r[(i | 1)] * 2 + (i & 1)); B[i] = k(r[8 + ((i & 3) | 1)] * 2 + (i & 1)); break; // 2KB
        default: A[i] = k(r[i]); B[i] = k(r[8 + (i & 3)]);                             // 1KB
      }
    }
  }
  // is the PPU drawing right now (so fetches are background/sprite fetches, not $2007)?
  rendering() { const p = this.ppu; return p.rendering && (p.scanline < 240 || p.scanline === 261); }

  // every PPU read passes through here so the chip can find the start of each scanline:
  // the PPU reads the same nametable byte 3 times in a row at the end of every rendered line
  // (dots 337, 339, then dot 1 of the next line). The read after that is the "new line" signal.
  watch(addr) {
    this.lastReadDot = this.ppu.totalDots;
    if (this.armed) { this.armed = false; this.newScanline(); }
    if (addr >= 0x2000 && addr === this.lastNtAddr) { if (++this.sameCount === 2) this.armed = true; }
    else { this.lastNtAddr = addr; this.sameCount = 0; }
  }
  newScanline() {
    if (!this.inFrame) { this.inFrame = true; this.lineCounter = 0; this.irqPending = false; }
    else if (++this.lineCounter === 241) { this.leaveFrame(); return; }
    else if (this.lineCounter === this.irqCompare) this.irqPending = true;
    this.updateIrq();
  }
  leaveFrame() {
    this.inFrame = false; this.irqPending = false;
    this.lastNtAddr = -1; this.sameCount = 0; this.armed = false;
    this.updateIrq();
  }

  ppuRead(addr) {
    this.watch(addr);
    const p = this.ppu;
    if (this.rendering()) {
      const spriteFetch = p.dot >= 257 && p.dot <= 320;
      if (!spriteFetch && this.exMode === 1) { // extended attributes: this tile's own 4KB bank
        const bank = (this.exAttr & 0x3f) | (this.chrUpper << 6);
        return this.chr[((bank << 12) | (addr & 0xfff)) % this.chr.length];
      }
      const slots = (p.ctrl & 0x20) && !spriteFetch ? this.chrB : this.chrA;
      return this.chr[slots[addr >> 10] + (addr & 0x3ff)];
    }
    return this.chr[(this.lastSetB ? this.chrB : this.chrA)[addr >> 10] + (addr & 0x3ff)];
  }
  ppuWrite(addr, v) {
    if (this.cart.chrIsRAM) this.chr[(this.lastSetB ? this.chrB : this.chrA)[addr >> 10] + (addr & 0x3ff)] = v;
  }

  ntRead(addr) {
    this.watch(addr);
    const off = addr & 0x3ff;
    if (this.exMode === 1 && this.rendering()) {
      const dot = this.ppu.dot;
      if (dot < 257 || dot > 320) {
        if (dot >= 337 || ((dot - 1) & 7) === 0) this.exAttr = this.exram[off]; // tile fetch: remember its ExRAM byte
        else if (((dot - 1) & 7) === 2) return (this.exAttr >> 6) * 0x55;      // attribute fetch: its palette
      }
    }
    switch ((this.ntMap >> ((addr >> 9) & 6)) & 3) {
      case 0: return this.ppu.vram[off];
      case 1: return this.ppu.vram[0x400 | off];
      case 2: return this.exMode < 2 ? this.exram[off] : 0;
      default: return off < 0x3c0 ? this.fillTile : this.fillAttr;
    }
  }
  ntWrite(addr, v) {
    const off = addr & 0x3ff;
    switch ((this.ntMap >> ((addr >> 9) & 6)) & 3) {
      case 0: this.ppu.vram[off] = v; break;
      case 1: this.ppu.vram[0x400 | off] = v; break;
      case 2: if (this.exMode < 2) this.exram[off] = v; break;
    }
  }

  // ---------------- once per CPU cycle ----------------
  cpuClock() {
    // no PPU reads for 3 CPU cycles = the PPU stopped drawing (vblank or rendering turned off)
    if (this.inFrame && this.ppu.totalDots - this.lastReadDot >= 9) this.leaveFrame();
    // pulse timers tick every other CPU cycle, like the APU's
    this.oddCycle = !this.oddCycle;
    if (this.oddCycle) {
      for (let i = 0; i < 2; i++) {
        if (this.sqTimer[i] === 0) { this.sqTimer[i] = this.sqPeriod[i]; this.sqStep[i] = (this.sqStep[i] + 1) & 7; }
        else this.sqTimer[i]--;
      }
    }
    // envelopes and length counters run at a steady ~240Hz (no frame counter here)
    if (++this.frameDiv >= 7457) {
      this.frameDiv = 0;
      for (let i = 0; i < 2; i++) {
        if (this.sqEnvStart[i]) { this.sqEnvStart[i] = 0; this.sqEnvDecay[i] = 15; this.sqEnvDiv[i] = this.sqVol[i]; }
        else if (this.sqEnvDiv[i] > 0) this.sqEnvDiv[i]--;
        else {
          this.sqEnvDiv[i] = this.sqVol[i];
          if (this.sqEnvDecay[i] > 0) this.sqEnvDecay[i]--; else if (this.sqHalt[i]) this.sqEnvDecay[i] = 15;
        }
        if (this.sqLen[i] > 0 && !this.sqHalt[i]) this.sqLen[i]--;
      }
    }
  }
  writePulse(i, reg, v) {
    switch (reg) {
      case 0: this.sqDuty[i] = v >> 6; this.sqHalt[i] = (v >> 5) & 1; this.sqConst[i] = (v >> 4) & 1; this.sqVol[i] = v & 15; break;
      case 2: this.sqPeriod[i] = (this.sqPeriod[i] & 0x700) | v; break;
      case 3:
        this.sqPeriod[i] = (this.sqPeriod[i] & 0xff) | ((v & 7) << 8);
        if (this.sqEnabled[i]) this.sqLen[i] = LENGTHS5[v >> 3];
        this.sqStep[i] = 0; this.sqEnvStart[i] = 1;
        break;
    }
  }
  pcmWrite(v) {
    if (v === 0) { this.pcmIrq = true; this.updateIrq(); } // a 0 byte = "end of sample" marker, doesn't play
    else this.pcm = v;
  }
  audioOut() {
    let p = 0;
    for (let i = 0; i < 2; i++) {
      if (!this.sqLen[i] || !((DUTY5[this.sqDuty[i]] << this.sqStep[i]) & 0x80)) continue;
      p += this.sqConst[i] ? this.sqVol[i] : this.sqEnvDecay[i];
    }
    // same loudness as the APU's own channels, but the MMC5 inverts its output
    const pulse = p ? 95.88 / (8128 / p + 100) : 0;
    const pcm = this.pcm ? 159.79 / (22638 / this.pcm + 100) : 0;
    return -(pulse + pcm);
  }
}

const MAPPERS = {
  0: NROM, 1: MMC1, 2: UxROM, 3: CNROM, 4: MMC3, 5: MMC5, 7: AxROM, 9: MMC2, 10: MMC2, 11: ColorDreams,
  34: BNROM, 66: GxROM, 69: FME7, 71: Camerica, 79: NINA03, 206: Namco108,
};

export function createMapper(cart) {
  const M = MAPPERS[cart.mapper];
  if (!M) throw new Error(`this game uses mapper ${cart.mapper}, which isn't supported yet`);
  return new M(cart);
}
export const supportedMappers = () => Object.keys(MAPPERS).map(Number);
