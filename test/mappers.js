// Register-level checks for mappers that have no test ROM of their own
// (Camerica, NINA-03/06, Namco 108, MMC5 details, FME-7 IRQ...). Holy Mapperel and the
// MMC3 tests in test/suite.js cover the rest on real game-like code.
// Fake ROMs: every 8KB PRG bank starts with its bank number then $FF (for bus-conflict writes),
// every 1KB CHR bank starts with its bank number.
// run: node test/mappers.js
import { NES } from "../src/nes.js";

function makeRom(mapper, { prgKB = 128, chrKB = 64, flags6 = 0, sub = -1 } = {}) {
  const prg = new Uint8Array(prgKB * 1024), chr = new Uint8Array(chrKB * 1024);
  for (let b = 0; b < prg.length / 0x2000; b++) { prg[b * 0x2000] = b; prg[b * 0x2000 + 1] = 0xff; }
  for (let b = 0; b < chr.length / 0x400; b++) chr[b * 0x400] = b;
  // reset vector -> $FFF0: JMP $FFF0 (an idle loop, so the CPU never touches the mapper)
  prg.set([0x4c, 0xf0, 0xff], prg.length - 16);
  prg[prg.length - 4] = 0xf0; prg[prg.length - 3] = 0xff;
  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set([0x4e, 0x45, 0x53, 0x1a, prgKB / 16, chrKB / 8, ((mapper & 15) << 4) | flags6, mapper & 0xf0]);
  if (sub >= 0) { rom[7] |= 0x08; rom[8] = sub << 4; rom[10] = 0x70; } // NES 2.0 header with a submapper (and 8KB RAM)
  rom.set(prg, 16); rom.set(chr, 16 + prg.length);
  return new NES(rom);
}

let fails = 0, checks = 0;
function eq(what, got, want) {
  checks++;
  if (got !== want) { fails++; console.log(`FAIL ${what}: got ${got}, want ${want}`); }
}
const prgAt = (nes, a) => nes.mapper.cpuRead(a);       // bank number shown at CPU address a
const chrAt = (nes, a) => nes.mapper.ppuRead(a);       // bank number shown at PPU address a (1KB aligned)

{ // 7 AxROM
  const n = makeRom(7);
  n.mapper.cpuWrite(0x8000, 0x13);
  eq("AxROM 32KB bank 3", prgAt(n, 0x8000), 12); eq("AxROM $E000", prgAt(n, 0xe000), 15);
  eq("AxROM single screen", n.mapper.mirroring, "single1");
}
{ // 9 MMC2 + 10 MMC4: tile $FD/$FE latches
  for (const m of [9, 10]) {
    const n = makeRom(m);
    n.mapper.cpuWrite(0xb000, 1); n.mapper.cpuWrite(0xc000, 2); n.mapper.cpuWrite(0xd000, 3); n.mapper.cpuWrite(0xe000, 4);
    eq(`M${m} left starts on $FE bank`, chrAt(n, 0x0000), 8);
    chrAt(n, 0x0fd8); // the PPU fetching tile $FD's graphics flips the latch
    eq(`M${m} left now $FD bank`, chrAt(n, 0x0000), 4);
    chrAt(n, 0x0fe9);
    eq(`M${m} $0FE9 ${m === 9 ? "ignored" : "latches"}`, chrAt(n, 0x0000), m === 9 ? 4 : 8);
    chrAt(n, 0x1fdb);
    eq(`M${m} right half $FD`, chrAt(n, 0x1000), 12);
    n.mapper.cpuWrite(0xa000, 5);
    eq(`M${m} PRG`, prgAt(n, 0x8000), m === 9 ? 5 : 10);
    eq(`M${m} fixed`, prgAt(n, 0xe000), 15);
  }
}
{ // 11 Color Dreams (bus conflicts: write where the ROM holds $FF)
  const n = makeRom(11);
  n.mapper.cpuWrite(0x8001, 0x31);
  eq("ColorDreams PRG", prgAt(n, 0x8000), 4); eq("ColorDreams CHR", chrAt(n, 0x0000), 24);
}
{ // 34 NINA-001 (CHR ROM bigger than 8KB) and BNROM
  const n = makeRom(34);
  n.mapper.cpuWrite(0x7ffd, 1); n.mapper.cpuWrite(0x7ffe, 2); n.mapper.cpuWrite(0x7fff, 3);
  eq("NINA-001 PRG", prgAt(n, 0x8000), 4); eq("NINA-001 CHR lo", chrAt(n, 0), 8); eq("NINA-001 CHR hi", chrAt(n, 0x1000), 12);
  eq("NINA-001 RAM kept the byte", n.mapper.cpuRead(0x7ffd), 1);
  const b = makeRom(34, { chrKB: 8 });
  b.mapper.cpuWrite(0x8001, 2);
  eq("BNROM PRG", prgAt(b, 0x8000), 8);
}
{ // 66 GxROM
  const n = makeRom(66, { chrKB: 32 });
  n.mapper.cpuWrite(0x8001, 0x21);
  eq("GxROM PRG", prgAt(n, 0x8000), 8); eq("GxROM CHR", chrAt(n, 0), 8);
}
{ // 71 Camerica
  const n = makeRom(71);
  n.mapper.cpuWrite(0xc000, 2);
  eq("Camerica PRG", prgAt(n, 0x8000), 4); eq("Camerica fixed", prgAt(n, 0xc000), 14);
  eq("Camerica keeps header mirroring", n.mapper.mirroring, "horizontal");
  n.mapper.cpuWrite(0x9000, 0x10);
  eq("Fire Hawk single screen", n.mapper.mirroring, "single1");
}
{ // 79 NINA-03/06
  const n = makeRom(79, { prgKB: 64 });
  n.mapper.cpuWrite(0x4100, 0x0b);
  eq("NINA-03 PRG", prgAt(n, 0x8000), 4); eq("NINA-03 CHR", chrAt(n, 0), 24);
  n.mapper.cpuWrite(0x4000 + 0x200, 0); // A8 clear: not the register
  eq("NINA-03 decode", prgAt(n, 0x8000), 4);
}
{ // 206 Namco 108
  const n = makeRom(206);
  n.mapper.cpuWrite(0x8000, 6); n.mapper.cpuWrite(0x8001, 3);
  n.mapper.cpuWrite(0x8000, 0); n.mapper.cpuWrite(0x8001, 5);
  n.mapper.cpuWrite(0x8000, 2); n.mapper.cpuWrite(0x8001, 9);
  eq("108 PRG", prgAt(n, 0x8000), 3); eq("108 fixed", prgAt(n, 0xc000), 14);
  eq("108 2KB CHR ignores bit 0", chrAt(n, 0x0000), 4); eq("108 CHR", chrAt(n, 0x1000), 9);
}
{ // 69 FME-7
  const n = makeRom(69), m = n.mapper;
  const cmd = (c, v) => { m.cpuWrite(0x8000, c); m.cpuWrite(0xa000, v); };
  cmd(9, 5); cmd(3, 7);
  eq("FME-7 PRG", prgAt(n, 0x8000), 5); eq("FME-7 CHR", chrAt(n, 0x0c00), 7); eq("FME-7 fixed", prgAt(n, 0xe000), 15);
  cmd(8, 3); eq("FME-7 ROM at $6000", prgAt(n, 0x6000), 3);
  cmd(8, 0x40); eq("FME-7 RAM off = open bus", m.cpuRead(0x6000), null);
  cmd(8, 0xc0); m.cpuWrite(0x6000, 0x99); eq("FME-7 RAM", m.cpuRead(0x6000), 0x99);
  cmd(0x0e, 2); cmd(0x0f, 0); cmd(0x0d, 0x81);
  for (let i = 0; i < 2; i++) m.cpuClock();
  eq("FME-7 IRQ not yet at 0", m.irq, false);
  m.cpuClock(); eq("FME-7 IRQ when wrapping past 0", m.irq, true);
  cmd(0x0d, 0x81); eq("FME-7 IRQ ack", m.irq, false);
}
{ // 5 MMC5
  const n = makeRom(5, { prgKB: 256, chrKB: 256 }), m = n.mapper;
  eq("MMC5 power-on last bank", prgAt(n, 0xe000), 31);
  m.cpuWrite(0x5100, 3); m.cpuWrite(0x5114, 0x81); m.cpuWrite(0x5115, 0x82); m.cpuWrite(0x5116, 0x83); m.cpuWrite(0x5117, 0x04);
  eq("MMC5 mode 3", [0x8000, 0xa000, 0xc000, 0xe000].map((a) => prgAt(n, a)).join(), "1,2,3,4");
  m.cpuWrite(0x5100, 1); m.cpuWrite(0x5115, 0x87); m.cpuWrite(0x5117, 0x09);
  eq("MMC5 mode 1", [0x8000, 0xa000, 0xc000, 0xe000].map((a) => prgAt(n, a)).join(), "6,7,8,9");
  m.cpuWrite(0x5100, 0); m.cpuWrite(0x5117, 0x0f);
  eq("MMC5 mode 0", [0x8000, 0xe000].map((a) => prgAt(n, a)).join(), "12,15");
  // RAM: protected until $5102=2 and $5103=1
  m.cpuWrite(0x5113, 1); m.cpuWrite(0x6000, 0x55); eq("MMC5 RAM protected", m.cpuRead(0x6000), 0);
  m.cpuWrite(0x5102, 2); m.cpuWrite(0x5103, 1); m.cpuWrite(0x6000, 0x55); eq("MMC5 RAM write", m.cpuRead(0x6000), 0x55);
  m.cpuWrite(0x5113, 0); eq("MMC5 RAM bank", m.cpuRead(0x6000), 0);
  m.cpuWrite(0x5100, 3); m.cpuWrite(0x5114, 0x01); eq("MMC5 RAM at $8000", m.cpuRead(0x8000), 0x55);
  // multiplier
  m.cpuWrite(0x5205, 200); m.cpuWrite(0x5206, 100);
  eq("MMC5 multiply", m.cpuRead(0x5205) | (m.cpuRead(0x5206) << 8), 20000);
  // ExRAM as CPU RAM (mode 2), read-only (mode 3), open bus (mode 0/1)
  m.cpuWrite(0x5104, 2); m.cpuWrite(0x5c10, 0x42); eq("ExRAM mode 2", m.cpuRead(0x5c10), 0x42);
  m.cpuWrite(0x5104, 3); m.cpuWrite(0x5c10, 0x43); eq("ExRAM mode 3 read-only", m.cpuRead(0x5c10), 0x42);
  m.cpuWrite(0x5104, 0); eq("ExRAM mode 0 open bus", m.cpuRead(0x5c10), null);
  // nametable mapping: quadrant 1 = ExRAM, 2 = fill, 3 = CIRAM page 1
  m.cpuWrite(0x5105, 0b01_11_10_00); m.cpuWrite(0x5106, 0x77); m.cpuWrite(0x5107, 2);
  eq("MMC5 NT ExRAM", n.ppu.memRead(0x2410), 0x42);
  eq("MMC5 fill tile", n.ppu.memRead(0x2805), 0x77); eq("MMC5 fill attr", n.ppu.memRead(0x2bc1), 0xaa);
  n.ppu.memWrite(0x2c01, 0x31); eq("MMC5 CIRAM page 1", n.ppu.vram[0x401], 0x31);
  // CHR: 1KB mode, 8x8 sprites use set A for everything while rendering
  m.cpuWrite(0x5101, 3);
  for (let i = 0; i < 8; i++) m.cpuWrite(0x5120 + i, 10 + i);
  for (let i = 0; i < 4; i++) m.cpuWrite(0x5128 + i, 40 + i);
  eq("MMC5 $2007 uses last written set", chrAt(n, 0x1400), 41);
  m.cpuWrite(0x5101, 0); m.cpuWrite(0x5127, 2);
  eq("MMC5 8KB mode", chrAt(n, 0x0c00), 19);
  m.cpuWrite(0x5130, 1); m.cpuWrite(0x5120, 0x05);
  eq("MMC5 $5130 upper bits latched on write", m.chrRegs[0], 0x105);
}
// ---------------- Konami VRC ----------------
{ // VRC4 on all three wirings it can have on mapper 21/23/25 (and the swap mode + 9-bit CHR banks)
  for (const [m, a0, a1] of [[21, 0x02, 0x04], [21, 0x40, 0x80], [23, 0x01, 0x02], [23, 0x04, 0x08], [25, 0x02, 0x01], [25, 0x08, 0x04]]) {
    const n = makeRom(m, { prgKB: 256, chrKB: 256 }), w = (base, r, v) => n.mapper.cpuWrite(base | (r & 1 ? a0 : 0) | (r & 2 ? a1 : 0), v);
    w(0x8000, 0, 5); w(0xa000, 0, 6);
    eq(`VRC4 m${m} PRG`, [0x8000, 0xa000, 0xc000, 0xe000].map((a) => prgAt(n, a)).join(), "5,6,30,31");
    w(0x9000, 2, 2); eq(`VRC4 m${m} swap mode`, [0x8000, 0xc000].map((a) => prgAt(n, a)).join(), "30,5");
    w(0xd000, 2, 0x3); w(0xd000, 3, 0x1a); // bank 5 (PPU $1400): low nibble 3, high bits $1A -> $1A3
    eq(`VRC4 m${m} 9-bit CHR`, chrAt(n, 0x1400), 0xa3); // (wraps at 256KB = 256 banks)
    w(0x9000, 0, 3); eq(`VRC4 m${m} mirroring`, n.mapper.mirroring, "single1");
  }
  // IRQ, CPU-cycle mode: counts up from the latch and fires when it passes $FF
  const n = makeRom(21), m = n.mapper;
  m.cpuWrite(0xf000, 0x0d); m.cpuWrite(0xf002, 0x0f); // latch $FD
  m.cpuWrite(0xf004, 0x07);                              // enable, cycle mode, re-enable after ack
  m.cpuClock(); m.cpuClock(); eq("VRC4 IRQ not yet", m.irq, false);
  m.cpuClock(); eq("VRC4 IRQ fires passing $FF", m.irq, true);
  m.cpuWrite(0xf006, 0); eq("VRC4 IRQ ack", m.irq, false);
  // scanline mode: 341 dots = 113.67 CPU cycles per count
  m.cpuWrite(0xf000, 0x0f); m.cpuWrite(0xf002, 0x0f); m.cpuWrite(0xf004, 0x02);
  let c = 0; while (!m.irq && c < 1000) { m.cpuClock(); c++; }
  eq("VRC4 scanline-mode IRQ after one line", c, 114);
}
{ // VRC2a (22): CHR banks ignore their lowest bit; $6000 one-bit latch
  const n = makeRom(22, { chrKB: 128 }), m = n.mapper;
  m.cpuWrite(0xb000, 0x06); m.cpuWrite(0xb002, 0x01); // bank 0 = $16 >> 1
  eq("VRC2a CHR >> 1", chrAt(n, 0), 0x0b);
  m.cpuWrite(0x9000, 1); eq("VRC2 mirroring", m.mirroring, "horizontal");
}
{ // VRC1 (75)
  const n = makeRom(75), m = n.mapper;
  m.cpuWrite(0x8000, 3); m.cpuWrite(0xa000, 4); m.cpuWrite(0xc000, 5); m.cpuWrite(0xe000, 2); m.cpuWrite(0x9000, 0x05);
  eq("VRC1 PRG", [0x8000, 0xa000, 0xc000, 0xe000].map((a) => prgAt(n, a)).join(), "3,4,5,15");
  eq("VRC1 CHR + high bit", chrAt(n, 0), (2 | 16) * 4 % 64); eq("VRC1 mirroring", m.mirroring, "horizontal");
}
{ // VRC3 (73): 16-bit cycle counter
  const n = makeRom(73), m = n.mapper;
  m.cpuWrite(0xf000, 2); eq("VRC3 PRG", prgAt(n, 0x8000), 4);
  for (const [a, v] of [[0x8000, 0xe], [0x9000, 0xf], [0xa000, 0xf], [0xb000, 0xf]]) m.cpuWrite(a, v); // latch $FFFE
  m.cpuWrite(0xc000, 2); m.cpuClock(); eq("VRC3 no IRQ yet", m.irq, false); m.cpuClock(); eq("VRC3 IRQ at overflow", m.irq, true);
}
{ // VRC6 (24 + 26 with swapped lines): banking and the 3 sound channels
  for (const m of [24, 26]) {
    const n = makeRom(m, { prgKB: 256, chrKB: 256 }), mp = n.mapper, r = (a, x) => a | (m === 26 ? ((x & 1) << 1) | (x >> 1) : x);
    mp.cpuWrite(0x8000, 3); mp.cpuWrite(0xc000, 9);
    eq(`VRC6 m${m} PRG`, [0x8000, 0xa000, 0xc000, 0xe000].map((a) => prgAt(n, a)).join(), "6,7,9,31");
    mp.cpuWrite(r(0xb000, 3), 0x20); mp.cpuWrite(r(0xd000, 2), 33); mp.cpuWrite(r(0xe000, 3), 44);
    eq(`VRC6 m${m} CHR`, [chrAt(n, 0x800), chrAt(n, 0x1c00)].join(), "33,44");
    mp.cpuWrite(r(0xb000, 3), 0x24); eq(`VRC6 m${m} mirroring`, mp.mirroring, "horizontal");
  }
  const n = makeRom(24), m = n.mapper;
  // pulse 1: volume 10, duty 7 (8/16), period 9 -> one 16-step cycle every 160 CPU cycles
  m.cpuWrite(0x9000, 0x7a); m.cpuWrite(0x9001, 9); m.cpuWrite(0x9002, 0x80);
  let hi = 0; for (let i = 0; i < 1600; i++) { m.cpuClock(); if (m.audioOut() > 0) hi++; }
  eq("VRC6 pulse duty 8/16", hi, 800);
  m.cpuWrite(0x9000, 0xfa); let dig = true; for (let i = 0; i < 100; i++) { m.cpuClock(); if (m.audioOut() === 0) dig = false; }
  eq("VRC6 pulse 'digital' mode always on", dig, true);
  m.cpuWrite(0x9002, 0); // saw: rate 42, 6 adds per 14 steps: 0,42,84,...,252
  m.cpuWrite(0xb000, 42); m.cpuWrite(0xb001, 0); m.cpuWrite(0xb002, 0x80);
  const seen = new Set(); for (let i = 0; i < 200; i++) { m.cpuClock(); seen.add(Math.round(m.audioOut() / 0.0098)); }
  eq("VRC6 saw levels", [...seen].sort((a, b) => a - b).join(), "0,5,10,15,21,26,31");
}
{ // VRC7 (85): banking, and the FM synth plays the right pitch
  const n = makeRom(85, { prgKB: 256, chrKB: 256 }), m = n.mapper;
  m.cpuWrite(0x8000, 4); m.cpuWrite(0x8010, 5); m.cpuWrite(0x9000, 6); m.cpuWrite(0x8008, 7);
  eq("VRC7 PRG (a3 and a4 wiring)", [0x8000, 0xa000, 0xc000, 0xe000].map((a) => prgAt(n, a)).join(), "4,7,6,31");
  m.cpuWrite(0xd010, 77); eq("VRC7 CHR", chrAt(n, 0x1c00), 77);
  m.cpuWrite(0xe000, 1); eq("VRC7 mirroring", m.mirroring, "horizontal");
  const fm = m.fm, reg = (r, v) => { m.cpuWrite(0x9010, r); m.cpuWrite(0x9030, v); };
  // the game's own patch: a plain sine (modulator turned all the way down), instant attack, held.
  // channel 0, loudest, F=$100 octave 4 -> 49716*256/2^15 = 388.4Hz
  [0x21, 0x21, 0x3f, 0x00, 0xf0, 0xf0, 0x0f, 0x0f].forEach((v, i) => reg(i, v));
  reg(0x30, 0x00); reg(0x10, 0x00); reg(0x20, 0x10 | (4 << 1) | 1);
  let crossings = 0, prev = 0, peak = 0;
  for (let i = 0; i < 49716; i++) { const s = fm.sample(); if (prev <= 0 && s > 0) crossings++; prev = s; peak = Math.max(peak, Math.abs(s)); }
  eq("VRC7 pitch within 1% of 388.4Hz", Math.abs(crossings - 388.4) < 4, true);
  eq("VRC7 makes sound", peak > 0.01, true);
  reg(0x20, (4 << 1) | 1); // key off: release rate 15 fades it out
  for (let i = 0; i < 49716; i++) fm.sample();
  let after = 0; for (let i = 0; i < 1000; i++) after = Math.max(after, Math.abs(fm.sample()));
  eq("VRC7 note fades after key off", after < peak / 100, true);
}
// ---------------- Namco ----------------
{ // Namco 163 (19)
  const n = makeRom(19, { prgKB: 256, chrKB: 256 }), m = n.mapper;
  m.cpuWrite(0xe000, 5); m.cpuWrite(0xe800, 6); m.cpuWrite(0xf000, 7);
  eq("N163 PRG", [0x8000, 0xa000, 0xc000, 0xe000].map((a) => prgAt(n, a)).join(), "5,6,7,31");
  m.cpuWrite(0x8800, 0x22); eq("N163 CHR", chrAt(n, 0x400), 0x22);
  m.cpuWrite(0x8800, 0xe1); n.ppu.vram[0x400 + 5] = 0x5a;
  eq("N163 $E0+ = nametable RAM in a pattern slot", m.ppuRead(0x405), 0x5a);
  m.cpuWrite(0xe800, 0x40); eq("N163 ...unless $E800 bit 6 says ROM", m.ppuRead(0x400), 0xe1);
  m.cpuWrite(0xc800, 0x10); eq("N163 CHR ROM as a nametable", n.ppu.memRead(0x2400), 0x10);
  m.cpuWrite(0xf800, 0x80 | 0x10); m.cpuWrite(0x4800, 0xaa); m.cpuWrite(0x4800, 0xbb);
  m.cpuWrite(0xf800, 0x10); eq("N163 sound RAM auto-increment", [m.cpuRead(0x4800), m.cpuRead(0x4800)].join(), `${0xaa},${0xaa}`);
  m.cpuWrite(0xf800, 0x40); m.cpuWrite(0x6000, 0x12); eq("N163 RAM writable with $F800=$40", m.cpuRead(0x6000), 0x12);
  m.cpuWrite(0xf800, 0x41); m.cpuWrite(0x6000, 0x34); eq("N163 RAM write-protect", m.cpuRead(0x6000), 0x12);
  m.cpuWrite(0x5000, 0xfd); m.cpuWrite(0x5800, 0xff);
  m.cpuClock(); eq("N163 IRQ not yet", m.irq, false); m.cpuClock(); eq("N163 IRQ at $7FFF", m.irq, true);
  m.cpuClock(); eq("N163 counter stops", m.cpuRead(0x5000), 0xff);
  // sound: channel 7 plays a 2-sample square wave (samples F, 0) at full volume
  m.cpuWrite(0xf800, 0x80); for (let i = 0; i < 128; i++) m.cpuWrite(0x4800, 0);
  const ram = m.ram; ram[0] = 0x0f; // sample 0 = $F, sample 1 = 0
  ram[0x78] = 0; ram[0x7a] = 0; ram[0x7c] = (256 - 2) | 1; ram[0x7e] = 0; ram[0x7f] = 0x0f; // length 2, freq $10000 (one sample per update)
  for (let i = 0; i < 30; i++) m.cpuClock();
  const levels = new Set(); for (let i = 0; i < 300; i++) { m.cpuClock(); levels.add(Math.round(m.audioOut() / 0.00414)); }
  eq("N163 wavetable output", [...levels].sort((a, b) => a - b).join(), "-120,105");
}
{ // Namco 340 (210 submapper 2): mirroring; 175 (submapper 1): RAM switch
  const n = makeRom(210, { sub: 2 }), m = n.mapper;
  m.cpuWrite(0xe000, 0xc3); eq("N340 PRG", prgAt(n, 0x8000), 3); eq("N340 mirroring", m.mirroring, "horizontal");
  const k = makeRom(210, { sub: 1 });
  k.mapper.cpuWrite(0x6000, 9); eq("N175 RAM off", k.mapper.cpuRead(0x6000), null);
  k.mapper.cpuWrite(0xc000, 1); k.mapper.cpuWrite(0x6000, 9); eq("N175 RAM on", k.mapper.cpuRead(0x6800), 9);
}
{ // Namco 108 variants
  const a = makeRom(76, { chrKB: 128 }); a.mapper.cpuWrite(0x8000, 3); a.mapper.cpuWrite(0x8001, 5);
  eq("Namco 3446 2KB CHR", chrAt(a, 0x0c00), 11);
  const b = makeRom(88, { chrKB: 128 }); b.mapper.cpuWrite(0x8000, 2); b.mapper.cpuWrite(0x8001, 3);
  eq("Namco 3443 upper 64KB", chrAt(b, 0x1000), 67);
  const c = makeRom(154, { chrKB: 128 }); c.mapper.cpuWrite(0x8000, 0x40); eq("Namco 3453 one screen", c.mapper.mirroring, "single1");
  const d = makeRom(95); d.mapper.cpuWrite(0x8000, 1); d.mapper.cpuWrite(0x8001, 0x20);
  eq("Namco 3425 nametables", [0x2000, 0x2400, 0x2800, 0x2c00].map((x) => d.mapper.ntBank(x)).join(), "0,0,1,1");
}
// ---------------- Sunsoft 5B sound ----------------
{
  const n = makeRom(69), m = n.mapper, reg = (r, v) => { m.cpuWrite(0xc000, r); m.cpuWrite(0xe000, v); };
  reg(7, 0x3e); reg(8, 15); reg(0, 1); reg(1, 0); // channel A tone only, period 1: flips every 16 cycles
  let flips = 0, last = m.audioOut();
  for (let i = 0; i < 320; i++) { m.cpuClock(); const o = m.audioOut(); if (o !== last) flips++; last = o; }
  eq("5B tone flips every 16 cycles", flips, 20);
  reg(7, 0x37); reg(6, 1); // channel A noise only
  const vals = new Set(); for (let i = 0; i < 5000; i++) { m.cpuClock(); vals.add(m.audioOut() > 0); }
  eq("5B noise is on and off", vals.size, 2);
  reg(7, 0x3f); reg(8, 0x10); reg(11, 1); reg(12, 0); reg(13, 0x0e); // no tone/noise: steady level from the envelope (triangle)
  const env = []; for (let i = 0; i < 16 * 64; i += 16) { for (let k = 0; k < 16; k++) m.cpuClock(); env.push(m.envLevel()); }
  eq("5B triangle envelope goes up then down", env.indexOf(31) > 20 && env.lastIndexOf(0) > env.indexOf(31), true);
  reg(13, 0x0d); for (let i = 0; i < 16 * 40; i++) m.cpuClock(); eq("5B envelope 'hold high'", m.envLevel(), 31);
  reg(13, 0x09); for (let i = 0; i < 16 * 40; i++) m.cpuClock(); eq("5B envelope 'hold low'", m.envLevel(), 0);
  reg(8, 0x0f); eq("5B log volume (15 = full)", m.audioOut().toFixed(3), "0.365");
}
// ---------------- MMC5 split screen ----------------
{
  const n = makeRom(5, { prgKB: 256, chrKB: 256 }), m = n.mapper, p = n.ppu;
  m.cpuWrite(0x5104, 1); p.mask = 0x18; m.inFrame = true;
  m.exram[3 * 32 + 2] = 0x99;              // split row 3, column 2
  m.exram[0x3c0] = 0b11_10_01_00;          // attribute for rows 0-3, columns 0-3
  m.cpuWrite(0x5200, 0x80 | 4); m.cpuWrite(0x5201, 20); m.cpuWrite(0x5202, 3); // left strip of 4 tiles, scroll 20, bank 3
  p.scanline = 5; p.dot = 2;               // tile 2 of line 5 -> split line 25 = row 3, fine Y 1
  eq("MMC5 split tile from ExRAM", m.ntRead(0x2000), 0x99);
  p.dot = 4; eq("MMC5 split attribute (bottom-right quarter)", m.ntRead(0x23c0), 0b11 * 0x55);
  p.dot = 6; eq("MMC5 split pattern bank + fine Y", m.ppuRead(0x0990), n.cart.chr[(3 << 12) | 0x991]);
  p.dot = 34; n.ppu.vram[0x10] = 0x44; eq("MMC5 outside the split", m.ntRead(0x2010), 0x44);
}
// ---------------- the long tail ----------------
{
  const t = (m, opts, writes, checks) => {
    const n = makeRom(m, opts);
    for (const [a, v] of writes) n.mapper.cpuWrite(a, v);
    for (const [what, got, want] of checks(n)) eq(`m${m} ${what}`, got, want);
  };
  t(13, { chrKB: 0 }, [[0x8001, 2]], (n) => { n.mapper.ppuWrite(0x1000, 0x77); n.mapper.cpuWrite(0x8001, 0); return [["CPROM bank 2", n.mapper.chr[0x2000], 0x77], ["fixed low", n.mapper.chrSlots[0], 0]]; });
  t(70, {}, [[0x8001, 0x35]], (n) => [["PRG", prgAt(n, 0x8000), 6], ["CHR", chrAt(n, 0), 40]]);
  t(152, {}, [[0x8001, 0x80]], (n) => [["one screen", n.mapper.mirroring, "single1"]]);
  t(72, {}, [[0x8001, 0x83], [0x8001, 0x45]], (n) => [["PRG", prgAt(n, 0x8000), 6], ["CHR", chrAt(n, 0), 40], ["fixed", prgAt(n, 0xc000), 14]]);
  t(92, {}, [[0x8001, 0x83]], (n) => [["PRG at $C000", prgAt(n, 0xc000), 6], ["first fixed", prgAt(n, 0x8000), 0]]);
  t(78, { sub: 3 }, [[0x8001, 0x1b]], (n) => [["PRG", prgAt(n, 0x8000), 6], ["CHR", chrAt(n, 0), 8], ["Holy Diver mirroring", n.mapper.mirroring, "vertical"]]);
  t(78, {}, [[0x8001, 0x08]], (n) => [["Cosmo Carrier one screen", n.mapper.mirroring, "single1"]]);
  t(86, {}, [[0x6000, 0x63]], (n) => [["PRG", prgAt(n, 0x8000), 8], ["CHR", chrAt(n, 0), 56]]);
  t(87, {}, [[0x6000, 1]], (n) => [["CHR swapped bits", chrAt(n, 0), 16]]);
  t(89, {}, [[0x8001, 0xb5]], (n) => [["PRG", prgAt(n, 0x8000), 6], ["CHR", chrAt(n, 0), 104 % 64], ["mirroring", n.mapper.mirroring, "single0"]]);
  t(93, {}, [[0x8001, 0x31]], (n) => [["PRG", prgAt(n, 0x8000), 6]]);
  t(94, {}, [[0x8001, 0x0c]], (n) => [["PRG", prgAt(n, 0x8000), 6]]);
  t(97, {}, [[0x8000, 0x83]], (n) => [["last bank first", prgAt(n, 0x8000), 14], ["switch at $C000", prgAt(n, 0xc000), 6], ["mirroring", n.mapper.mirroring, "vertical"]]);
  t(140, {}, [[0x6000, 0x25]], (n) => [["PRG", prgAt(n, 0x8000), 8], ["CHR", chrAt(n, 0), 40]]);
  t(180, {}, [[0x8001, 3]], (n) => [["first fixed", prgAt(n, 0x8000), 0], ["$C000", prgAt(n, 0xc000), 6]]);
  t(184, {}, [[0x6000, 0x12]], (n) => [["low", chrAt(n, 0), 8], ["high always upper half", chrAt(n, 0x1000), 20]]);
  t(185, { chrKB: 8 }, [[0x8001, 0]], (n) => [["CHR off", chrAt(n, 0), 0xff]]);
  t(185, { chrKB: 8 }, [[0x8001, 1]], (n) => [["CHR on", chrAt(n, 0), 0]]);
  t(232, { prgKB: 256 }, [[0x8000, 0x10], [0xc000, 1]], (n) => [["block + bank", prgAt(n, 0x8000), 2 * 4 * 2 + 2], ["block's last", prgAt(n, 0xc000), 22]]);
  t(32, {}, [[0x8000, 3], [0xa000, 4], [0xb003, 9], [0x9000, 3]], (n) => [["swapped PRG", [0x8000, 0xa000, 0xc000].map((a) => prgAt(n, a)).join(), "14,4,3"], ["CHR", chrAt(n, 0xc00), 9], ["mirroring", n.mapper.mirroring, "horizontal"]]);
  t(33, {}, [[0x8000, 0x43], [0x8002, 5], [0xa003, 7]], (n) => [["PRG", prgAt(n, 0x8000), 3], ["2KB CHR", chrAt(n, 0x400), 11], ["1KB CHR", chrAt(n, 0x1c00), 7], ["mirroring", n.mapper.mirroring, "horizontal"]]);
  t(68, { chrKB: 256 }, [[0x9000, 3], [0xf000, 0x12], [0xc000, 0x05], [0xe000, 0x10]], (n) => [["CHR", chrAt(n, 0xc00), 7], ["PRG", prgAt(n, 0x8000), 4], ["ROM nametable", n.ppu.memRead(0x2000), 0x85]]);
  t(80, {}, [[0x7ef0, 4], [0x7efa, 5], [0x7ef6, 1], [0x7ef8, 0xa3], [0x7f05, 0x66]], (n) => [["CHR", chrAt(n, 0x400), 5], ["PRG", prgAt(n, 0x8000), 5], ["mirroring", n.mapper.mirroring, "vertical"], ["chip RAM", n.mapper.cpuRead(0x7f85), 0x66]]);
  t(207, {}, [[0x7ef0, 0x80], [0x7ef1, 0x00]], (n) => [["nametables from CHR regs", [0x2000, 0x2400, 0x2800].map((a) => n.mapper.ntBank(a)).join(), "1,1,0"]]);
  t(82, {}, [[0x7efa, 0x0c], [0x7ef6, 2], [0x7ef2, 9], [0x7ef7, 0xca], [0x6001, 0x5e]], (n) => [["PRG", prgAt(n, 0x8000), 3], ["inverted CHR", chrAt(n, 0x0000), 9], ["RAM unlocked", n.mapper.cpuRead(0x6001), 0x5e], ["piece 2 locked", n.mapper.cpuRead(0x6800), null]]);
  t(118, {}, [[0x8000, 0], [0x8001, 0x80], [0x8000, 1], [0x8001, 0x00]], (n) => [["TxSROM nametables", [0x2000, 0x2400, 0x2800].map((a) => n.mapper.ntBank(a)).join(), "1,1,0"]]);
  t(119, {}, [[0x8000, 2], [0x8001, 0x41]], (n) => { n.mapper.ppuWrite(0x1000, 0x3c); return [["TQROM CHR RAM", n.mapper.chrRam[0x400], 0x3c], ["reads back", n.mapper.ppuRead(0x1000), 0x3c]]; });
}
{ // 18 Jaleco SS88006: nibble writes and a 4-bit IRQ counter
  const n = makeRom(18, { chrKB: 256 }), m = n.mapper;
  m.cpuWrite(0x8000, 0x5); m.cpuWrite(0x8001, 0x0); m.cpuWrite(0xa000, 0xd); m.cpuWrite(0xa001, 0x9);
  eq("SS88006 PRG", prgAt(n, 0x8000), 5); eq("SS88006 CHR", chrAt(n, 0), 0x9d);
  m.cpuWrite(0xe000, 2); m.cpuWrite(0xe001, 3); m.cpuWrite(0xf000, 0); m.cpuWrite(0xf001, 0x09); // reload $32, 4-bit mode
  m.cpuClock(); m.cpuClock(); eq("SS88006 IRQ not yet", m.irq, false); m.cpuClock(); eq("SS88006 4-bit IRQ", m.irq, true);
  eq("SS88006 upper bits kept", m.irqCounter, 0x3f);
}
{ // 16 Bandai: IRQ, and saving to the EEPROM bit by bit (24C02), then reading it back
  const n = makeRom(16, { sub: 5 }), m = n.mapper;
  m.cpuWrite(0x8008, 3); m.cpuWrite(0x8001, 7); eq("Bandai PRG", prgAt(n, 0x8000), 6); eq("Bandai CHR", chrAt(n, 0x400), 7);
  m.cpuWrite(0x800b, 2); m.cpuWrite(0x800c, 0); m.cpuWrite(0x800a, 1);
  m.cpuClock(); eq("Bandai IRQ not yet", m.irq, false); m.cpuClock(); eq("Bandai IRQ at 0", m.irq, true);
  const line = (scl, sda) => m.cpuWrite(0x800d, (scl << 5) | (sda << 6) | 0x80);
  const start = () => { line(1, 1); line(1, 0); line(0, 0); }, stop = () => { line(0, 0); line(1, 0); line(1, 1); };
  const sendByte = (b) => { for (let i = 7; i >= 0; i--) { const d = (b >> i) & 1; line(0, d); line(1, d); line(0, d); } line(0, 1); line(1, 1); const ack = (m.cpuRead(0x6000) >> 4) & 1; line(0, 1); return ack; };
  const readByte = (last) => { let b = 0; for (let i = 0; i < 8; i++) { line(0, 1); line(1, 1); b = (b << 1) | ((m.cpuRead(0x6000) >> 4) & 1); } line(0, last); line(1, last); line(0, last); return b; };
  start(); const acks = [sendByte(0xa0), sendByte(0x10), sendByte(0x5a), sendByte(0xc3)]; stop();
  eq("EEPROM acks every byte", acks.join(), "0,0,0,0");
  eq("EEPROM stored the bytes", [m.prgRam[0x10], m.prgRam[0x11]].join(), `${0x5a},${0xc3}`);
  start(); sendByte(0xa0); sendByte(0x10); start(); sendByte(0xa1); const got = [readByte(0), readByte(1)]; stop();
  eq("EEPROM reads them back", got.join(), `${0x5a},${0xc3}`);
}
{ // 48 Taito TC0690: inverted IRQ latch, fires 4 cycles late
  const n = makeRom(48), m = n.mapper;
  m.cpuWrite(0xc000, 0xff); m.cpuWrite(0xc001, 0); m.cpuWrite(0xc002, 0); // latch 0
  m.clockCounter(); eq("TC0690 IRQ waits", m.irq, false);
  for (let i = 0; i < 4; i++) m.cpuClock(); eq("TC0690 IRQ 4 cycles later", m.irq, true);
  m.cpuWrite(0xe000, 0x40); eq("TC0690 mirroring", m.mirroring, "horizontal");
}
{ // 64 RAMBO-1: 1KB CHR mode, PRG swap, cycle-mode IRQ
  const n = makeRom(64, { chrKB: 128 }), m = n.mapper, set = (r, v) => { m.cpuWrite(0x8000, r | 0x20); m.cpuWrite(0x8001, v); };
  set(0, 5); set(8, 6); set(15, 9); set(6, 3);
  eq("RAMBO-1 1KB CHR", [chrAt(n, 0), chrAt(n, 0x400)].join(), "5,6");
  m.cpuWrite(0x8000, 0x40); eq("RAMBO-1 PRG swap", [0x8000, 0xc000].map((a) => prgAt(n, a)).join(), "9,3");
  m.cpuWrite(0xc000, 1); m.cpuWrite(0xc001, 1); m.cpuWrite(0xe001, 0);
  let c = 0; while (!m.irq && c < 100) { m.cpuClock(); c++; }
  eq("RAMBO-1 cycle IRQ (reload 1|1, a count every 4 cycles, 1 cycle late)", c, 9);
}
{ // 65 Irem H3001 and 67 Sunsoft-3 cycle IRQs
  const n = makeRom(65), m = n.mapper;
  eq("H3001 power-on PRG", [0x8000, 0xa000, 0xc000].map((a) => prgAt(n, a)).join(), "0,1,14");
  m.cpuWrite(0x9005, 0); m.cpuWrite(0x9006, 3); m.cpuWrite(0x9004, 0); m.cpuWrite(0x9003, 0x80);
  m.cpuClock(); m.cpuClock(); eq("H3001 no IRQ yet", m.irq, false); m.cpuClock(); eq("H3001 IRQ at 0", m.irq, true);
  const s = makeRom(67), q = s.mapper;
  q.cpuWrite(0xc800, 0); q.cpuWrite(0xc800, 1); q.cpuWrite(0xd800, 0x10);
  q.cpuClock(); eq("Sunsoft-3 no IRQ yet", q.irq, false); q.cpuClock(); eq("Sunsoft-3 IRQ on wrap", q.irq, true);
  q.cpuWrite(0x8000, 0); eq("Sunsoft-3 ack", q.irq, false);
  q.cpuWrite(0xa800, 3); eq("Sunsoft-3 2KB CHR", chrAt(s, 0x1400), 7);
}
console.log(fails ? `${fails} of ${checks} mapper checks FAILED` : `all ${checks} mapper checks passed`);
process.exitCode = fails ? 1 : 0;
