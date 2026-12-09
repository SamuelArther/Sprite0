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
// a $2001 write reaches the rendering circuits a few dots late (4 dots after the CPU write here).
// (AccuracyCoin measured 2-5 dots on real consoles; these values make its OAM corruption, frozen OAM2
// and stale shifter tests line up, and keep blargg's sprite_overflow 5.Emulator right too)
const RENDER_ON_DELAY = 4, RENDER_OFF_DELAY = 4;
// the second $2006 write copies t into v a few dots after the CPU write (this many ticks, counting
// the one the write happens in). Landing between a fetch's ALE dot and its read dot gives a
// "hybrid" address (AccuracyCoin "Hybrid Addresses")
const V_SET_DELAY = 4;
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
    // later (about 3 dots after the CPU's read cycle ends, see fillBuffer). two reads in a row can
    // beat it (double_2007_read)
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
    this.bgLo = 0; this.bgHi = 0; this.atLo = 0; this.atHi = 0; this.atLatch = 0; // 16-bit shifters

    // ---- sprites, modeled on the real chip's parts ----
    // 8 sprite "slots" for the line being drawn: two pattern shift registers, an attribute
    // latch, and a down-counter loaded with the X position. While a slot is "counting" its
    // counter ticks down once per pixel; when it hits 0 the slot starts shifting out pixels.
    this.sprLo = new Uint8Array(8); this.sprHi = new Uint8Array(8);
    this.sprAttr = new Uint8Array(8); this.sprX = new Uint8Array(8);
    this.sprCounting = new Uint8Array(8);
    this.sprStartIn = 0;       // dot 339 tells the slots to start counting; it arrives at the end of the next line's dot 0
    this.spr0Next = false;     // the first sprite evaluated was in range: slot 0 is "sprite 0" next line
    this.spr0Line = false;     // ...for the line being drawn now
    // secondary OAM ("OAM2"): the up-to-8 sprites found for the next line (32 bytes)
    this.oam2 = new Uint8Array(32).fill(0xff);
    this.oam2Addr = 0;         // 5-bit address into OAM2
    this.oam2Full = false;     // OAM2's address wrapped around: it's frozen until the chip clears this
    this.oamBuffer = 0;        // the byte the OAM circuitry is holding (what $2004 reads while rendering)
    this.evStep = 0;           // which byte of a sprite evaluation is on: 0 = Y, 1 = tile, 2 = attributes, 3 = X
    this.evDone = false;       // evaluation walked off the end of OAM
    this.evOverflowCopy = false; // after finding a 9th sprite: stepping through its other 3 bytes
    this.fY = 0; this.fTile = 0; this.fAttr = 0; this.fX = 0; this.fLo = 0; this.fHi = 0; // sprite fetch latches
    // OAM corruption: turning rendering off mid-line leaves a "seed" row that gets overwritten later
    this.prevRendering = false; this.corruptRow = -1;
    this.lateReg = 0;
    this.renderWas = false; this.renderIn = 0;
    this.flagsNext = 0; // sprite 0 hit / overflow found this dot, reaching $2002 on the next
    // the PPU's memory bus (see ale/busRead): the outside latch holding the low 8 address bits,
    // the high 6 bits put out on the last ALE dot, the last byte read, and what the bus did this dot
    this.octal = 0; this.aleHi = 0; this.busData = 0; this.busPhase = 0; this.sprAddr = 0;
    this.vSetIn = 0;          // countdown until a second $2006 write reaches v
    this.incPending = false; // a $2007 read during rendering moves v when its bus read happens
  }

  // the reset button: PPU registers go back to 0 and writes to $2000/$2001/$2005/$2006
  // are ignored until the end of the next vblank. VRAM, OAM and palette keep their contents.
  reset() {
    this.ctrl = 0; this.mask = 0; this.w = 0; this.t = 0; this.fineX = 0; this.readBuffer = 0;
    this.oddFrame = false; this.resetLock = true; this.vSetIn = 0;
    this.updateNmi();
  }

  // "rendering is on" (background or sprites shown). A $2001 write reaches the rendering circuits
  // a few dots late (RENDER_ON_DELAY / RENDER_OFF_DELAY), which matters for mid-line tricks
  get rendering() { return this.renderIn ? this.renderWas : (this.mask & 0x18) !== 0; }

  // ======================= PPU memory ($0000-$3FFF) =======================
  memRead(addr) {
    addr &= 0x3fff;
    if (this.mapper.ppuBus) this.mapper.ppuBus(addr);
    return this.fetch(addr);
  }
  // the memory read itself (the address is already on the bus)
  fetch(addr) {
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
        this.lateReg = 2;
        return v;
      }
      case 4: { // OAMDATA
        // while rendering, you see whatever byte the sprite circuitry is holding right then
        // (sampled at the END of the CPU's read, see finishRead)
        v = this.renderLine() ? this.oamBuffer : this.oam[this.oamAddr];
        this.lateReg = 4;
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
        // while rendering, v moves (the glitchy way) when the read's own bus read happens, not now
        if (this.renderLine()) this.incPending = true; else this.incrementV();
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
      case 1:
        if (!this.renderIn) this.renderWas = (this.mask & 0x18) !== 0; // keep the old state until it arrives
        this.renderIn = (v & 0x18) ? RENDER_ON_DELAY : RENDER_OFF_DELAY;
        this.mask = v;
        break;
      case 3: this.oamAddr = v; break;
      case 4:
        // while rendering, the write doesn't reach OAM; it just bumps the address to the next sprite
        if (this.renderLine()) this.oamAddr = (this.oamAddr + 4) & 0xfc;
        else { this.oam[this.oamAddr] = (this.oamAddr & 3) === 2 ? v & 0xe3 : v; this.oamAddr = (this.oamAddr + 1) & 0xff; }
        break;
      case 5: // PPUSCROLL: first write = X, second = Y
        if (!this.w) { this.t = (this.t & ~0x1f) | (v >> 3); this.fineX = v & 7; }
        else this.t = (this.t & ~0x73e0) | ((v & 7) << 12) | ((v & 0xf8) << 2);
        this.w ^= 1;
        break;
      case 6: // PPUADDR: first write = high byte, second = low byte
        if (!this.w) this.t = (this.t & 0xff) | ((v & 0x3f) << 8);
        else { this.t = (this.t & 0x7f00) | v; this.vSetIn = V_SET_DELAY; } // v catches up a few dots later
        this.w ^= 1;
        break;
      case 7: // PPUDATA
        this.memWrite(this.v, v);
        this.incrementV();
        break;
    }
  }

  // A CPU read lasts a while, and some bits are only sampled when it ENDS (M2 going low), almost
  // 2 dots after it starts: the sprite flags in $2002 and the byte $2004 shows while rendering.
  // (the vblank flag is latched at the start.) The CPU calls this when its read cycle is over.
  finishRead(v) {
    const reg = this.lateReg; this.lateReg = 0;
    if (reg === 2) v = (v & ~0x60) | (this.status & 0x60);
    else if (reg === 4 && this.renderLine()) v = this.oamBuffer;
    else return v;
    this.refreshLatch(v, reg === 2 ? 0x60 : 0xff);
    return v;
  }
  // a line where the chip is fetching for the picture right now (visible lines + pre-render, rendering on)
  renderLine() { return this.rendering && (this.scanline < 240 || this.scanline === this.preLine); }

  startBufferFetch(addr) { this.bufferFetchAddr = addr; this.bufferFetchIn = 5; }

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
    if (this.renderIn) this.renderIn--;
    if (this.flagsNext) { this.status |= this.flagsNext; this.flagsNext = 0; }
    this.busPhase = 0;
    if (this.vSetIn && --this.vSetIn === 0) { this.v = this.t; this.busAddr(); }
    const line = this.scanline, dot = this.dot;
    const visible = line < 240, pre = line === this.preLine;

    const rendering = this.rendering;
    if (visible || pre) {
      if (!rendering && this.prevRendering) this.renderingOff(dot);
      else if (rendering && this.corruptRow >= 0) this.corruptOam();
      if (rendering) {
        this.backgroundFetch(dot);
        this.spriteStep(line, dot, pre);
        if (pre && dot >= 280 && dot <= 304) this.copyY();
      } else if (dot >= 257 && dot <= 320) this.latchSpriteByte(dot); // the OAM2 reads go on in forced blank
    }
    this.prevRendering = rendering;
    if (this.bufferFetchIn && --this.bufferFetchIn === 0) this.fillBuffer();
    if (visible && dot >= 1 && dot <= 256) this.drawPixel(dot - 1, line, this.spritePixel(rendering));
    // dot 339 tells the sprite slots to start counting; the signal arrives 3 dots later (end of dot 0).
    // On a frame that skips the pre-render line's last dot it arrives one dot into line 0 instead:
    // the slots haven't started counting at dot 1, so each one shifts out its first pixel at x=0, and
    // the counters (already running) put the other 7 pixels one dot early. (A composite 2C02 thing,
    // AccuracyCoin "Sprites On Scanline 0": sprite 0 hits at x=0 every other frame)
    if (this.sprStartIn && --this.sprStartIn === 0) {
      this.sprCounting.fill(1);
      if (dot === 1) for (let i = 0; i < 8; i++) if (this.sprX[i]) this.sprX[i]--;
    }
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
    if (pre && dot === SKIP_CHECK_DOT) this.skipDot = this.oddFrame && (this.mask & 0x18) !== 0 && this.oddSkip;
    if (pre && this.dot === 340 && this.skipDot) this.dot = 341;
    if (this.dot > 340) {
      this.dot = 0;
      this.scanline++;
      if (this.scanline > this.preLine) { this.scanline = 0; this.frameCount++; this.oddFrame = !this.oddFrame; }
    }
  }

  // ---------- background: fetch 1 tile every 8 dots ----------
  // each fetch is an ALE dot then a read dot (see ale/busRead). Every 8 dots: nametable byte,
  // attribute byte, pattern low plane, pattern high plane
  backgroundFetch(dot) {
    const fetching = (dot >= 1 && dot <= 256) || (dot >= 321 && dot <= 336);
    if (fetching) {
      switch ((dot - 1) & 7) {
        case 0: this.loadShifters(); this.ale(this.ntAddr()); break;
        case 1: this.ntByte = this.busRead(this.ntAddr()); break;
        case 2: this.ale(this.atAddr()); break;
        case 3: {
          const at = this.busRead(this.atAddr());
          const shift = ((this.v >> 4) & 4) | (this.v & 2); // which 16x16 quadrant
          this.atBits = (at >> shift) & 3;
          break;
        }
        case 4: this.ale(this.bgPatternAddr()); break;
        case 5: this.patLo = this.busRead(this.bgPatternAddr()); break;
        case 6: this.ale(this.bgPatternAddr() + 8); break;
        case 7: this.patHi = this.busRead(this.bgPatternAddr() + 8); this.incX(); break;
      }
    } else if (dot >= 257 && dot <= 320) {
      // during the sprite fetch the background side still makes 2 nametable reads per sprite
      // (the first one, on dot 257, from v before its horizontal reset)
      const step = (dot - 257) & 7;
      if (step === 0 || step === 2) this.ale(this.ntAddr());
      else if (step === 1 || step === 3) this.busRead(this.ntAddr());
    } else if (dot === 337 || dot === 339) this.ale(this.ntAddr()); // 2 unused nametable fetches
    else if (dot === 338 || dot === 340) this.ntByte = this.busRead(this.ntAddr());
    if (dot === 256) this.incY();
    else if (dot === 257) { this.loadShifters(); this.copyX(); }
  }
  ntAddr() { return 0x2000 | (this.v & 0x0fff); }
  atAddr() { return 0x23c0 | (this.v & 0x0c00) | ((this.v >> 4) & 0x38) | ((this.v >> 2) & 7); }

  // ---------- the PPU's memory bus ----------
  // The PPU's address and data share 8 pins, so every read takes 2 dots:
  //   ALE dot:  the address goes out, and a latch outside the chip (the "octal latch") keeps its low 8 bits
  //   read dot: the chip reads from the high 6 address bits as they are NOW plus the latched low byte
  // So if v changes between the two dots (a $2006 write), the read comes from a mix of the two
  // addresses (AccuracyCoin "Hybrid Addresses"). Rendering does this nonstop: ALE on odd dots, reads on even.
  ale(addr) {
    addr &= 0x3fff;
    this.octal = addr & 0xff; this.aleHi = addr & 0x3f00; this.busPhase = 1;
    if (this.mapper.ppuBus) this.mapper.ppuBus(addr);
  }
  busRead(addr) {
    const hi = addr & 0x3f00, a = hi | this.octal;
    if (hi !== this.aleHi && this.mapper.ppuBus) { this.aleHi = hi; this.mapper.ppuBus(a); }
    this.busPhase = 2;
    return (this.busData = this.fetch(a >= 0x3f00 ? a - 0x1000 : a)); // palette RAM is inside the chip, not on this bus
  }
  // a $2007 read's own bus read lands now (see readReg). Its ALE came 2 dots earlier.
  //  - rendering read memory this same dot: the read buffer gets that byte
  //  - rendering was putting out an address (ALE) this dot: ALE and read at once make the octal latch
  //    feed back on itself. It keeps the byte that was on the bus, and the read (and rendering's
  //    next read) come from the new high bits plus that byte (AccuracyCoin "ALE + Read")
  //  - the bus was idle (vblank, forced blank): a plain read
  fillBuffer() {
    if (this.busPhase === 2) this.readBuffer = this.busData;
    else if (this.busPhase === 1) {
      this.octal = this.busData;
      const a = this.aleHi | this.octal;
      this.readBuffer = this.busData = this.fetch(a >= 0x3f00 ? a - 0x1000 : a);
    } else this.readBuffer = this.memRead(this.bufferFetchAddr);
    if (this.incPending) { this.incPending = false; this.incrementV(); }
  }
  bgPatternAddr() { return ((this.ctrl & 0x10) << 8) | (this.ntByte << 4) | ((this.v >> 12) & 7); }
  loadShifters() {
    this.bgLo = (this.bgLo & 0xff00) | this.patLo;
    this.bgHi = (this.bgHi & 0xff00) | this.patHi;
    this.atLo = (this.atLo & 0xff00) | (this.atBits & 1 ? 0xff : 0);
    this.atHi = (this.atHi & 0xff00) | (this.atBits & 2 ? 0xff : 0);
    this.atLatch = this.atBits;
  }
  // each shift brings a new bit in at the bottom: always 0 for the low pattern plane, always 1 for
  // the high plane, and the attribute latch's bits for the attribute shifters. Normally a reload
  // replaces them before they're seen, but skip a reload (rendering off at just the right dot)
  // and they show up on screen (AccuracyCoin "BG Serial In")
  shiftBg() {
    this.bgLo = (this.bgLo << 1) & 0xffff; this.bgHi = ((this.bgHi << 1) | 1) & 0xffff;
    this.atLo = ((this.atLo << 1) | (this.atLatch & 1)) & 0xffff; this.atHi = ((this.atHi << 1) | (this.atLatch >> 1)) & 0xffff;
  }

  // ---------- sprites ----------
  spriteHeight() { return this.ctrl & 0x20 ? 16 : 8; }

  // The sprite circuitry, one dot at a time, the way the real chip does it (nesdev wiki "PPU sprite
  // evaluation", plus 100thCoin's AccuracyCoin notes, which map out every dot of it):
  //   dots 1-64:    fill OAM2 with $FF
  //   dots 65-256:  "evaluation": walk OAM looking for sprites on the next line, copying them to OAM2.
  //                 OAMADDR ($2003) IS the pointer it walks with, so a game that leaves it at an odd
  //                 value gets the famous misaligned-OAM glitches
  //   dots 257-320: "fetch": read OAM2 back, 8 dots per sprite, and load each slot's pattern + counter
  //   dots 321-340: idle (OAM2's address is stuck at 0)
  spriteStep(line, dot, pre) {
    if (dot === 0) return;
    if (dot >= 1 && dot <= 64) {
      // pre-render line: the chip's "visible" signal is off, so its writes turn into reads
      if (dot & 1) this.oamBuffer = pre ? this.oam2[this.oam2Addr] : 0xff;
      else { if (!pre) this.oam2[this.oam2Addr] = 0xff; if (dot < 64) this.oam2Inc(); }
      if (dot === 63) this.oam2Full = false;
    } else if (dot <= 256) {
      if (dot === 65) { this.oam2Addr = 0; this.evStep = 0; this.evDone = false; this.evOverflowCopy = false; this.spr0Next = false; }
      if (dot === 255) this.oam2Full = false; // (the pre-render line too: a frozen OAM2 address thaws here)
      if (pre) { this.oamBuffer = dot & 1 ? this.oam[this.oamAddr] : this.oam2[this.oam2Addr]; return; } // no evaluation on pre-render
      if (dot & 1) this.oamBuffer = this.oam[this.oamAddr]; // odd dots: read OAM
      else this.evaluate(line, dot);                         // even dots: act on what was read
    } else if (dot <= 320) {
      if (dot === 257) { this.oam2Addr = 0; this.spr0Line = this.spr0Next; }
      this.oamAddr = 0; // the fetch keeps OAMADDR at 0
      this.fetchSprite(line, dot, pre);
    } else {
      this.oamBuffer = this.oam2[this.oam2Addr];
      if (dot === 339) { this.oam2Full = false; this.oam2Addr = 0; this.sprStartIn = 3; }
    }
  }
  // OAM2's address counts up, unless it has already wrapped around (then it's frozen until cleared)
  oam2Inc() {
    if (this.oam2Full) return;
    this.oam2Addr = (this.oam2Addr + 1) & 31;
    if (this.oam2Addr === 0) this.oam2Full = true;
  }
  // move OAMADDR; going past $FF means every sprite has been looked at
  oamStep(next) { if (next > 0xff) this.evDone = true; this.oamAddr = next & 0xff; }
  inRange(v, line) { const d = line - v; return d >= 0 && d < this.spriteHeight(); }

  evaluate(line, dot) {
    const b = this.oamBuffer, a = this.oamAddr;
    if (this.evDone) { // nothing left: keep stepping, OAM2 only gets read now
      this.oamBuffer = this.oam2[this.oam2Addr];
      this.oamAddr = (a + 4) & 0xff;
      return;
    }
    if (!this.oam2Full) { // still room: every byte read gets written to OAM2
      this.oam2[this.oam2Addr] = b;
      if (this.evStep === 0) {
        if (this.inRange(b, line)) {
          if (dot === 66) this.spr0Next = true; // the FIRST sprite looked at counts as "sprite 0"
          this.oam2Inc(); this.oamStep(a + 1); this.evStep = 1;
        } else this.oamStep((a + 4) & 0x1fc);   // skip to the next sprite (and realign to a multiple of 4)
      } else if (this.evStep < 3) { this.oam2Inc(); this.oamStep(a + 1); this.evStep++; }
      else { // the X byte goes through the same in-range check, and if it "fails" the address realigns
        this.oam2Inc(); this.oamStep(this.inRange(b, line) ? a + 1 : (a + 1) & 0x1fc); this.evStep = 0;
      }
      return;
    }
    // OAM2 is full: look for a 9th sprite to set the overflow flag, with the chip's famous bug
    this.oamBuffer = this.oam2[this.oam2Addr];
    if (this.evOverflowCopy) { // stepping through the found sprite's other bytes
      if (this.evStep < 3) { this.oamStep(a + 1); this.evStep++; }
      else { this.oamStep(this.inRange(b, line) ? a + 1 : (a + 1) & 0x1fc); this.evDone = true; }
    } else if (this.inRange(b, line)) {
      this.flagsNext |= 0x20; // sprite overflow (shows up in $2002 one dot later)
      this.evOverflowCopy = true; this.evStep = 1; this.oamStep(a + 1);
    } else {
      // the bug: on a miss it moves to the next sprite AND the next byte (so it checks tiles,
      // attributes and X positions as if they were Y positions)
      this.oamStep(((a + 4) & 0x1fc) | ((a + 1) & 3));
    }
  }

  // sprite fetch: 8 dots per slot. dots 0-3 read the sprite's 4 bytes from OAM2 (X gets re-read until
  // dot 7), dots 4-7 fetch its pattern. OAM2's address steps on dots 0, 1, 2 and 7
  fetchSprite(line, dot, pre) {
    const slot = (dot - 257) >> 3, step = (dot - 257) & 7;
    this.latchSpriteByte(dot);
    // pattern fetch: ALE on steps 4 and 6, reads on 5 and 7 (steps 0-3 are the background side's nametable reads)
    if (step === 4 || step === 6) {
      const h = this.spriteHeight();
      let row = this.spriteRow(line, pre) & (h - 1);
      if (this.fAttr & 0x80) row = h - 1 - row; // vertical flip
      const tile = this.fTile;
      this.sprAddr = h === 16 ? ((tile & 1) << 12) | ((tile & 0xfe) << 4) | ((row & 8) << 1) | (row & 7)
        : ((this.ctrl & 0x08) << 9) | (tile << 4) | (row & 7);
      this.ale(step === 4 ? this.sprAddr : this.sprAddr + 8);
    } else if (step === 5 || step === 7) {
      let v = this.busRead(step === 5 ? this.sprAddr : this.sprAddr + 8);
      const row = this.spriteRow(line, pre);
      if (row < 0 || row >= this.spriteHeight()) v = 0; // not on this line: the slot gets a see-through sprite
      else if (this.fAttr & 0x40) v = flip(v);
      if (step === 5) this.fLo = v; else this.fHi = v;
    }
    if (step === 7) { // load the slot
      this.sprLo[slot] = this.fLo; this.sprHi[slot] = this.fHi;
      this.sprAttr[slot] = this.fAttr; this.sprX[slot] = this.fX;
    }
    if (step <= 2 || step === 7) this.oam2Inc();
  }

  // the pre-render line is line 261, but the range check only sees the low 8 bits: line 5
  spriteRow(line, pre) { return (pre ? line & 0xff : line) - this.fY; }

  // read OAM2 into the fetch latch for this step (Y, tile, attributes, then X)
  latchSpriteByte(dot) {
    const step = (dot - 257) & 7, b = this.oamBuffer = this.oam2[this.oam2Addr];
    if (step === 0) this.fY = b; else if (step === 1) this.fTile = b; else if (step === 2) this.fAttr = b; else this.fX = b;
  }

  // the sprite pixel for this dot (0 = none), as bits: color 0-3 | palette << 2 | behind << 4 | slot 0 << 5
  spritePixel(rendering) {
    let out = 0;
    for (let i = 0; i < 8; i++) {
      if (this.sprCounting[i]) { // still counting down to its X position (this keeps going in forced blank)
        if (this.sprX[i] === 0) this.sprCounting[i] = 0; else { this.sprX[i]--; continue; }
      }
      if (!rendering) continue; // forced blank: the shifters hold still
      const lo = this.sprLo[i], hi = this.sprHi[i];
      this.sprLo[i] = lo << 1; this.sprHi[i] = hi << 1;
      const p = (lo >> 7) | ((hi >> 7) << 1);
      if (p && !out) out = p | ((this.sprAttr[i] & 3) << 2) | (this.sprAttr[i] & 0x20 ? 0x10 : 0) | (i === 0 ? 0x20 : 0);
    }
    return out;
  }

  // rendering was just switched on or off in the middle of a line where the chip was working.
  // switching OFF leaves OAM2's address as a "seed"; the next dot with rendering back ON, OAM row 0
  // (bytes 0-7) gets copied over the row the seed points at. (AccuracyCoin "OAM Corruption")
  renderingOff(dot) {
    let seed = this.oam2Addr;
    if (dot >= 66 && dot <= 257) seed = ((seed + 3) & ~3) & 31; // during evaluation it rounds up to a whole sprite
    this.corruptRow = seed;
  }
  corruptOam() {
    const r = this.corruptRow * 8;
    for (let i = 0; i < 8; i++) this.oam[r + i] = this.oam[i];
    this.oam2[this.corruptRow] = this.oam2[0];
    this.corruptRow = -1;
  }

  // ---------- put one pixel on the screen ----------
  drawPixel(x, y, sp) {
    let bg = 0, bgPal = 0;
    if (this.mask & 0x08 && (x >= 8 || this.mask & 0x02)) {
      const bit = 0x8000 >> this.fineX;
      bg = (this.bgLo & bit ? 1 : 0) | (this.bgHi & bit ? 2 : 0);
      bgPal = (this.atLo & bit ? 1 : 0) | (this.atHi & bit ? 2 : 0);
    }
    let spr = 0, sprPal = 0, behind = false, zero = false;
    if (sp && this.mask & 0x10 && (x >= 8 || this.mask & 0x04)) {
      spr = sp & 3; sprPal = (sp >> 2) & 3; behind = !!(sp & 0x10); zero = !!(sp & 0x20) && this.spr0Line;
    }
    // sprite 0 hit: an opaque sprite-0 pixel over an opaque background pixel (never at x=255)
    if (zero && bg && x !== 255 && this.rendering) this.flagsNext |= 0x40; // shows up in $2002 one dot later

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
