// The long tail: smaller boards that many licensed games (mostly Japanese) used.
// Each one is short. Written from each mapper's page on the nesdev wiki.
//
// A note on mirroring words: "horizontal mirroring" means the two screens are stacked
// (good for games that scroll up/down), "vertical" means side by side (left/right scrolling).
import { Mapper } from "./mapper-base.js";

const MIRRORS = ["vertical", "horizontal", "single0", "single1"];
const fixLast16 = (m) => { m.setPrg16(1, -1); };

// ---------------- simple latch boards ----------------

// Mapper 13, CPROM: Videomation. 16KB of CHR RAM: the bottom 4KB is fixed, the top 4KB switches.
export class CPROM extends Mapper {
  constructor(cart) {
    super(cart); this.noRamUnlessHeaderSays();
    if (cart.chrIsRAM && this.chr.length < 0x4000) this.chr = new Uint8Array(0x4000);
    this.setChr4(0, 0); this.setChr4(1, 0);
  }
  cpuWrite(addr, v) { if (addr < 0x8000) return super.cpuWrite(addr, v); this.setChr4(1, v & this.romByte(addr) & 3); }
}

// Mapper 70: Bandai's 74161 board (Family Trainer, Kamen Rider). Mapper 152: the same with a
// single-screen select in bit 7 (Arkanoid II (J), Pocket Zaurus).
export class Bandai74161 extends Mapper {
  constructor(cart) { super(cart); this.noRamUnlessHeaderSays(); this.oneScreen = cart.mapper === 152; fixLast16(this); }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    v &= this.romByte(addr);
    this.setPrg16(0, (v >> 4) & 7); this.setChr8(v & 0x0f);
    if (this.oneScreen) this.mirroring = v & 0x80 ? "single1" : "single0";
  }
}

// Mapper 72 (Jaleco JF-17: Pinball Quest, Moero!! Juudou Warriors) and 92 (JF-19: Moero!! Pro Soccer).
// Bit 7 loads the PRG bank, bit 6 loads the CHR bank, from the low 4 bits.
// 72 switches the bank at $8000; 92 switches $C000 (with the FIRST bank fixed at $8000).
export class JalecoJF17 extends Mapper {
  constructor(cart) {
    super(cart); this.noRamUnlessHeaderSays(); this.jf19 = cart.mapper === 92;
    if (this.jf19) { this.setPrg16(0, 0); this.setPrg16(1, 0); } else fixLast16(this);
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    v &= this.romByte(addr);
    if (v & 0x80) this.setPrg16(this.jf19 ? 1 : 0, v & 0x0f);
    if (v & 0x40) this.setChr8(v & 0x0f);
  }
}

// Mapper 78: Irem/Jaleco 74HC161 boards. Cosmo Carrier (single-screen mirroring) and
// Holy Diver (horizontal/vertical, NES 2.0 submapper 3, or old dumps marked "four-screen").
export class Irem74161 extends Mapper {
  constructor(cart) {
    super(cart); this.noRamUnlessHeaderSays();
    this.hv = cart.submapper === 3 || cart.mirroring === "four";
    fixLast16(this); this.mirroring = this.hv ? "horizontal" : "single0";
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    v &= this.romByte(addr);
    this.setPrg16(0, v & 7); this.setChr8(v >> 4);
    this.mirroring = this.hv ? (v & 8 ? "vertical" : "horizontal") : (v & 8 ? "single1" : "single0");
  }
}

// Mapper 86, Jaleco JF-13: Moero!! Pro Yakyuu (whose voice chip we don't emulate), Urusei Yatsura.
// Register at $6000-$6FFF: bits 4-5 = 32KB PRG, bits 0-1 + bit 6 = 8KB CHR.
export class JalecoJF13 extends Mapper {
  constructor(cart) { super(cart); this.hasPrgRam = false; }
  cpuWrite(addr, v) {
    if (addr >= 0x6000 && addr < 0x7000) { this.setPrg32((v >> 4) & 3); this.setChr8((v & 3) | ((v >> 4) & 4)); }
  }
}

// Mapper 87: Jaleco/Konami boards (City Connection, Goonies (J), Argus). One register at
// $6000-$7FFF picks 8KB of CHR, with its two bits swapped.
export class Jaleco87 extends Mapper {
  constructor(cart) { super(cart); this.hasPrgRam = false; }
  cpuWrite(addr, v) { if (addr >= 0x6000 && addr < 0x8000) this.setChr8(((v & 1) << 1) | ((v >> 1) & 1)); }
}

// Mapper 89 (Sunsoft-2 on Tenka no Goikenban: Mito Koumon) and 93 (Sunsoft-2 on Fantasy Zone,
// Shanghai): bits 4-6 = 16KB PRG. 89 also has 8KB CHR (bits 0-2 + bit 7) and single-screen bit 3.
export class Sunsoft2 extends Mapper {
  constructor(cart) { super(cart); this.noRamUnlessHeaderSays(); this.is89 = cart.mapper === 89; fixLast16(this); }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    v &= this.romByte(addr);
    this.setPrg16(0, (v >> 4) & 7);
    if (this.is89) { this.setChr8((v & 7) | ((v >> 4) & 8)); this.mirroring = v & 8 ? "single1" : "single0"; }
  }
}

// Mapper 94, UN1ROM: Senjou no Ookami (Commando). UxROM with the bank number in bits 2-4.
export class UN1ROM extends Mapper {
  constructor(cart) { super(cart); this.noRamUnlessHeaderSays(); fixLast16(this); }
  cpuWrite(addr, v) { if (addr < 0x8000) return super.cpuWrite(addr, v); this.setPrg16(0, (v & this.romByte(addr)) >> 2); }
}

// Mapper 97, Irem TAM-S1: Kaiketsu Yanchamaru. Backwards UxROM: the LAST bank sits at $8000
// and $C000 switches. Bit 7 picks mirroring.
export class IremTAMS1 extends Mapper {
  constructor(cart) { super(cart); this.noRamUnlessHeaderSays(); this.setPrg16(0, -1); this.setPrg16(1, 0); }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    if (addr >= 0xc000) return;
    this.setPrg16(1, v & 0x1f); this.mirroring = v & 0x80 ? "vertical" : "horizontal";
  }
}

// Mapper 140, Jaleco JF-11/JF-14: Bio Senshi Dan, Mississippi Satsujin Jiken.
// $6000-$7FFF: bits 4-5 = 32KB PRG, bits 0-3 = 8KB CHR.
export class Jaleco140 extends Mapper {
  constructor(cart) { super(cart); this.hasPrgRam = false; }
  cpuWrite(addr, v) { if (addr >= 0x6000 && addr < 0x8000) { this.setPrg32((v >> 4) & 3); this.setChr8(v & 0x0f); } }
}

// Mapper 180, Nichibutsu UNROM variant: Crazy Climber. The FIRST bank is fixed at $8000, $C000 switches.
export class UNROM180 extends Mapper {
  constructor(cart) { super(cart); this.noRamUnlessHeaderSays(); this.setPrg16(0, 0); this.setPrg16(1, 0); }
  cpuWrite(addr, v) { if (addr < 0x8000) return super.cpuWrite(addr, v); this.setPrg16(1, v & this.romByte(addr) & 7); }
}

// Mapper 184, Sunsoft-1: Atlantis no Nazo, Kanshakudama Nage Kantarou. Two 4KB CHR banks;
// the upper one always comes from the top half of CHR.
export class Sunsoft1 extends Mapper {
  constructor(cart) { super(cart); this.hasPrgRam = false; this.setChr4(1, 4); }
  cpuWrite(addr, v) { if (addr >= 0x6000 && addr < 0x8000) { this.setChr4(0, v & 7); this.setChr4(1, ((v >> 4) & 7) | 4); } }
}

// Mapper 185: CNROM with copy protection (B-Wings, Bird Week, Mighty Bomb Jack, Spy vs Spy (J)).
// Instead of switching graphics, the register turns the CHR ROM on or off; the game checks
// that it reads garbage when "off" and refuses to run on a copier if it doesn't.
export class CNROMProtect extends Mapper {
  constructor(cart) { super(cart); this.noRamUnlessHeaderSays(); this.chrOn = true; this.sub = cart.nes2 ? cart.submapper : 0; }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    v &= this.romByte(addr);
    // NES 2.0 submappers 4-7 say exactly which value turns it on; otherwise use the usual rule
    this.chrOn = this.sub >= 4 ? (v & 3) === (this.sub & 3) : (v & 0x0f) !== 0 && v !== 0x13;
  }
  ppuRead(addr) { return this.chrOn ? super.ppuRead(addr) : 0xff; }
}

// Mapper 232, Camerica Quattro (Quattro Adventure, Quattro Sports): four 64KB games in one.
// $8000-$BFFF picks which game (block), $C000-$FFFF picks the 16KB bank inside it.
export class Quattro extends Mapper {
  constructor(cart) { super(cart); this.noRamUnlessHeaderSays(); this.block = 0; this.inner = 0; this.update(); }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    if (addr < 0xc000) this.block = (v >> 3) & 3; else this.inner = v & 3;
    this.update();
  }
  update() { this.setPrg16(0, this.block * 4 + this.inner); this.setPrg16(1, this.block * 4 + 3); }
}

// ---------------- bigger ASIC boards ----------------

// Mapper 16 / 159 / 153: Bandai FCG-1/2 and LZ93D50: Dragon Ball (Z) games, SD Gundam,
// Famicom Jump II. Registers repeat every 16 bytes: at $6000-$7FFF on the FCG chips, at
// $8000-$FFFF on the LZ93D50 (an unspecified mapper-16 header listens at both).
// The IRQ counter counts down once per CPU cycle and fires at 0.
// Saves go in a tiny serial EEPROM chip (24C02 = 256 bytes on 16, 24C01 = 128 bytes on 159),
// talked to one bit at a time through register $xD. We keep its bytes in the save RAM so they
// get saved like any battery save. Mapper 153 (Famicom Jump II) has 8KB of plain RAM instead,
// and uses bit 0 of the CHR registers to pick which 256KB half of PRG is active.
export class BandaiFCG extends Mapper {
  constructor(cart) {
    super(cart);
    const m = cart.mapper, sub = cart.submapper;
    this.is153 = m === 153;
    this.lowRegs = m === 16 && sub !== 5;                       // FCG-1/2 at $6000
    this.highRegs = m !== 16 || sub !== 4;                      // LZ93D50 at $8000
    this.latchMode = this.highRegs && !(m === 16 && sub === 4); // LZ93D50 loads the counter from a latch
    this.eeprom = this.is153 ? null : m === 159 ? new Eeprom(this.prgRam, 128) : m === 16 && sub !== 4 ? new Eeprom(this.prgRam, 256) : null;
    if (!this.is153) this.hasPrgRam = false; // $6000 is the EEPROM's data line, not RAM
    this.prgBank = 0; this.outer = 0; this.ramOn = false;
    this.irqCounter = 0; this.irqLatch = 0; this.irqEnabled = false;
    this.update();
  }
  cpuRead(addr) {
    if (addr >= 0x6000 && addr < 0x8000) {
      if (this.is153) return this.ramOn ? this.prgRam[addr - 0x6000] : null;
      return this.eeprom ? 0xe0 | (this.eeprom.out << 4) : null; // other bits are open bus ($6x high byte)
    }
    return super.cpuRead(addr);
  }
  cpuWrite(addr, v) {
    if (addr >= 0x6000 && addr < 0x8000) {
      if (this.is153) { if (this.ramOn) this.prgRam[addr - 0x6000] = v; return; }
      if (this.lowRegs) this.reg(addr & 0x0f, v);
      return;
    }
    if (addr >= 0x8000 && this.highRegs) this.reg(addr & 0x0f, v);
  }
  reg(r, v) {
    if (r < 8) {
      if (this.is153) { this.outer = (v & 1) << 4; this.update(); }
      else this.setChr1(r, v);
      return;
    }
    switch (r) {
      case 8: this.prgBank = v & 0x0f; this.update(); break;
      case 9: this.mirroring = MIRRORS[v & 3]; break;
      case 0xa:
        this.irqEnabled = !!(v & 1); this.irq = false;
        if (this.latchMode) this.irqCounter = this.irqLatch;
        if (this.irqEnabled && this.irqCounter === 0) this.irq = true;
        break;
      case 0xb: if (this.latchMode) this.irqLatch = (this.irqLatch & 0xff00) | v; else this.irqCounter = (this.irqCounter & 0xff00) | v; break;
      case 0xc: if (this.latchMode) this.irqLatch = (this.irqLatch & 0xff) | (v << 8); else this.irqCounter = (this.irqCounter & 0xff) | (v << 8); break;
      case 0xd:
        if (this.is153) this.ramOn = !!(v & 0x20);
        else if (this.eeprom) this.eeprom.write((v >> 5) & 1, (v >> 6) & 1);
        break;
    }
  }
  update() { this.setPrg16(0, this.outer | this.prgBank); this.setPrg16(1, this.outer | 0x0f); }
  cpuClock() {
    if (!this.irqEnabled) return;
    this.irqCounter = (this.irqCounter - 1) & 0xffff;
    if (this.irqCounter === 0) this.irq = true;
  }
}

// A serial EEPROM (I2C bus: a clock line SCL and a data line SDA).
// The game wiggles the lines; a START (data falls while clock is high) begins a command,
// a STOP (data rises while clock is high) ends it. Bits move on each clock rise, and after
// every byte the receiver answers with an "ACK" bit (pulling data low).
//   24C02: [1010 xxx R/W] [address] then data bytes, most significant bit first
//   24C01: [address (7 bits) + R/W] then data bytes, LEAST significant bit first
const IDLE = 0, DEVICE = 1, ADDRESS = 2, WRITE = 3, READ = 4;
class Eeprom {
  constructor(mem, size) {
    this.mem = mem; this.size = size; this.c01 = size === 128;
    this.scl = 0; this.sda = 1; this.out = 1;
    this.phase = IDLE; this.bit = 0; this.shift = 0; this.addr = 0; this.byte = 0; this.acking = false;
  }
  write(scl, sda) {
    if (scl && this.scl && sda !== this.sda) {
      // data changed while the clock is high: START or STOP
      if (!sda) { this.phase = this.c01 ? ADDRESS : DEVICE; this.bit = 0; this.shift = 0; this.acking = false; }
      else this.phase = IDLE;
    } else if (scl && !this.scl) this.rise(sda);
    else if (!scl && this.scl) this.fall();
    this.scl = scl; this.sda = sda;
  }
  // put a bit into / take a bit out of a byte, in this chip's bit order
  bitIn(sda) { this.shift = this.c01 ? this.shift | (sda << this.bit) : ((this.shift << 1) | sda) & 0xff; }
  bitOut() { return this.c01 ? (this.byte >> this.bit) & 1 : (this.byte >> (7 - this.bit)) & 1; }
  rise(sda) {
    if (this.phase === IDLE) return;
    if (this.bit < 8) {
      if (this.phase !== READ) this.bitIn(sda);
      if (++this.bit === 8 && this.phase !== READ) this.gotByte();
      return;
    }
    // the 9th clock: the acknowledge bit
    this.bit = 0; this.shift = 0;
    if (this.acking) { this.acking = false; return; } // we just acknowledged a byte we received
    if (this.phase === READ) {
      if (sda) this.phase = IDLE; // the game said "no more"
      else { this.addr = (this.addr + 1) % this.size; this.byte = this.mem[this.addr]; }
    }
  }
  gotByte() {
    const b = this.shift;
    this.acking = true;
    if (this.phase === DEVICE) {
      if ((b >> 4) !== 0xa) { this.phase = IDLE; this.acking = false; return; }
      this.phase = b & 1 ? READ : ADDRESS;
    } else if (this.phase === ADDRESS) {
      if (this.c01) { this.addr = b & 0x7f; this.phase = (b >> 7) & 1 ? READ : WRITE; }
      else { this.addr = b; this.phase = WRITE; }
    } else if (this.phase === WRITE) {
      this.mem[this.addr] = b;
      // writes wrap inside a "page" (8 bytes on the 24C02, 4 on the 24C01)
      const page = this.c01 ? 4 : 8;
      this.addr = (this.addr & ~(page - 1)) | ((this.addr + 1) & (page - 1));
    }
    if (this.phase === READ) this.byte = this.mem[this.addr];
  }
  fall() {
    // the chip changes its data line while the clock is low
    if (this.phase === IDLE) this.out = 1;
    else if (this.bit === 8) this.out = this.acking ? 0 : 1;
    else this.out = this.phase === READ ? this.bitOut() : 1;
  }
}

// Mapper 18, Jaleco SS88006: Ninja Jajamaru: Ginga Daisakusen, Lord of King (J), Pizza Pop!
// Every bank number is written 4 bits at a time. The IRQ counter counts down every CPU cycle
// and can be 16, 12, 8 or 4 bits wide.
export class JalecoSS88006 extends Mapper {
  constructor(cart) {
    super(cart);
    this.prgRegs = new Uint8Array(3); this.chrRegs = new Uint8Array(8);
    this.irqReload = 0; this.irqCounter = 0; this.irqEnabled = false; this.irqMask = 0xffff;
    this.ramOn = false; this.ramWrite = false;
    this.update();
  }
  cpuRead(addr) { if (addr >= 0x6000 && addr < 0x8000 && !this.ramOn) return null; return super.cpuRead(addr); }
  cpuWrite(addr, v) {
    if (addr < 0x8000) { if (this.ramOn && this.ramWrite) super.cpuWrite(addr, v); return; }
    const r = addr & 3, n = v & 0x0f, hi = r & 1;
    const nib = (old, isHi) => (isHi ? (old & 0x0f) | (n << 4) : (old & 0xf0) | n);
    switch (addr & 0xf000) {
      case 0x8000: { const i = r >> 1; this.prgRegs[i] = nib(this.prgRegs[i], hi); this.update(); break; }
      case 0x9000:
        if (r < 2) { this.prgRegs[2] = nib(this.prgRegs[2], hi); this.update(); }
        else if (r === 2) { this.ramOn = !!(v & 1); this.ramWrite = !!(v & 2); }
        break;
      case 0xa000: case 0xb000: case 0xc000: case 0xd000: {
        const i = ((addr >> 12) - 0xa) * 2 + (r >> 1);
        this.chrRegs[i] = nib(this.chrRegs[i], hi); this.update(); break;
      }
      case 0xe000: this.irqReload = (this.irqReload & ~(0xf << (r * 4))) | (n << (r * 4)); break;
      case 0xf000:
        if (r === 0) { this.irqCounter = this.irqReload; this.irq = false; }
        else if (r === 1) {
          this.irqEnabled = !!(v & 1);
          this.irqMask = v & 8 ? 0x000f : v & 4 ? 0x00ff : v & 2 ? 0x0fff : 0xffff;
          this.irq = false;
        } else if (r === 2) this.mirroring = ["horizontal", "vertical", "single0", "single1"][v & 3];
        break;
    }
  }
  update() {
    for (let i = 0; i < 3; i++) this.setPrg8(i, this.prgRegs[i] & 0x3f);
    this.setPrg8(3, -1);
    for (let i = 0; i < 8; i++) this.setChr1(i, this.chrRegs[i]);
  }
  cpuClock() {
    if (!this.irqEnabled) return;
    // only the low "width" bits count; when they wrap from 0, the IRQ fires
    const m = this.irqMask, low = this.irqCounter & m;
    if (low === 0) this.irq = true;
    this.irqCounter = (this.irqCounter & ~m & 0xffff) | ((low - 1) & m);
  }
}

// Mapper 32, Irem G-101: Image Fight, Kaiketsu Yanchamaru 2, Major League (submapper 1: one screen).
export class IremG101 extends Mapper {
  constructor(cart) {
    super(cart);
    this.prg0 = 0; this.prg1 = 1; this.swap = false; this.major = cart.submapper === 1;
    if (this.major) this.mirroring = "single0";
    this.update();
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    switch (addr & 0xf000) {
      case 0x8000: this.prg0 = v & 0x1f; this.update(); break;
      case 0x9000: if (!this.major) { this.mirroring = v & 1 ? "horizontal" : "vertical"; this.swap = !!(v & 2); this.update(); } break;
      case 0xa000: this.prg1 = v & 0x1f; this.update(); break;
      case 0xb000: this.setChr1(addr & 7, v); break;
    }
  }
  update() {
    if (this.swap) { this.setPrg8(0, -2); this.setPrg8(2, this.prg0); } else { this.setPrg8(0, this.prg0); this.setPrg8(2, -2); }
    this.setPrg8(1, this.prg1); this.setPrg8(3, -1);
  }
}

// Mapper 33, Taito TC0190: Akira, Don Doko Don, Insector X (J), Power Blazer.
export class TaitoTC0190 extends Mapper {
  constructor(cart) { super(cart); this.noRamUnlessHeaderSays(); this.setPrg8(2, -2); this.setPrg8(3, -1); }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    this.write(addr & 0xe003, v);
  }
  write(a, v) {
    switch (a) {
      case 0x8000: this.setPrg8(0, v & 0x3f); this.mirroring = v & 0x40 ? "horizontal" : "vertical"; break;
      case 0x8001: this.setPrg8(1, v & 0x3f); break;
      case 0x8002: this.setChr1(0, v * 2); this.setChr1(1, v * 2 + 1); break;
      case 0x8003: this.setChr1(2, v * 2); this.setChr1(3, v * 2 + 1); break;
      case 0xa000: case 0xa001: case 0xa002: case 0xa003: this.setChr1(4 + (a & 3), v); break;
    }
  }
}

// Mapper 48, Taito TC0690: Bubble Bobble 2 (J), Don Doko Don 2, Flintstones: Rescue of Dino & Hoppy,
// Jetsons. The TC0190's banking plus an MMC3-style scanline IRQ (that fires a little later) and
// mirroring moved to $E000.
export class TaitoTC0690 extends TaitoTC0190 {
  constructor(cart) {
    super(cart);
    this.irqLatch = 0; this.irqCounter = 0; this.irqReload = false; this.irqEnabled = false;
    this.a12 = 0; this.a12LowSince = 0; this.irqDelay = 0;
    this.ppuTime = () => 0;
  }
  write(a, v) {
    switch (a) {
      case 0x8000: this.setPrg8(0, v & 0x3f); break; // no mirroring bit here
      case 0xc000: this.irqLatch = v ^ 0xff; break;   // written inverted
      case 0xc001: this.irqCounter = 0; this.irqReload = true; break;
      case 0xc002: this.irqEnabled = true; break;
      case 0xc003: this.irqEnabled = false; this.irq = false; this.irqDelay = 0; break;
      case 0xe000: this.mirroring = v & 0x40 ? "horizontal" : "vertical"; break;
      default: super.write(a, v);
    }
  }
  ppuBus(addr) {
    const a12 = addr & 0x1000, now = this.ppuTime();
    if (a12 && !this.a12) { if (now - this.a12LowSince >= 10) this.clockCounter(); }
    else if (!a12 && this.a12) this.a12LowSince = now;
    this.a12 = a12;
  }
  clockCounter() {
    if (this.irqCounter === 0 || this.irqReload) { this.irqCounter = this.irqLatch; this.irqReload = false; }
    else this.irqCounter--;
    if (this.irqCounter === 0 && this.irqEnabled) this.irqDelay = 4; // fires about 4 CPU cycles after an MMC3 would
  }
  cpuClock() { if (this.irqDelay && --this.irqDelay === 0) this.irq = true; }
}

// Mapper 64, Tengen RAMBO-1: Klax, Skull & Crossbones, Shinobi, Rolling Thunder (unlicensed US).
// The MMC3's big brother: 3 switchable PRG banks, an optional all-1KB CHR mode, and an IRQ
// that counts scanlines (like the MMC3) or CPU cycles / 4.
export class RAMBO1 extends Mapper {
  constructor(cart) {
    super(cart); this.noRamUnlessHeaderSays();
    this.regs = new Uint8Array(16); this.select = 0;
    this.irqLatch = 0; this.irqCounter = 0; this.irqReloadFlag = false; this.irqEnabled = false;
    this.cycleMode = false; this.prescaler = 0; this.irqDelay = 0;
    this.a12 = 0; this.a12LowSince = 0; this.ppuTime = () => 0;
    this.update();
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    const odd = addr & 1;
    switch (addr & 0xe000) {
      case 0x8000: if (odd) this.regs[this.select & 0x0f] = v; else this.select = v; this.update(); break;
      case 0xa000: if (!odd && this.cart.mirroring !== "four") this.mirroring = v & 1 ? "horizontal" : "vertical"; break;
      case 0xc000:
        if (!odd) this.irqLatch = v;
        else { this.cycleMode = !!(v & 1); this.irqReloadFlag = true; this.irqCounter = 0; this.prescaler = 0; }
        break;
      case 0xe000: if (odd) this.irqEnabled = true; else { this.irqEnabled = false; this.irq = false; this.irqDelay = 0; } break;
    }
  }
  update() {
    const r = this.regs, s = this.select, inv = s & 0x80 ? 4 : 0;
    if (s & 0x20) { // 1KB mode: R0, R8, R1, R9
      this.setChr1(0 ^ inv, r[0]); this.setChr1(1 ^ inv, r[8]); this.setChr1(2 ^ inv, r[1]); this.setChr1(3 ^ inv, r[9]);
    } else {
      this.setChr1(0 ^ inv, r[0] & 0xfe); this.setChr1(1 ^ inv, r[0] | 1); this.setChr1(2 ^ inv, r[1] & 0xfe); this.setChr1(3 ^ inv, r[1] | 1);
    }
    for (let i = 0; i < 4; i++) this.setChr1((4 + i) ^ inv, r[2 + i]);
    if (s & 0x40) { this.setPrg8(0, r[15]); this.setPrg8(1, r[7]); this.setPrg8(2, r[6]); }
    else { this.setPrg8(0, r[6]); this.setPrg8(1, r[7]); this.setPrg8(2, r[15]); }
    this.setPrg8(3, -1);
  }
  ppuBus(addr) {
    if (this.cycleMode) return;
    const a12 = addr & 0x1000, now = this.ppuTime();
    if (a12 && !this.a12) { if (now - this.a12LowSince >= 10) this.clockCounter(2); }
    else if (!a12 && this.a12) this.a12LowSince = now;
    this.a12 = a12;
  }
  clockCounter(delay) {
    if (this.irqReloadFlag) { this.irqCounter = this.irqLatch ? this.irqLatch | 1 : 0; this.irqReloadFlag = false; } // the odd "| 1" kick (Klax needs it)
    else if (this.irqCounter === 0) this.irqCounter = this.irqLatch;
    else this.irqCounter--;
    if (this.irqCounter === 0 && this.irqEnabled) this.irqDelay = delay;
  }
  cpuClock() {
    if (this.cycleMode && ++this.prescaler === 4) { this.prescaler = 0; this.clockCounter(2); }
    if (this.irqDelay && --this.irqDelay === 0) this.irq = this.irqEnabled;
  }
}

// Mapper 65, Irem H3001: Daiku no Gen-san 2, Spartan X 2, Kaiketsu Yanchamaru 3.
// A 16-bit IRQ counter that counts down each CPU cycle and stops at 0.
export class IremH3001 extends Mapper {
  constructor(cart) {
    super(cart);
    this.prg0 = 0; this.swap = false; this.irqReload = 0; this.irqCounter = 0; this.irqEnabled = false;
    this.setPrg8(1, 1); this.update();
  }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    switch (addr & 0xf000) {
      case 0x8000: this.prg0 = v; this.update(); break;
      case 0x9000:
        switch (addr & 7) {
          case 0: this.swap = !!(v & 0x80); this.update(); break;
          case 1: this.mirroring = v & 0x40 ? (v & 0x80 ? "single1" : "single0") : v & 0x80 ? "horizontal" : "vertical"; break;
          case 3: this.irqEnabled = !!(v & 0x80); this.irq = false; break;
          case 4: this.irqCounter = this.irqReload; this.irq = false; break;
          case 5: this.irqReload = (this.irqReload & 0xff) | (v << 8); break;
          case 6: this.irqReload = (this.irqReload & 0xff00) | v; break;
        }
        break;
      case 0xa000: this.setPrg8(1, v); break;
      case 0xb000: this.setChr1(addr & 7, v); break;
    }
  }
  update() {
    if (this.swap) { this.setPrg8(0, 0x3e); this.setPrg8(2, this.prg0); } else { this.setPrg8(0, this.prg0); this.setPrg8(2, 0x3e); }
    this.setPrg8(3, -1);
  }
  cpuClock() {
    if (this.irqEnabled && this.irqCounter > 0 && --this.irqCounter === 0) this.irq = true;
  }
}

// Mapper 67, Sunsoft-3: Fantasy Zone II (J), Mito Koumon II. Four 2KB CHR banks and a CPU-cycle IRQ.
export class Sunsoft3 extends Mapper {
  constructor(cart) { super(cart); this.irqCounter = 0; this.irqEnabled = false; this.highNext = true; fixLast16(this); }
  cpuWrite(addr, v) {
    if (addr < 0x8000) return super.cpuWrite(addr, v);
    if (!(addr & 0x0800)) { this.irq = false; return; } // any write with A11 clear ($8000, $9000...): IRQ acknowledge
    switch (addr & 0xf800) {
      case 0x8800: case 0x9800: case 0xa800: case 0xb800: {
        const i = ((addr >> 12) & 7); this.setChr1(i * 2, v * 2); this.setChr1(i * 2 + 1, v * 2 + 1); break;
      }
      case 0xc800:
        if (this.highNext) this.irqCounter = (this.irqCounter & 0xff) | (v << 8); else this.irqCounter = (this.irqCounter & 0xff00) | v;
        this.highNext = !this.highNext; break;
      case 0xd800: this.irqEnabled = !!(v & 0x10); this.highNext = true; break;
      case 0xe800: this.mirroring = MIRRORS[v & 3]; break;
      case 0xf800: this.setPrg16(0, v & 0x0f); break;
    }
  }
  cpuClock() {
    if (!this.irqEnabled) return;
    this.irqCounter = (this.irqCounter - 1) & 0xffff;
    if (this.irqCounter === 0xffff) { this.irqEnabled = false; this.irq = true; }
  }
}

// Mapper 68, Sunsoft-4: After Burner, Maharaja, Nantettatte!! Baseball.
// Four 2KB CHR banks, and the nametables can come from CHR ROM (After Burner's big backgrounds).
export class Sunsoft4 extends Mapper {
  constructor(cart) {
    super(cart);
    this.ntRegs = new Uint8Array(2); this.romNt = false; this.ramOn = false;
    this.mirrorMode = cart.mirroring === "vertical" ? 0 : 1;
    fixLast16(this);
  }
  cpuRead(addr) { if (addr >= 0x6000 && addr < 0x8000 && !this.ramOn) return null; return super.cpuRead(addr); }
  cpuWrite(addr, v) {
    if (addr < 0x8000) { if (this.ramOn) super.cpuWrite(addr, v); return; }
    switch (addr & 0xf000) {
      case 0x8000: case 0x9000: case 0xa000: case 0xb000: {
        const i = (addr >> 12) & 3; this.setChr1(i * 2, v * 2); this.setChr1(i * 2 + 1, v * 2 + 1); break;
      }
      case 0xc000: this.ntRegs[0] = v | 0x80; break; // the top bit is always set: the last 128KB of CHR
      case 0xd000: this.ntRegs[1] = v | 0x80; break;
      case 0xe000: this.mirrorMode = v & 3; this.romNt = !!(v & 0x10); this.mirroring = MIRRORS[v & 3]; break;
      case 0xf000: this.setPrg16(0, v & 0x0f); this.ramOn = !!(v & 0x10); break;
    }
  }
  ntRead(addr) {
    const page = this.ntBank(addr);
    if (this.romNt) return this.chr[((this.ntRegs[page] * 0x400) % this.chr.length) + (addr & 0x3ff)];
    return this.ppu.vram[(page << 10) | (addr & 0x3ff)];
  }
  ntWrite(addr, v) { if (!this.romNt) this.ppu.vram[(this.ntBank(addr) << 10) | (addr & 0x3ff)] = v; }
}

// Mapper 80, Taito X1-005: Minelvaton Saga, Kyonshiizu 2, Taito Grand Prix, Bakushou!! Jinsei Gekijou.
// Mapper 207 is the board variant (Fudou Myouou Den) that picks nametables with CHR register bit 7.
// Registers live at $7EF0-$7EFF; the save memory is 128 bytes INSIDE the chip at $7F00.
export class TaitoX1005 extends Mapper {
  constructor(cart) {
    super(cart);
    this.alt = cart.mapper === 207;
    this.ram = new Uint8Array(128); this.ramOn = false;
    this.prgRam = this.ram; // the battery-backed bit is this chip RAM
    this.ntSel = new Uint8Array(4);
    this.setPrg8(3, -1);
  }
  cpuRead(addr) {
    if (addr >= 0x7f00 && addr < 0x8000) return this.ramOn ? this.ram[addr & 0x7f] : null;
    if (addr < 0x8000) return null;
    return super.cpuRead(addr);
  }
  cpuWrite(addr, v) {
    if (addr >= 0x7f00 && addr < 0x8000) { if (this.ramOn) this.ram[addr & 0x7f] = v; return; }
    if ((addr & 0xff70) !== 0x7e70) return; // $7EF0-$7EFF (also seen at $7E70)
    switch (addr & 0x0f) {
      case 0: this.setChr1(0, v & 0xfe); this.setChr1(1, v | 1); if (this.alt) this.ntSel[0] = this.ntSel[1] = v >> 7; break;
      case 1: this.setChr1(2, v & 0xfe); this.setChr1(3, v | 1); if (this.alt) this.ntSel[2] = this.ntSel[3] = v >> 7; break;
      case 2: case 3: case 4: case 5: this.setChr1(4 + (addr & 0x0f) - 2, v); break;
      case 6: if (!this.alt) this.mirroring = v & 1 ? "vertical" : "horizontal"; break;
      case 8: case 9: this.ramOn = v === 0xa3; break;
      case 0xa: case 0xb: this.setPrg8(0, v); break;
      case 0xc: case 0xd: this.setPrg8(1, v); break;
      case 0xe: case 0xf: this.setPrg8(2, v); break;
    }
  }
  ntBank(addr) { return this.alt ? this.ntSel[(addr >> 10) & 3] : super.ntBank(addr); }
}

// Mapper 82, Taito X1-017: SD Keiji: Blader, Kyuukyoku Harikiri Stadium. 5KB of save RAM in
// three pieces, each unlocked with its own magic number.
export class TaitoX1017 extends Mapper {
  constructor(cart) {
    super(cart);
    this.prgRam = new Uint8Array(0x1400); this.hasPrgRam = true;
    this.chrRegs = new Uint8Array(6); this.invert = false; this.unlock = new Uint8Array(3);
    this.setPrg8(3, -1); this.updateChr();
  }
  ramOk(addr) {
    const off = addr - 0x6000;
    if (off >= 0x1400) return -1;
    const piece = off < 0x800 ? 0 : off < 0x1000 ? 1 : 2;
    return this.unlock[piece] === [0xca, 0x69, 0x84][piece] ? off : -1;
  }
  cpuRead(addr) {
    if (addr >= 0x6000 && addr < 0x8000) { const o = this.ramOk(addr); return o < 0 ? null : this.prgRam[o]; }
    return super.cpuRead(addr);
  }
  cpuWrite(addr, v) {
    if (addr >= 0x6000 && addr < 0x7ef0) { const o = this.ramOk(addr); if (o >= 0) this.prgRam[o] = v; return; }
    if (addr < 0x7ef0 || addr > 0x7eff) return;
    const r = addr & 0x0f;
    if (r < 6) { this.chrRegs[r] = v; this.updateChr(); }
    else if (r === 6) { this.mirroring = v & 1 ? "vertical" : "horizontal"; this.invert = !!(v & 2); this.updateChr(); }
    else if (r <= 9) this.unlock[r - 7] = v;
    else if (r <= 0xc) this.setPrg8(r - 0xa, v >> 2);
  }
  updateChr() {
    const r = this.chrRegs, inv = this.invert ? 4 : 0;
    this.setChr1(0 ^ inv, r[0] & 0xfe); this.setChr1(1 ^ inv, r[0] | 1);
    this.setChr1(2 ^ inv, r[1] & 0xfe); this.setChr1(3 ^ inv, r[1] | 1);
    for (let i = 0; i < 4; i++) this.setChr1((4 + i) ^ inv, r[2 + i]);
  }
}
