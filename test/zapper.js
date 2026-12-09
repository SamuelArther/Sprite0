// Zapper light gun checks: the light sensor only fires when the spot it's aimed at is bright and
// the PPU's beam drew it in the last ~20 scanlines; the trigger is bit 4; port 2 swaps cleanly.
// Also runs a tiny program that polls $4017 the way light gun games do.
// run: node test/zapper.js
import { NES } from "../src/nes.js";
let fails = 0, checks = 0;
const eq = (what, got, want) => { checks++; if (got !== want) { fails++; console.log(`FAIL ${what}: got ${got}, want ${want}`); } };

function rom(prgCode, nmi = [0x40]) {
  const prg = new Uint8Array(16384).fill(0xea);
  prg.set(prgCode, 0); prg.set(nmi, 0x100);
  prg.set([0x00, 0xc1, 0x00, 0xc0, 0x00, 0xc0], 0x3ffa);
  const chr = new Uint8Array(8192);
  for (let i = 0; i < 8; i++) chr[16 + i] = 0xff; // tile 1: solid color 1
  const r = new Uint8Array(16 + 16384 + 8192);
  r.set([0x4e, 0x45, 0x53, 0x1a, 1, 1, 0, 0]); r.set(prg, 16); r.set(chr, 16 + 16384);
  return r;
}

// 1) the sensor logic straight on a PPU frame
{
  const nes = new NES(rom([0x4c, 0x00, 0xc0]));
  const z = nes.plugZapper(true);
  eq("Zapper sits in port 2", nes.bus.pads[1], z);
  nes.ppu.frame.fill(0x0f); // black
  nes.ppu.frame[100 * 256 + 120] = 0x30; // one white pixel
  z.aim(120, 100);
  nes.ppu.scanline = 105; nes.ppu.dot = 50;
  eq("white spot, beam just passed: light", z.read() & 0x08, 0);
  nes.ppu.scanline = 99;
  eq("beam hasn't reached the spot yet: no light", z.read() & 0x08, 0x08);
  nes.ppu.scanline = 100; nes.ppu.dot = 100;
  eq("same line, beam left of the spot: no light", z.read() & 0x08, 0x08);
  nes.ppu.scanline = 100; nes.ppu.dot = 130;
  eq("same line, beam right of the spot: light", z.read() & 0x08, 0);
  nes.ppu.scanline = 125;
  eq("too long ago (25 lines): no light", z.read() & 0x08, 0x08);
  z.aim(30, 100); nes.ppu.scanline = 105;
  eq("aimed at black: no light", z.read() & 0x08, 0x08);
  nes.ppu.frame[100 * 256 + 120] = 0x16; z.aim(120, 100); // dark red
  eq("dark color: no light", z.read() & 0x08, 0x08);
  z.aim(-1, -1); nes.ppu.frame.fill(0x30);
  eq("aimed off the TV: no light", z.read() & 0x08, 0x08);
  eq("trigger released: bit 4 = 0", z.read() & 0x10, 0);
  z.trigger = true;
  eq("trigger pulled: bit 4 = 1", z.read() & 0x10, 0x10);
  nes.plugZapper(false);
  eq("controller back in port 2", nes.bus.pads[1] === z, false);
}

// 2) a real program: draws a white screen, then polls $4017 every scanline-ish and records
// in $10 whether it ever saw light during the frame (like Duck Hunt's hit check)
{
  // palette: universal background = white ($30). turn on rendering, then loop: LDA $4017 / AND #$08 / BNE skip / INC $10
  const code = [
    0xa9, 0x3f, 0x8d, 0x06, 0x20, 0xa9, 0x00, 0x8d, 0x06, 0x20, // PPUADDR = $3F00
    0xa9, 0x30, 0x8d, 0x07, 0x20,                               // white
    0xa9, 0x00, 0x8d, 0x05, 0x20, 0x8d, 0x05, 0x20,             // scroll 0,0
    0xa9, 0x0a, 0x8d, 0x01, 0x20,                               // show background
    0xad, 0x17, 0x40, 0x29, 0x08, 0xd0, 0x02, 0xe6, 0x10,       // loop: LDA $4017, AND #8, BNE +2, INC $10
    0x4c, 0x1c, 0xc0,
  ];
  const nes = new NES(rom(code));
  const z = nes.plugZapper(true);
  z.aim(128, 120);
  for (let i = 0; i < 5; i++) nes.runFrame();
  eq("program sees light on a white screen", nes.bus.ram[0x10] > 0, true);
  const nes2 = new NES(rom(code)); const z2 = nes2.plugZapper(true);
  z2.aim(-1, -1);
  for (let i = 0; i < 5; i++) nes2.runFrame();
  eq("program sees nothing when aimed away", nes2.bus.ram[0x10], 0);
}
console.log(fails ? `${fails} of ${checks} Zapper checks FAILED` : `all ${checks} Zapper checks passed`);
process.exitCode = fails ? 1 : 0;
