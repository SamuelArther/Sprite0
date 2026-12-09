// PPU: the NES graphics chip (2C02, NTSC).
//
// It draws the screen one dot at a time, exactly like a TV beam:
//   341 dots per scanline, 262 scanlines per frame
//   lines 0-239   = visible picture (256 x 240)
//   line  240     = idle
//   lines 241-260 = vblank (the CPU's safe time to change graphics)
//   line  261     = "pre-render", gets everything ready for line 0
// It runs 3 dots for every CPU cycle.
//
// Everything here happens on the same dot as the real chip so mid-frame tricks
// (status bars, split scrolling, sprite 0 hits) come out right.

// the odd-frame skip is decided with the rendering-enabled state from dot 338
// (found with ppu_vbl_nmi/10-even_odd_timing: 337 skips too soon, 339 too late)
const SKIP_CHECK_DOT = 338;
export class PPU {
  constructor(mapper) {
    this.mapper = mapper;
    this.vram = new Uint8Array(4096); // nametables (2KB on the console, 4KB for four-screen carts)
    this.palette = new Uint8Array(32);
    this.oam = new Uint8Array(256);   // sprite memory: 64 sprites x 4 bytes
    this.frame = new Uint16Array(256 * 240); // output: palette index | emphasis bits << 6

    // registers
    this.ctrl = 0; this.mask = 0; this.status = 0; this.oamAddr = 0;
    // "loopy" scroll registers: v = current VRAM address, t = temporary, x = fine X, w = write toggle
    this.v = 0; this.t = 0; this.fineX = 0; this.w = 0;
    this.readBuffer = 0;
    // a $2007 read doesn't fill the read buffer instantly: the PPU fetches the byte a few dots
    // later (2 dots after the CPU's read cycle ends). two reads in a row can beat it (double_2007_read)
    this.bufferFetchIn = 0; this.bufferFetchAddr = 0;

    // open bus on the PPU's own data latch. bits fade to 0 if not refreshed (~600ms)
    this.latch = 0; this.latchStamp = new Float64Array(8);

    // timing
    this.scanline = 0; this.dot = 0; this.frameCount = 0; this.oddFrame = false;
    // TV system (see region.js): NTSC unless the NES says otherwise
    this.preLine = 261; this.vblankLine = 241; this.oddSkip = true; this.swapEmphasis = false;
    this.totalDots = 0; // dots since power-on (cart chips use it for timing)
    this.frameDone = false;
    this.nmiOut = false;     // the NMI wire to the CPU
    this.suppressVbl = false;

    // background pipeline
    this.ntByte = 0; this.atBits = 0; this.patLo = 0; this.patHi = 0;
    this.bgLo = 0; this.bgHi = 0; this.atLo = 0; this.atHi = 0; // 16-bit shifters

    // sprites for the line being drawn (8 slots)
    this.sprCount = 0;
    this.sprX = new Uint8Array(8); this.sprAttr = new Uint8Array(8);
    this.sprLo = new Uint8Array(8); this.sprHi = new Uint8Array(8);
    this.sprZeroOnLine = false;
    // sprites found for the NEXT line during evaluation
    this.secOam = new Uint8Array(32); this.secCount = 0; this.secHasZero = false;
    this.evN = 0; this.evM = 0; this.evFound = 0; this.evDone = true; this.oamLatch = 0;
  }

  // the reset button: PPU registers go back to 0 and writes to $2000/$2001/$2005/$2006
  // are ignored until the end of the next vblank. VRAM, OAM and palette keep their contents.
  reset() {
    this.ctrl = 0; this.mask = 0; this.w = 0; this.t = 0; this.fineX = 0; this.readBuffer = 0;
    this.oddFrame = false; this.resetLock = true;
    this.updateNmi();
  }

  get rendering() { return (this.mask & 0x18) !== 0; }

  // ======================= PPU memory ($0000-$3FFF) =======================
  memRead(addr) {
    addr &= 0x3fff;
    if (this.mapper.ppuBus) this.mapper.ppuBus(addr);
    if (addr < 0x2000) return this.mapper.ppuRead(addr);
    if (addr < 0x3f00) {
      if (this.mapper.ntRead) return this.mapper.ntRead(addr); // carts that supply their own nametables (MMC5)
      return this.vram[(this.mapper.ntBank(addr) << 10) | (addr & 0x3ff)];
    }
    return this.palette[palIndex(addr)];
  }
  memWrite(addr, v) {
    addr &= 0x3fff;
    if (this.mapper.ppuBus) this.mapper.ppuBus(addr);
    if (addr < 0x2000) this.mapper.ppuWrite(addr, v);
    else if (addr < 0x3f00) {
      if (this.mapper.ntWrite) this.mapper.ntWrite(addr, v);
      else this.vram[(this.mapper.ntBank(addr) << 10) | (addr & 0x3ff)] = v;
    }
    else this.palette[palIndex(addr)] = v & 0x3f;
  }

  // ======================= CPU-facing registers =======================
  // the latch: what a read returns for bits the register doesn't drive
  refreshLatch(v, bits) {
    this.latch = (this.latch & ~bits) | (v & bits);
    for (let i = 0; i < 8; i++) if (bits & (1 << i)) this.latchStamp[i] = this.frameCount;
  }
  decayedLatch() {
    let v = this.latch;
    for (let i = 0; i < 8; i++) if (this.frameCount - this.latchStamp[i] > 36) v &= ~(1 << i);
    this.latch = v;
    return v;
  }

  setRegion(r) { this.preLine = r.lines - 1; this.vblankLine = r.vblankLine; this.oddSkip = r.oddSkip; this.swapEmphasis = !!r.swapEmphasis; }

  readReg(reg) {
    let v;
    switch (reg) {
      case 2: { // PPUSTATUS: vblank, sprite 0 hit, sprite overflow
        v = (this.status & 0xe0) | (this.decayedLatch() & 0x1f);
        this.status &= ~0x80; // reading clears vblank
        this.w = 0;
        // reading right as vblank is about to start cancels it for this frame
        if (this.scanline === this.vblankLine && this.dot === 1) this.suppressVbl = true;
        this.updateNmi();
        this.refreshLatch(v, 0xe0);
        return v;
      }
      case 4: { // OAMDATA
        const busy = this.rendering && this.scanline < 240 && this.dot >= 1 && this.dot <= 256;
        v = busy ? this.oamLatch : this.oam[this.oamAddr];
        if ((this.oamAddr & 3) === 2) v &= 0xe3; // attribute bits 2-4 don't exist
        this.refreshLatch(v, 0xff);
        return v;
      }
      case 7: { // PPUDATA
        const addr = this.v & 0x3fff;
        if (addr >= 0x3f00) {
          // palette reads come back right away (with open bus in the top 2 bits),
          // and the buffer gets the nametable byte "under" the palette
          v = (this.palette[palIndex(addr)] & (this.mask & 1 ? 0x30 : 0x3f)) | (this.decayedLatch() & 0xc0);
          this.startBufferFetch(addr - 0x1000);
          this.refreshLatch(v, 0x3f);
        } else {
          v = this.readBuffer; // normal reads are delayed by one
          this.startBufferFetch(addr);
          this.refreshLatch(v, 0xff);
        }
        this.incrementV();
        return v;
      }
      default: return this.decayedLatch(); // write-only registers
    }
  }

  writeReg(reg, v) {
    this.refreshLatch(v, 0xff);
    if (this.resetLock && (reg === 0 || reg === 1 || reg === 5 || reg === 6)) return;
    switch (reg) {
      case 0: // PPUCTRL
        this.ctrl = v;
        this.t = (this.t & ~0x0c00) | ((v & 3) << 10);
        this.updateNmi(); // turning NMI on during vblank fires one right away
        break;
      case 1: this.mask = v; break;
      case 3: this.oamAddr = v; break;
      case 4: this.oam[this.oamAddr] = v; this.oamAddr = (this.oamAddr + 1) & 0xff; break;
      case 5: // PPUSCROLL: first write = X, second = Y
        if (!this.w) { this.t = (this.t & ~0x1f) | (v >> 3); this.fineX = v & 7; }
        else this.t = (this.t & ~0x73e0) | ((v & 7) << 12) | ((v & 0xf8) << 2);
        this.w ^= 1;
        break;
      case 6: // PPUADDR: first write = high byte, second = low byte
        if (!this.w) this.t = (this.t & 0xff) | ((v & 0x3f) << 8);
        else { this.t = (this.t & 0x7f00) | v; this.v = this.t; this.busAddr(); }
        this.w ^= 1;
        break;
      case 7: // PPUDATA
        this.memWrite(this.v, v);
        this.incrementV();
        break;
    }
  }

  startBufferFetch(addr) { this.bufferFetchAddr = addr; this.bufferFetchIn = 4; }

  // $2007 access moves v. during rendering the chip glitches and bumps BOTH scroll counters instead
  incrementV() {
    if (this.rendering && (this.scanline < 240 || this.scanline === this.preLine)) { this.incX(); this.incY(); }
    else this.v = (this.v + (this.ctrl & 4 ? 32 : 1)) & 0x7fff;
    this.busAddr();
  }
  busAddr() { if (this.mapper.ppuBus && !(this.rendering && (this.scanline < 240 || this.scanline === this.preLine))) this.mapper.ppuBus(this.v & 0x3fff); }

  updateNmi() { this.nmiOut = !!(this.status & 0x80) && !!(this.ctrl & 0x80); }

  // ======================= scroll counter helpers =======================
  incX() { // coarse X, wraps into the next nametable horizontally
    if ((this.v & 0x1f) === 31) { this.v &= ~0x1f; this.v ^= 0x0400; } else this.v++;
  }
  incY() { // fine Y, then coarse Y, wraps into the next nametable vertically
    if ((this.v & 0x7000) !== 0x7000) { this.v += 0x1000; return; }
    this.v &= ~0x7000;
    let y = (this.v & 0x03e0) >> 5;
    if (y === 29) { y = 0; this.v ^= 0x0800; } else if (y === 31) y = 0; else y++;
    this.v = (this.v & ~0x03e0) | (y << 5);
  }
  copyX() { this.v = (this.v & ~0x041f) | (this.t & 0x041f); }
  copyY() { this.v = (this.v & ~0x7be0) | (this.t & 0x7be0); }

  // ======================= one dot =======================
  tick() {
    this.totalDots++;
    if (this.bufferFetchIn && --this.bufferFetchIn === 0) this.readBuffer = this.memRead(this.bufferFetchAddr);
    const line = this.scanline, dot = this.dot;
    const visible = line < 240, pre = line === this.preLine;

    if (this.rendering && (visible || pre)) {
      this.backgroundFetch(dot);
      if (visible && dot >= 1 && dot <= 256) this.evaluateStep(line, dot);
      if (dot >= 257 && dot <= 320) { this.oamAddr = 0; this.spriteFetch(dot, pre); }
      if (pre && dot >= 280 && dot <= 304) this.copyY();
    }
    if (visible && dot >= 1 && dot <= 256) this.drawPixel(dot - 1, line);
    if (this.rendering && (visible || pre)) {
      if ((dot >= 1 && dot <= 256) || (dot >= 321 && dot <= 336)) this.shiftBg();
    }

    // vblank on / off
    if (line === this.vblankLine && dot === 1) {
      if (!this.suppressVbl) this.status |= 0x80;
      this.suppressVbl = false;
      this.updateNmi();
      this.frameDone = true;
    }
    if (pre && dot === 1) { this.status &= ~0xe0; this.updateNmi(); this.resetLock = false; }

    // advance the beam. odd frames skip the last pre-render dot when rendering is on (NTSC only)
    this.dot++;
    if (pre && dot === SKIP_CHECK_DOT) this.skipDot = this.oddFrame && this.rendering && this.oddSkip;
    if (pre && this.dot === 340 && this.skipDot) this.dot = 341;
    if (this.dot > 340) {
      this.dot = 0;
      this.scanline++;
      if (this.scanline > this.preLine) { this.scanline = 0; this.frameCount++; this.oddFrame = !this.oddFrame; }
    }
  }

  // ---------- background: fetch 1 tile every 8 dots ----------
  backgroundFetch(dot) {
    const fetching = (dot >= 1 && dot <= 256) || (dot >= 321 && dot <= 336);
    if (fetching) {
      switch ((dot - 1) & 7) {
        case 0:
          this.loadShifters();
          this.ntByte = this.memRead(0x2000 | (this.v & 0x0fff));
          break;
        case 2: {
          const at = this.memRead(0x23c0 | (this.v & 0x0c00) | ((this.v >> 4) & 0x38) | ((this.v >> 2) & 7));
          const shift = ((this.v >> 4) & 4) | (this.v & 2); // which 16x16 quadrant
          this.atBits = (at >> shift) & 3;
          break;
        }
        case 4: this.patLo = this.memRead(this.bgPatternAddr()); break;
        case 6: this.patHi = this.memRead(this.bgPatternAddr() + 8); break;
        case 7: this.incX(); break;
      }
    }
    if (dot === 256) this.incY();
    else if (dot === 257) { this.loadShifters(); this.copyX(); }
    else if (dot === 337 || dot === 339) this.ntByte = this.memRead(0x2000 | (this.v & 0x0fff)); // 2 unused fetches
  }
  bgPatternAddr() { return ((this.ctrl & 0x10) << 8) | (this.ntByte << 4) | ((this.v >> 12) & 7); }
  loadShifters() {
    this.bgLo = (this.bgLo & 0xff00) | this.patLo;
    this.bgHi = (this.bgHi & 0xff00) | this.patHi;
    this.atLo = (this.atLo & 0xff00) | (this.atBits & 1 ? 0xff : 0);
    this.atHi = (this.atHi & 0xff00) | (this.atBits & 2 ? 0xff : 0);
  }
  shiftBg() {
    this.bgLo = (this.bgLo << 1) & 0xffff; this.bgHi = (this.bgHi << 1) & 0xffff;
    this.atLo = (this.atLo << 1) & 0xffff; this.atHi = (this.atHi << 1) & 0xffff;
  }

  // ---------- sprites ----------
  spriteHeight() { return this.ctrl & 0x20 ? 16 : 8; }

  // sprite evaluation runs dot by dot like the real chip, so the overflow flag
  // gets set on the exact dot and $2004 reads mid-line see what the chip sees.
  //   dots 1-64:   clear secondary OAM to $FF
  //   dots 65-256: walk OAM 1 byte every 2 dots, copying up to 8 sprites on the next line
  // includes the hardware's broken overflow check (after 8 sprites it steps n AND m on a miss)
  evaluateStep(line, dot) {
    if (dot <= 64) {
      this.oamLatch = 0xff;
      if (!(dot & 1)) this.secOam[(dot >> 1) - 1] = 0xff;
      if (dot === 64) { this.evN = 0; this.evM = 0; this.evFound = 0; this.evDone = false; this.secHasZero = false; }
      return;
    }
    if (dot & 1) { this.oamLatch = this.oam[(this.evN * 4 + this.evM) & 0xff]; return; } // odd dot: read
    if (dot === 256) this.secCount = this.evFound;
    if (this.evDone) return;
    const b = this.oamLatch, h = this.spriteHeight();
    if (this.evFound < 8) {
      if (this.evM === 0) {
        this.secOam[this.evFound * 4] = b;
        if (line - b >= 0 && line - b < h) { if (this.evN === 0) this.secHasZero = true; this.evM = 1; }
        else if (++this.evN === 64) this.evDone = true;
      } else {
        this.secOam[this.evFound * 4 + this.evM] = b;
        if (++this.evM === 4) { this.evM = 0; this.evFound++; if (++this.evN === 64) this.evDone = true; }
      }
    } else if (line - b >= 0 && line - b < h) {
      this.status |= 0x20; this.evDone = true; // sprite overflow
    } else {
      this.evM = (this.evM + 1) & 3;
      if (++this.evN === 64) this.evDone = true;
    }
    if (dot === 256) this.secCount = this.evFound;
  }

  // dots 257-320: 8 slots x 8 dots. load each sprite's pattern bytes for the next line.
  // empty slots still fetch tile $FF (cart chips like MMC3 count on these reads)
  spriteFetch(dot, pre) {
    const slot = (dot - 257) >> 3, step = (dot - 257) & 7;
    if (step !== 4 && step !== 6) {
      if (dot === 257) { this.sprCount = pre ? 0 : this.secCount; this.sprZeroOnLine = !pre && this.secHasZero; }
      return;
    }
    const s = pre ? 0xff : 0;
    const y = pre ? 0xff : this.secOam[slot * 4];
    const tile = pre ? 0xff : this.secOam[slot * 4 + 1];
    const attr = pre ? 0xff : this.secOam[slot * 4 + 2];
    const x = pre ? 0xff : this.secOam[slot * 4 + 3];
    const h = this.spriteHeight();
    let row = (this.scanline - y) & 0xff;
    if (attr & 0x80) row = h - 1 - row; // vertical flip
    let addr;
    if (h === 16) addr = ((tile & 1) << 12) | ((tile & 0xfe) << 4) | ((row & 8) << 1) | (row & 7);
    else addr = ((this.ctrl & 0x08) << 9) | (tile << 4) | (row & 7);
    const used = !pre && slot < this.secCount && s === 0;
    if (step === 4) {
      let b = this.memRead(addr);
      if (!used) b = 0;
      else if (attr & 0x40) b = flip(b);
      this.sprLo[slot] = b; this.sprAttr[slot] = attr; this.sprX[slot] = x;
    } else {
      let b = this.memRead(addr + 8);
      if (!used) b = 0;
      else if (attr & 0x40) b = flip(b);
      this.sprHi[slot] = b;
    }
  }

  // ---------- put one pixel on the screen ----------
  drawPixel(x, y) {
    let bg = 0, bgPal = 0;
    if (this.mask & 0x08 && (x >= 8 || this.mask & 0x02)) {
      const bit = 0x8000 >> this.fineX;
      bg = (this.bgLo & bit ? 1 : 0) | (this.bgHi & bit ? 2 : 0);
      bgPal = (this.atLo & bit ? 1 : 0) | (this.atHi & bit ? 2 : 0);
    }
    let spr = 0, sprPal = 0, behind = false, zero = false;
    if (this.mask & 0x10 && (x >= 8 || this.mask & 0x04)) {
      for (let i = 0; i < this.sprCount; i++) {
        const off = x - this.sprX[i];
        if (off < 0 || off > 7) continue;
        const p = ((this.sprLo[i] >> (7 - off)) & 1) | (((this.sprHi[i] >> (7 - off)) & 1) << 1);
        if (!p) continue;
        spr = p; sprPal = this.sprAttr[i] & 3; behind = !!(this.sprAttr[i] & 0x20);
        zero = i === 0 && this.sprZeroOnLine;
        break;
      }
    }
    // sprite 0 hit: an opaque sprite-0 pixel over an opaque background pixel (never at x=255)
    if (zero && bg && x !== 255 && this.rendering) this.status |= 0x40;

    let color;
    if (spr && (!bg || !behind)) color = 0x10 | (sprPal << 2) | spr;
    else if (bg) color = (bgPal << 2) | bg;
    else color = 0;
    let out;
    if (!this.rendering && (this.v & 0x3f00) === 0x3f00) out = this.palette[palIndex(this.v)]; // "background palette hack"
    else out = this.palette[palIndex(0x3f00 | color)];
    if (this.mask & 1) out &= 0x30; // grayscale
    // emphasis bits (red, green, blue) go along with each pixel. a PAL PPU has red and green swapped
    let emph = this.mask & 0xe0;
    if (this.swapEmphasis) emph = (emph & 0x80) | ((emph & 0x20) << 1) | ((emph & 0x40) >> 1);
    this.frame[y * 256 + x] = out | (emph << 1);
  }
}

// palette mirrors: $3F10/$3F14/$3F18/$3F1C are the same bytes as $3F00/$3F04/$3F08/$3F0C
function palIndex(addr) {
  let i = addr & 0x1f;
  if ((i & 0x13) === 0x10) i &= 0x0f;
  return i;
}
function flip(b) {
  b = ((b & 0xf0) >> 4) | ((b & 0x0f) << 4);
  b = ((b & 0xcc) >> 2) | ((b & 0x33) << 2);
  return ((b & 0xaa) >> 1) | ((b & 0x55) << 1);
}
