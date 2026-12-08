// Register-level checks for mappers that have no test ROM of their own
// (Camerica, NINA-03/06, Namco 108, MMC5 details, FME-7 IRQ...). Holy Mapperel and the
// MMC3 tests in test/suite.js cover the rest on real game-like code.
// Fake ROMs: every 8KB PRG bank starts with its bank number then $FF (for bus-conflict writes),
// every 1KB CHR bank starts with its bank number.
// run: node test/mappers.js
import { NES } from "../src/nes.js";

function makeRom(mapper, { prgKB = 128, chrKB = 64, flags6 = 0 } = {}) {
  const prg = new Uint8Array(prgKB * 1024), chr = new Uint8Array(chrKB * 1024);
  for (let b = 0; b < prg.length / 0x2000; b++) { prg[b * 0x2000] = b; prg[b * 0x2000 + 1] = 0xff; }
  for (let b = 0; b < chr.length / 0x400; b++) chr[b * 0x400] = b;
  // reset vector -> $FFF0: JMP $FFF0 (an idle loop, so the CPU never touches the mapper)
  prg.set([0x4c, 0xf0, 0xff], prg.length - 16);
  prg[prg.length - 4] = 0xf0; prg[prg.length - 3] = 0xff;
  const rom = new Uint8Array(16 + prg.length + chr.length);
  rom.set([0x4e, 0x45, 0x53, 0x1a, prgKB / 16, chrKB / 8, ((mapper & 15) << 4) | flags6, mapper & 0xf0]);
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
console.log(fails ? `${fails} of ${checks} mapper checks FAILED` : `all ${checks} mapper checks passed`);
process.exitCode = fails ? 1 : 0;
