// The Famicom Disk System (FDS): a disk drive that sits under the Famicom, released in Japan in 1986.
// Games came on small floppy disks (Zelda, Metroid and Kid Icarus first came out on it), with
// two sides, and saved straight onto the disk.
//
// The "RAM adapter" cartridge plugged into the Famicom holds:
//   - an 8KB BIOS ROM at $E000-$FFFF (the boot screen + the disk-loading code). Nintendo's isn't
//     included: put your own dump at ~/.sprite0/bios/disksys.rom. Without one, Sprite0 uses its
//     own BIOS (src/fdsbios.js), written from the public documentation of what it does
//   - 32KB of RAM at $6000-$DFFF where games load their code, and 8KB of CHR RAM
//   - the 2C33 chip: disk drive control, a timer IRQ, and one extra sound channel (a 64-step
//     wavetable with a frequency modulator: the FDS's famous soft, flutey sound)
// Written from the nesdev wiki pages "Family Computer Disk System", "FDS disk format" and "FDS audio".
import { Mapper } from "./mapper-base.js";
import { sprite0FdsBios } from "./fdsbios.js";

export const SIDE_SIZE = 65500; // one disk side in a .fds file

// .fds files: an optional 16-byte header ("FDS" + $1A + number of sides), then the sides.
// Raw files start right at a side's disk info block: $01 "*NINTENDO-HVC*"
export function isFdsImage(bytes) {
  if (bytes.length < 16) return false;
  if (bytes[0] === 0x46 && bytes[1] === 0x44 && bytes[2] === 0x53 && bytes[3] === 0x1a) return true;
  return bytes[0] === 0x01 && String.fromCharCode(...bytes.subarray(1, 15)) === "*NINTENDO-HVC*";
}
// bios: your own dump of Nintendo's BIOS (8KB). Leave it out to use Sprite0's built-in one
export function loadFDS(bytes, bios) {
  const builtinBios = !bios;
  if (builtinBios) bios = sprite0FdsBios();
  if (bios.length !== 8192) throw new Error(`the FDS BIOS should be 8192 bytes, this one is ${bios.length}`);
  const data = bytes[0] === 0x46 ? bytes.subarray(16) : bytes;
  const count = Math.max(1, Math.floor(data.length / SIDE_SIZE));
  const sides = [];
  for (let i = 0; i < count; i++) sides.push(data.slice(i * SIDE_SIZE, (i + 1) * SIDE_SIZE));
  return {
    fds: true, builtinBios, sides, prg: new Uint8Array(bios), chr: new Uint8Array(8192), chrIsRAM: true,
    mapper: "FDS", submapper: 0, nes2: false, mirroring: "horizontal", battery: false, prgRamSize: 0x8000, chrRamSize: 8192,
  };
}

// ---------- disk layout ----------
// A .fds file only has the blocks themselves. A real disk also has gaps (blank space) before
// each block, a $80 "here comes a block" mark, and 2 CRC check bytes after it.
// We rebuild that so the drive below can read it byte by byte, like the real thing.
const LEAD_IN = Math.floor(28300 / 8), GAP = 976 / 8; // in bytes
const blockLength = (type, data, at, lastSize) => (type === 1 ? 56 : type === 2 ? 2 : type === 3 ? 16 : type === 4 ? 1 + lastSize : 0);
function crc16(bytes) { // the FDS's CRC (polynomial $8408, starting with the $80 mark)
  let crc = 0x8000;
  for (const b of bytes) for (let i = 0; i < 8; i++) { const bit = (crc ^ (b >> i)) & 1; crc >>= 1; if (bit) crc ^= 0x8408; }
  return crc;
}
export function gapSide(side) {
  const out = new Uint8Array(SIDE_SIZE + 0x4000); // room for all the gaps and CRCs
  let o = LEAD_IN, i = 0, lastSize = 0;
  while (i < side.length) {
    const type = side[i];
    const len = blockLength(type, side, i, lastSize);
    if (!len || i + len > side.length) break;
    if (type === 3) lastSize = side[i + 13] | (side[i + 14] << 8);
    const block = side.subarray(i, i + len);
    if (o + len + 3 + GAP > out.length) break;
    out[o++] = 0x80;
    out.set(block, o); o += len;
    const crc = crc16([0x80, ...block, 0, 0]);
    out[o++] = crc & 0xff; out[o++] = crc >> 8;
    o += GAP;
    i += len;
  }
  return out;
}
// and back: pull the blocks out of a gapped side (after the game wrote to it) to save as .fds
export function ungapSide(disk) {
  const side = new Uint8Array(SIDE_SIZE);
  let i = 0, o = 0, lastSize = 0;
  while (i < disk.length) {
    while (i < disk.length && disk[i] === 0) i++;
    if (i >= disk.length || disk[i] !== 0x80) break;
    i++;
    const type = disk[i], len = blockLength(type, disk, i, lastSize);
    if (!len || type > 4 || o + len > SIDE_SIZE) break;
    if (type === 3) lastSize = disk[i + 13] | (disk[i + 14] << 8);
    side.set(disk.subarray(i, i + len), o); o += len;
    i += len + 2;
  }
  return side;
}

const BYTE_CYCLES = 149; // the disk moves one byte past the head about every 149 CPU cycles (96.4kbit/s)
const MOD_STEPS = [0, 1, 2, 4, 0, -4, -2, -1]; // mod table entry -> how the mod counter changes (4 = reset)
const MASTER_VOL = [1, 2 / 3, 2 / 4, 2 / 5];

export class FDS extends Mapper {
  constructor(cart) {
    super(cart);
    this.isFDS = true;
    this.prgRam = new Uint8Array(0x8000);
    // every side with its gaps rebuilt, one after another in one block of memory
    this.gapLen = SIDE_SIZE + 0x4000;
    this.diskData = new Uint8Array(this.gapLen * cart.sides.length);
    cart.sides.forEach((s, i) => this.diskData.set(gapSide(s), i * this.gapLen));
    this.side = 0; this.inserted = true; this.diskDirty = false;
    // drive
    this.diskOn = false; this.soundOn = false; // $4023
    this.control = 0x2e;                       // $4025
    this.pos = 0; this.byteTimer = BYTE_CYCLES; this.delay = 0; this.endOfHead = false;
    this.gapEnded = false; this.readData = 0; this.writeData = 0; this.transferFlag = false;
    this.diskIrq = false; this.crcStep = 0;
    // timer IRQ
    this.timerReload = 0; this.timerCounter = 0; this.timerOn = false; this.timerRepeat = false; this.timerIrq = false;
    // sound
    this.wave = new Uint8Array(64); this.waveWrite = false; this.masterVol = 0;
    this.pitch = 0; this.waveHalt = true; this.envHalt = false; this.waveAcc = 0; this.waveAddr = 0;
    this.volEnv = 0; this.volGain = 0; this.volTimer = 0; this.outVol = 0;
    this.modEnv = 0; this.modGain = 0; this.modTimer = 0;
    this.modFreq = 0; this.modHalt = true; this.modAcc = 0; this.modTable = new Uint8Array(32); this.modPos = 0; this.modCounter = 0;
    this.envSpeed = 0xe8; this.tick16 = 0; this.filtered = 0;
    this.mirroring = "horizontal";
  }

  // ---------- memory ----------
  cpuRead(addr) {
    if (addr >= 0xe000) return this.prg[addr & 0x1fff];
    if (addr >= 0x6000) return this.prgRam[addr - 0x6000];
    if (addr >= 0x4040 && addr < 0x4080) return this.wave[addr & 0x3f] | 0x40; // top bits: open bus ($40)
    switch (addr) {
      case 0x4030: {
        // status: bit 0 timer IRQ, bit 1 a byte went by, bit 4 CRC error (never: our CRCs are always right),
        // bit 6 the head reached the end of the disk. reading it acknowledges both IRQs
        const v = (this.timerIrq ? 1 : 0) | (this.transferFlag ? 2 : 0) | (this.endOfHead ? 0x40 : 0) | 0x80;
        this.timerIrq = false; this.transferFlag = false; this.diskIrq = false; this.updateIrq();
        return v;
      }
      case 0x4031: { const v = this.readData; this.transferFlag = false; this.diskIrq = false; this.updateIrq(); return v; }
      case 0x4032: {
        // drive status: bit 0 = no disk, bit 1 = not ready, bit 2 = write protected (or no disk)
        const noDisk = !this.inserted;
        const notReady = noDisk || !(this.control & 1) || this.endOfHead || this.delay > 0;
        return 0x40 | (noDisk ? 1 : 0) | (notReady ? 2 : 0) | (noDisk ? 4 : 0);
      }
      case 0x4033: return 0x80; // expansion port: bit 7 = the drive's batteries are fine
      case 0x4090: return this.volGain | 0x40;
      case 0x4092: return this.modGain | 0x40;
    }
    return null;
  }
  cpuWrite(addr, v) {
    if (addr >= 0x6000 && addr < 0xe000) { this.prgRam[addr - 0x6000] = v; return; }
    if (addr >= 0x4040 && addr < 0x4080) { if (this.waveWrite) this.wave[addr & 0x3f] = v & 0x3f; return; }
    if (addr >= 0x4080 && addr <= 0x408a) { if (this.soundOn) this.soundWrite(addr, v); return; }
    if (addr === 0x4023) {
      this.diskOn = !!(v & 1); this.soundOn = !!(v & 2);
      if (!this.diskOn) { this.timerOn = false; this.timerIrq = false; this.diskIrq = false; this.updateIrq(); }
      return;
    }
    if (!this.diskOn) return;
    switch (addr) {
      case 0x4020: this.timerReload = (this.timerReload & 0xff00) | v; break;
      case 0x4021: this.timerReload = (this.timerReload & 0x00ff) | (v << 8); break;
      case 0x4022:
        this.timerRepeat = !!(v & 1); this.timerOn = !!(v & 2);
        if (this.timerOn) this.timerCounter = this.timerReload;
        this.timerIrq = false; this.updateIrq();
        break;
      case 0x4024: this.writeData = v; this.transferFlag = false; this.diskIrq = false; this.updateIrq(); break;
      case 0x4025:
        // bit 0 motor on, bit 1 reset the transfer (head back to the start), bit 2 read (1) / write (0),
        // bit 3 mirroring, bit 4 "send the CRC now", bit 6 start reading/writing, bit 7 IRQ on each byte
        if ((v & 0x40) && !(this.control & 0x40)) this.gapEnded = false; // a new block: wait for its $80 mark
        this.control = v;
        this.mirroring = v & 8 ? "horizontal" : "vertical";
        this.diskIrq = false; this.updateIrq();
        break;
    }
  }
  updateIrq() { this.irq = this.timerIrq || this.diskIrq; }

  // ---------- disks ----------
  get sideCount() { return this.diskData.length / this.gapLen; }
  disk(i = this.side) { return this.diskData.subarray(i * this.gapLen, (i + 1) * this.gapLen); }
  eject() { this.inserted = false; this.pos = 0; this.gapEnded = false; }
  insert(side) { const n = this.sideCount; this.side = ((side % n) + n) % n; this.inserted = true; this.pos = 0; this.delay = 50000; }
  // the disk(s) as a .fds file (no header), for saving
  exportDisk() {
    const out = new Uint8Array(SIDE_SIZE * this.sideCount);
    for (let i = 0; i < this.sideCount; i++) out.set(ungapSide(this.disk(i)), i * SIDE_SIZE);
    return out;
  }
  importDisk(bytes) {
    const n = Math.min(this.sideCount, Math.floor(bytes.length / SIDE_SIZE));
    for (let i = 0; i < n; i++) this.diskData.set(gapSide(bytes.subarray(i * SIDE_SIZE, (i + 1) * SIDE_SIZE)), i * this.gapLen);
  }

  // ---------- once per CPU cycle ----------
  cpuClock() {
    if (this.diskOn) {
      if (this.timerOn) {
        if (this.timerCounter === 0) {
          this.timerIrq = true; this.updateIrq();
          this.timerCounter = this.timerReload;
          if (!this.timerRepeat) this.timerOn = false;
        } else this.timerCounter--;
      }
      this.clockDrive();
    }
    if (this.soundOn) this.clockSound();
  }
  clockDrive() {
    const c = this.control;
    if (!this.inserted || !(c & 1)) return; // no disk / motor off
    if (c & 2) { this.pos = 0; this.endOfHead = false; this.gapEnded = false; this.byteTimer = BYTE_CYCLES; return; } // held at the start
    if (this.delay > 0) { this.delay--; return; }
    if (--this.byteTimer > 0) return;
    this.byteTimer = BYTE_CYCLES;
    const disk = this.disk();
    if (this.pos >= disk.length) {
      // the head hit the inner edge: it flies back to the start, which takes a moment
      this.endOfHead = true; this.pos = 0; this.gapEnded = false; this.delay = 50000;
      return;
    }
    this.endOfHead = false;
    const irqOn = !!(c & 0x80);
    if (c & 4) { // reading
      const b = disk[this.pos];
      if (!(c & 0x40)) this.gapEnded = false;          // not reading a block: just spinning past
      else if (!this.gapEnded) { if (b === 0x80) this.gapEnded = true; } // waiting for the $80 start mark
      else { this.readData = b; this.transferFlag = true; if (irqOn) { this.diskIrq = true; this.updateIrq(); } }
    } else { // writing
      if (!(c & 0x10)) {
        disk[this.pos] = c & 0x40 ? this.writeData : 0x00; // bit 6 off = writing blank gap
        this.crcStep = 0;
        this.transferFlag = true; if (irqOn) { this.diskIrq = true; this.updateIrq(); }
      } else if (this.crcStep < 2) { disk[this.pos] = 0; this.crcStep++; } // the CRC bytes (we never check them)
      this.diskDirty = true;
    }
    this.pos++;
  }

  // ---------- sound ----------
  soundWrite(addr, v) {
    switch (addr) {
      case 0x4080: this.volEnv = v; this.volTimer = 0; if (v & 0x80) { this.volGain = v & 0x3f; if (!this.volGain) this.outVol = 0; } break;
      case 0x4082: this.pitch = (this.pitch & 0xf00) | v; break;
      case 0x4083:
        this.pitch = (this.pitch & 0xff) | ((v & 0x0f) << 8);
        this.waveHalt = !!(v & 0x80); this.envHalt = !!(v & 0x40);
        if (this.waveHalt) { this.waveAcc = 0; this.waveAddr = 0; }
        if (this.envHalt) { this.volTimer = 0; this.modTimer = 0; }
        break;
      case 0x4084: this.modEnv = v; this.modTimer = 0; if (v & 0x80) this.modGain = v & 0x3f; break;
      case 0x4085: this.modCounter = ((v & 0x7f) << 25) >> 25; break; // 7-bit signed
      case 0x4086: this.modFreq = (this.modFreq & 0xf00) | v; break;
      case 0x4087:
        this.modFreq = (this.modFreq & 0xff) | ((v & 0x0f) << 8);
        this.modHalt = !!(v & 0x80);
        if (this.modHalt) this.modAcc &= ~0x1fff;
        break;
      case 0x4088:
        if (this.modHalt) { this.modTable[this.modPos] = v & 7; this.modPos = (this.modPos + 1) & 31; this.modAcc = (this.modAcc & 0xfff) | (this.modPos << 13); }
        break;
      case 0x4089: this.waveWrite = !!(v & 0x80); this.masterVol = v & 3; break;
      case 0x408a: this.envSpeed = v; break;
    }
  }
  // an envelope moves its gain one step every 8 x (speed+1) x (master speed+1) cycles
  envelope(reg, gain, timer) {
    if (reg & 0x80 || this.envHalt || !this.envSpeed) return [gain, timer];
    const period = 8 * ((reg & 0x3f) + 1) * (this.envSpeed + 1) / (this.waveHalt ? 4 : 1);
    if (++timer < period) return [gain, timer];
    if (reg & 0x40) { if (gain < 32) gain++; } else if (gain > 0) gain--;
    return [gain, 0];
  }
  clockSound() {
    [this.volGain, this.volTimer] = this.envelope(this.volEnv, this.volGain, this.volTimer);
    [this.modGain, this.modTimer] = this.envelope(this.modEnv, this.modGain, this.modTimer);
    // the wave and the modulator move every 16 CPU cycles
    if (++this.tick16 >= 16) {
      this.tick16 = 0;
      if (!this.modHalt && this.modFreq) {
        const before = this.modAcc >> 12;
        this.modAcc = (this.modAcc + this.modFreq) & 0x3ffff;
        if ((this.modAcc >> 12) !== before) { // the 64-step table address moved: apply the entry (each one twice)
          const e = this.modTable[(this.modAcc >> 13) & 31];
          this.modCounter = e === 4 ? 0 : (((this.modCounter + MOD_STEPS[e]) & 0x7f) << 25) >> 25;
        }
      }
      if (!this.waveHalt) {
        // pitch modulation (straight from the nesdev wiki's description of the chip's math)
        let temp = this.modCounter * this.modGain;
        if ((temp & 0x0f) && !(temp & 0x800)) temp += 0x20;
        temp = ((temp + 0x400) >> 4) & 0xff;
        const wavePitch = (this.pitch * temp) & 0xfffff;
        this.waveAcc = (this.waveAcc + wavePitch) & 0xffffff;
        const addr = this.waveAcc >> 18;
        if (addr < this.waveAddr) this.outVol = Math.min(32, this.volGain); // volume changes land when the wave starts over
        this.waveAddr = addr;
      }
    }
    // the output goes through a soft low-pass filter (about 2kHz) on the RAM adapter
    const level = this.waveWrite ? 0 : this.wave[this.waveAddr] * this.outVol * MASTER_VOL[this.masterVol];
    this.filtered += (level - this.filtered) * 0.00700;
  }
  // full volume is about 2.4x an APU pulse channel at full volume
  audioOut() { return this.filtered * (0.358 / 2016); }
}
