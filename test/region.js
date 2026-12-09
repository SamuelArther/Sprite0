// NTSC / PAL / Dendy timing checks (the PAL APU test ROMs in test/roms/suite/pal_apu_tests cover
// the PAL frame counter on real-hardware-verified code; this covers the rest).
// run: node test/region.js
import { NES } from "../src/nes.js";
import { REGIONS } from "../src/region.js";

let fails = 0, checks = 0;
function eq(what, got, want) {
  checks++;
  if (got !== want) { fails++; console.log(`FAIL ${what}: got ${got}, want ${want}`); }
}
// a tiny NROM program: turn on NMI and rendering, then loop forever; NMI handler counts in $00
function rom(headerByte12 = null) {
  const prg = new Uint8Array(16384).fill(0xea);
  const code = [0xa9, 0x80, 0x8d, 0x00, 0x20, 0xa9, 0x08, 0x8d, 0x01, 0x20, 0x4c, 0x0a, 0xc0]; // LDA #$80 STA $2000 LDA #$08 STA $2001 JMP $C00A
  prg.set(code, 0);
  prg.set([0xe6, 0x00, 0x40], 0x100); // NMI: INC $00 / RTI
  prg.set([0x00, 0xc1, 0x00, 0xc0, 0x00, 0xc0], 0x3ffa);
  const r = new Uint8Array(16 + 16384 + 8192);
  r.set([0x4e, 0x45, 0x53, 0x1a, 1, 1, 0, 0]);
  if (headerByte12 !== null) { r[7] = 0x08; r[12] = headerByte12; }
  r.set(prg, 16);
  return r;
}
// CPU cycles from one vblank start to the next, averaged over 20 frames
// (runFrame stops at the end of the instruction where vblank begins, so one frame alone jitters a little)
function frameCycles(nes) {
  nes.runFrame(); nes.runFrame();
  const a = nes.cpu.cycles; for (let i = 0; i < 20; i++) nes.runFrame();
  return (nes.cpu.cycles - a) / 20;
}
const near = (x, want, tol) => Math.abs(x - want) <= tol;

for (const [b12, want] of [[0, "ntsc"], [1, "pal"], [2, "ntsc"], [3, "dendy"]]) eq(`NES 2.0 byte 12 = ${b12}`, new NES(rom(b12)).region, want);
eq("old header defaults to NTSC", new NES(rom()).region, "ntsc");
eq("old header + name hint", new NES(rom(), { regionHint: "pal" }).region, "pal");
eq("NES 2.0 header beats the name hint", new NES(rom(1), { regionHint: "dendy" }).region, "pal");
eq("forced region", new NES(rom(1), { region: "dendy" }).region, "dendy");

// frame lengths: NTSC 341*262/3 = 29780.67 (minus half a dot on average from the odd-frame skip),
// PAL 341*312*5/16 = 33247.5, Dendy 341*312/3 = 35464
eq("NTSC frame length", near(frameCycles(new NES(rom(0))), 29780.5, 1), true);
eq("PAL frame length", near(frameCycles(new NES(rom(1))), 33247.5, 1), true);
eq("Dendy frame length", near(frameCycles(new NES(rom(3))), 35464, 1), true);
eq("NTSC fps", REGIONS.ntsc.fps.toFixed(2), "60.10");
eq("PAL fps", REGIONS.pal.fps.toFixed(2), "50.01");
eq("Dendy fps", REGIONS.dendy.fps.toFixed(2), "50.01");

// where vblank starts: line 241 on NTSC and PAL, line 291 on Dendy. pre-render line: 261 / 311 / 311
for (const [r, line, pre] of [["ntsc", 241, 261], ["pal", 241, 311], ["dendy", 291, 311]]) {
  const nes = new NES(rom(), { region: r });
  nes.runFrame(); nes.runFrame();
  eq(`${r} vblank starts on line ${line}`, nes.ppu.scanline === line && nes.ppu.dot <= 40, true);
  eq(`${r} pre-render line`, nes.ppu.preLine, pre);
  eq(`${r} NMIs arrive`, nes.bus.ram[0] >= 1, true);
}
// PAL has its own noise and DMC tables; Dendy uses NTSC's
eq("PAL noise period 15", new NES(rom(1)).apu.noise.periods[15], 3778);
eq("Dendy noise period 15", new NES(rom(3)).apu.noise.periods[15], 4068);
eq("PAL DMC rate 0", new NES(rom(1)).apu.dmcRates[0], 398);
// PAL swaps the red and green emphasis bits
{
  const nes = new NES(rom(1)); nes.ppu.mask = 0x08 | 0x20; // "red" emphasis bit
  nes.runFrame(); nes.ppu.mask = 0x08 | 0x20; nes.runFrame();
  eq("PAL emphasis swap (red bit -> green)", (nes.ppu.frame[100 * 256 + 100] >> 6) & 7, 2);
  const n2 = new NES(rom(0)); n2.runFrame(); n2.ppu.mask = 0x08 | 0x20; n2.runFrame();
  eq("NTSC emphasis unchanged", (n2.ppu.frame[100 * 256 + 100] >> 6) & 7, 1);
}
console.log(fails ? `${fails} of ${checks} region checks FAILED` : `all ${checks} region checks passed`);
process.exitCode = fails ? 1 : 0;
