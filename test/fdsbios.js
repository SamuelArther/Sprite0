// Sprite0's own FDS BIOS (src/fdsbios.js): booting disks, and the routines games call.
// Uses a test disk built right here (so it needs nothing from outside the repo), and db_fds.
// run: node test/fdsbios.js
import { readFileSync, existsSync, mkdtempSync, writeFileSync, mkdirSync } from "fs";
import { join, dirname } from "path";
import { homedir, tmpdir } from "os";
import { fileURLToPath } from "url";
import { NES } from "../src/nes.js";
import { SIDE_SIZE } from "../src/fds.js";
import { assemble } from "../src/asm6502.js";
import { sprite0FdsBios, sprite0FdsBiosLabels, tileOf } from "../src/fdsbios.js";
import { loadBios } from "../app/rom.js";

let fails = 0, checks = 0;
function eq(what, got, want) {
  checks++;
  if (got !== want) { fails++; console.log(`FAIL ${what}: got ${got}, want ${want}`); }
}
const hex = (a) => [...a].map((v) => v.toString(16).padStart(2, "0")).join(" ");

// ---------------- the assembler (the BIOS is built with it) ----------------
{
  const { bytes, labels } = assemble(`
  .org $8000
start:
  LDA #$12
  STA $10
  STA $0210,X
  LDA ($20),Y
  JMP (vec)
back:
  BNE start
  ASL A
  .byte "AB", <vec, >vec
  .word back
vec = $1234`, { base: 0x8000, size: 32 });
  eq("assembler: instructions", hex(bytes.subarray(0, 16)), "a9 12 85 10 9d 10 02 b1 20 6c 34 12 d0 f2 0a 41");
  eq("assembler: data", hex(bytes.subarray(16, 21)), "42 34 12 0c 80");
  eq("assembler: labels", labels.back, 0x800c);
  let msg = "";
  try { assemble("  .org $8000\n  BNE far\n  .res 200\nfar:\n", { base: 0x8000, size: 256 }); } catch (e) { msg = e.message; }
  eq("assembler: branch out of range is an error", /too far/.test(msg), true);
}

// ---------------- the BIOS image ----------------
const bios = sprite0FdsBios();
const L = sprite0FdsBiosLabels();
const word = (a) => bios[a - 0xe000] | (bios[a - 0xe000 + 1] << 8);
eq("BIOS is 8KB", bios.length, 8192);
eq("reset vector", word(0xfffc), L.Reset);
eq("NMI vector", word(0xfffa), L.Nmi);
eq("IRQ vector", word(0xfffe), L.Irq);
// every documented entry point is where games expect it
const ENTRY = {
  Delay131: 0xe149, Delayms: 0xe153, DisPFObj: 0xe161, EnPFObj: 0xe16b, DisObj: 0xe171, EnObj: 0xe178, DisPF: 0xe17e,
  EnPF: 0xe185, VINTWait: 0xe1b2, LoadFiles: 0xe1f8, AppendFile: 0xe237, WriteFile: 0xe239, CheckFileCount: 0xe2b7,
  AdjustFileCount: 0xe2bb, SetFileCount1: 0xe301, SetFileCount: 0xe305, GetDiskInfo: 0xe32a, CheckDiskHeader: 0xe445,
  GetNumFiles: 0xe484, SetNumFiles: 0xe492, FileMatchTest: 0xe4a0, SkipFiles: 0xe4da, VRAMStructWrite: 0xe7bb,
  FetchDirectPtr: 0xe844, WriteVRAMBuffer: 0xe86a, ReadVRAMBuffer: 0xe8b3, PrepareVRAMString: 0xe8d2,
  PrepareVRAMStrings: 0xe8e1, GetVRAMBufferByte: 0xe94f, Pixel2NamConv: 0xe97d, Nam2PixelConv: 0xe997, Random: 0xe9b1,
  SpriteDMA: 0xe9c8, CounterLogic: 0xe9d3, ReadPads: 0xe9eb, OrPads: 0xea0d, ReadDownPads: 0xea1a, ReadOrDownPads: 0xea1f,
  ReadDownVerifyPads: 0xea36, ReadOrDownVerifyPads: 0xea4c, ReadDownExpPads: 0xea68, VRAMFill: 0xea84, MemFill: 0xead2,
  SetScroll: 0xeaea, JumpEngine: 0xeafd, ReadKeyboard: 0xeb13, LoadTileset: 0xebaf, UploadObject: 0xec22,
};
eq("all documented entry points at their addresses", Object.entries(ENTRY).filter(([k, v]) => L[k] !== v).map(([k]) => k).join(), "");
eq("the IRQ handlers $0101 picks are where they're documented", [L.IrqTransfer, L.IrqSkip, L.IrqAck, L.VintNmi].map((v) => v.toString(16)).join(), "e1ce,e1d9,e1ef,e19d");

// ---------------- a test disk ----------------
// 5 files: the program, the vectors, graphics, a nametable, and one past the boot code (not loaded)
const BOOT_CODE = 0x0f;
const prog = assemble(`
  .org $6000
Start:                  ; the "game": marks that it ran, then waits
  LDA #$A5
  STA $0400
  INC $0401
Idle:
  JMP Idle
  .org $6100
Nmi0:
  INC $0410
  RTI
  .org $6110
Nmi1:
  INC $0411
  RTI
  .org $6120
Nmi2:
  INC $0412
  RTI
  .org $6130
IrqGame:
  INC $0413
  PHA
  LDA $4030
  LDA #$00
  STA $4022
  PLA
  RTI
`, { base: 0x6000, size: 0x140, fill: 0 }).bytes;
const vectors = [0x00, 0x61, 0x10, 0x61, 0x20, 0x61, 0x00, 0x60, 0x30, 0x61];
const chr = Array.from({ length: 32 }, (_, i) => (i * 37 + 5) & 0xff);
const nam = [0x11, 0x22, 0x33, 0x44];
const later = [9, 8, 7, 6, 5, 4, 3, 2];
const files = [
  { id: 0, name: "PROGRAM ", addr: 0x6000, type: 0, data: [...prog] },
  { id: 1, name: "VECTORS ", addr: 0xdff6, type: 0, data: vectors },
  { id: 2, name: "GRAPHICS", addr: 0x0000, type: 1, data: chr },
  { id: 3, name: "SCREEN  ", addr: 0x2800, type: 2, data: nam },
  { id: 0x20, name: "LATER   ", addr: 0x6800, type: 0, data: later },
];
const DISK_ID = [0x00, ...Buffer.from("TST"), 0x20, 0x01, 0x00, 0x00, 0x00, 0x00];
function makeDisk(sides = 1) {
  const out = new Uint8Array(16 + SIDE_SIZE * sides);
  out.set([0x46, 0x44, 0x53, 0x1a, sides]);
  for (let s = 0; s < sides; s++) {
    const b = [0x01, ...Buffer.from("*NINTENDO-HVC*"), ...DISK_ID, BOOT_CODE, ...new Array(30).fill(0)];
    b[0x15] = s; // side
    b.push(0x02, files.length);
    files.forEach((f, i) => {
      b.push(0x03, i, f.id, ...Buffer.from(f.name), f.addr & 0xff, f.addr >> 8, f.data.length & 0xff, f.data.length >> 8, f.type);
      b.push(0x04, ...f.data);
    });
    out.set(b, 16 + s * SIDE_SIZE);
  }
  return out;
}
const disk = makeDisk();
const text = (nes, page = 0) => [...nes.ppu.vram.subarray(page * 0x400, page * 0x400 + 0x3c0)]
  .map((t) => (t < 10 ? String(t) : t < 36 ? String.fromCharCode(55 + t) : " ")).join("").replace(/ +/g, " ");
// boot until the game runs (or give up)
function boot(nes, frames = 600) {
  let sawLoading = false, sawTitle = false, f = 0;
  for (; f < frames; f++) {
    nes.runFrame();
    if (text(nes).includes("NOW LOADING")) sawLoading = true;
    if (text(nes).includes("SPRITE0 DISK SYSTEM")) sawTitle = true;
    if (nes.bus.ram[0x400] === 0xa5) break;
  }
  return { sawLoading, sawTitle, f };
}

// ---------------- booting ----------------
const nes = new NES(disk);
eq("no BIOS given: the built-in one is used", nes.cart.builtinBios, true);
{
  const { sawLoading, sawTitle } = boot(nes);
  eq("boot screen shows NOW LOADING", sawLoading, true);
  eq("boot screen shows our title", sawTitle, true);
  eq("boot screen text is gone when the game starts", /SPRITE0|LOADING/.test(text(nes)), false);
  eq("pattern tables are left blank for the game (no boot font left behind)", nes.mapper.chr.subarray(0x20, 0x2000).every((v) => v === 0), true);
  eq("the game started (through its reset vector at $DFFC)", nes.bus.ram[0x400], 0xa5);
  const ram = nes.mapper.prgRam;
  eq("program loaded", ram.subarray(0, prog.length).every((v, i) => v === prog[i]), true);
  eq("vectors loaded", hex(ram.subarray(0xdff6 - 0x6000, 0xe000 - 0x6000)), hex(vectors));
  eq("graphics file went to the PPU", hex(nes.mapper.chr.subarray(0, 32)), hex(chr));
  eq("nametable file went to the PPU", hex(nes.ppu.vram.subarray(0x400, 0x404)), hex(nam));
  eq("file past the boot code isn't loaded", ram[0x800], 0);
  eq("first-boot flags: $0102 $35, $0103 $AC", hex(nes.bus.ram.subarray(0x102, 0x104)), "35 ac");
  eq("NMI/IRQ selectors at their reset values", hex(nes.bus.ram.subarray(0x100, 0x102)), "c0 80");
  eq("register mirrors $FA $FE $FF", hex([nes.bus.ram[0xfa], nes.bus.ram[0xfe], nes.bus.ram[0xff]]), "2e 06 10");
  eq("drive motor stopped for the game", nes.mapper.control & 1, 0);
  // the reset button: straight back into the game, no loading
  nes.bus.ram[0x400] = 0;
  const runs = nes.bus.ram[0x401];
  nes.ppu.vram.fill(0x24, 0, 0x3c0); // (wipe the boot screen's text to see if it comes back)
  nes.reset();
  for (let i = 0; i < 5; i++) nes.runFrame();
  eq("reset button: the game restarts", nes.bus.ram[0x400] === 0xa5 && nes.bus.ram[0x401] === runs + 1, true);
  eq("reset button: without the boot screen or loading again", /LOADING|SPRITE0/.test(text(nes)), false);
  eq("reset button: $0103 = $53", nes.bus.ram[0x103], 0x53);
}

// errors at boot, and no disk
{
  const bad = makeDisk(); bad[16 + 3] = 0x41; // "*NANTENDO-HVC*"
  const n = new NES(bad);
  for (let i = 0; i < 120; i++) n.runFrame();
  eq("bad disk: DISK ERROR 21 on screen", text(n).includes("DISK ERROR 21"), true);
  const n2 = new NES(disk);
  n2.mapper.eject();
  for (let i = 0; i < 60; i++) n2.runFrame();
  eq("no disk: asks for one", text(n2).includes("INSERT A DISK"), true);
  n2.mapper.insert(0);
  eq("disk put in: it boots", boot(n2).sawLoading && n2.bus.ram[0x400] === 0xa5, true);
}

// ---------------- calling routines ----------------
// put a little program at $0700 that calls the BIOS, run it to its end, and report
const pre = Object.entries(ENTRY).map(([k, v]) => `${k} = $${v.toString(16)}`).join("\n");
function call(src, { max = 3e6, irq = false } = {}) {
  const { bytes, labels } = assemble(`${pre}\n  .org $0700\n${irq ? "" : "  SEI\n"}${src}\ndone:\n  JMP done\n`, { base: 0x700, size: 0x100 });
  nes.bus.ram.set(bytes, 0x700);
  nes.cpu.pc = 0x700;
  const c0 = nes.cpu.cycles;
  while (nes.cpu.pc !== labels.done && nes.cpu.cycles - c0 < max) nes.cpu.step();
  if (process.env.DEBUG && nes.cpu.pc !== labels.done) console.log("stuck at", nes.cpu.pc.toString(16), "A", nes.cpu.a.toString(16), "$4025", nes.mapper.control.toString(16), "pos", nes.mapper.pos);
  return { ok: nes.cpu.pc === labels.done, cycles: nes.cpu.cycles - c0, a: nes.cpu.a, x: nes.cpu.x, y: nes.cpu.y, labels };
}
const ram = nes.bus.ram;
call("  LDA #$00\n  STA $2000\n  STA $2001"); // NMIs and the picture off
nes.ppu.ctrl = nes.ppu.ctrl; // (nothing else to set up)

// timing
{
  const base = call("  NOP").cycles;
  eq("Delay131 takes exactly 131 cycles (JSR to RTS)", call("  JSR Delay131").cycles - (base - 2), 131);
  const y1 = call("  LDY #1\n  JSR Delayms").cycles, y3 = call("  LDY #3\n  JSR Delayms").cycles;
  eq("Delayms: 1790 cycles a millisecond", (y3 - y1) / 2, 1790);
}

// the disk: load, write, info, counts, errors
ram.set(DISK_ID, 0x0580);
ram.set([0x20, 0xff], 0x0590); // list: file $20
{
  ram.fill(0, 0x0500, 0x0510); nes.mapper.prgRam.fill(0, 0x800, 0x808);
  let r = call("  JSR LoadFiles\n  .word $0580\n  .word $0590");
  eq("LoadFiles: no error", r.ok && r.a, 0);
  eq("LoadFiles: 1 file loaded", r.y, 1);
  eq("LoadFiles: the file's data", hex(nes.mapper.prgRam.subarray(0x800, 0x808)), hex(later));
  ram.set([0x04, 0xff], 0x0592);
  r = call("  JSR LoadFiles\n  .word $0580\n  .word $0592");
  eq("LoadFiles: a list with no matching file loads nothing", r.a + "," + r.y, "0,0");
  // a graphics file while the game shows a picture: loaded intact, picture back on afterwards
  nes.mapper.chr.fill(0, 0, 32);
  ram.set([0x02, 0xff], 0x0598);
  r = call("  LDA #$1E\n  STA $FE\n  STA $2001\n  JSR LoadFiles\n  .word $0580\n  .word $0598");
  eq("LoadFiles: graphics file with the picture on arrives intact", r.a + "," + r.y + " " + hex(nes.mapper.chr.subarray(0, 32)), "0,1 " + hex(chr));
  eq("LoadFiles: the picture is back on after", ram[0xfe] + "," + nes.ppu.mask, "30,30");
  call("  JSR DisPFObj");
  // the wrong disk
  const wrong = (i, v, err) => {
    ram.set(DISK_ID, 0x05a0); ram[0x05a0 + i] = v;
    const res = call("  JSR LoadFiles\n  .word $05A0\n  .word $0590");
    eq(`LoadFiles: wrong disk ID byte ${i} -> error $${err.toString(16)}`, res.a, err);
  };
  wrong(0, 0x01, 0x04); wrong(1, 0x41, 0x05); wrong(5, 0x02, 0x06); wrong(6, 0x01, 0x07); wrong(7, 0x01, 0x08);
  // $FF in the ID = don't care
  ram.fill(0xff, 0x05a0, 0x05aa);
  eq("LoadFiles: $FF ID bytes match anything", call("  JSR LoadFiles\n  .word $05A0\n  .word $0590").a, 0);
  nes.mapper.eject();
  eq("LoadFiles: no disk -> error $01", call("  JSR LoadFiles\n  .word $0580\n  .word $0590").a, 1);
  nes.mapper.insert(0);

  // write a new file after the last one: 8 bytes from $0520 to load at $6900
  ram.set([1, 2, 3, 4, 0xaa, 0xbb, 0xcc, 0xdd], 0x0520);
  ram.set([0x30, ...Buffer.from("SAVEDATA"), 0x00, 0x69, 8, 0, 0, 0x20, 0x05, 0], 0x05b0);
  r = call("  JSR AppendFile\n  .word $0580\n  .word $05B0");
  eq("AppendFile: no error", r.ok && r.a, 0);
  // GetDiskInfo: the ID, the count, each file's ID + name, the disk size
  r = call("  JSR GetDiskInfo\n  .word $0400");
  eq("GetDiskInfo: no error", r.a, 0);
  eq("GetDiskInfo: disk ID", hex(ram.subarray(0x400, 0x40a)), hex(DISK_ID));
  eq("GetDiskInfo: 6 files now", ram[0x40a], 6);
  eq("GetDiskInfo: the new file is last", String.fromCharCode(...ram.subarray(0x40b + 5 * 9 + 1, 0x40b + 6 * 9)), "SAVEDATA");
  const size = [...files.map((f) => f.data.length), 8].reduce((a, b) => a + b + 261, 0);
  eq("GetDiskInfo: disk size", (ram[0x40b + 6 * 9] << 8) | ram[0x40b + 6 * 9 + 1], size);
  // load it back
  ram.set([0x30, 0xff], 0x0594);
  r = call("  JSR LoadFiles\n  .word $0580\n  .word $0594");
  eq("written file loads back", r.a + "," + r.y + " " + hex(nes.mapper.prgRam.subarray(0x900, 0x908)), "0,1 " + hex(ram.subarray(0x520, 0x528)));
  // and it's in the .fds that gets saved
  const saved = nes.mapper.exportDisk();
  eq("written file is in the saved .fds", saved.length === SIDE_SIZE && Buffer.from(saved).includes(Buffer.from([0x03, 5, 0x30, ...Buffer.from("SAVEDATA")])), true);
  // overwrite file 5 again with WriteFile (A = position): still 6 files
  ram[0x0520] = 0x99;
  r = call("  LDA #5\n  JSR WriteFile\n  .word $0580\n  .word $05B0");
  call("  JSR GetDiskInfo\n  .word $0400");
  eq("WriteFile over the last file: still 6", r.a + "," + ram[0x40a], "0,6");
  // file counts
  eq("CheckFileCount: more than there are -> error $31", call("  LDA #9\n  JSR CheckFileCount\n  .word $0580").a, 0x31);
  r = call("  LDA #1\n  JSR AdjustFileCount\n  .word $0580");
  call("  JSR GetDiskInfo\n  .word $0400");
  eq("AdjustFileCount: 1 fewer", r.a + "," + ram[0x40a], "0,5");
  r = call("  LDA #3\n  JSR SetFileCount\n  .word $0580");
  call("  JSR GetDiskInfo\n  .word $0400");
  eq("SetFileCount: 3", r.a + "," + ram[0x40a], "0,3");
  r = call("  LDA #4\n  JSR SetFileCount1\n  .word $0580");
  call("  JSR GetDiskInfo\n  .word $0400");
  eq("SetFileCount1: A + 1", r.a + "," + ram[0x40a], "0,5");
}

// interrupts: $0100 picks the NMI handler, $0101 the IRQ handler
{
  const nmiOnce = (sel) => {
    ram.fill(0, 0x410, 0x413);
    ram[0x100] = sel;
    call("  LDA #$90\n  STA $2000\nwait:\n  LDA $0410\n  ORA $0411\n  ORA $0412\n  BEQ wait\n  LDA #$10\n  STA $2000", { max: 60000 });
    return hex(ram.subarray(0x410, 0x413));
  };
  eq("NMI: $0100 = $40/$80/$C0 -> game vectors $DFF6/$DFF8/$DFFA", [0x40, 0x80, 0xc0].map(nmiOnce).join(" | "), "01 00 00 | 00 01 00 | 00 00 01");
  ram[0x100] = 0xc0;
  ram[0x413] = 0;
  // VINTWait: comes back at the next vblank with $0100 as it was and NMIs off again
  const r = call("  JSR VINTWait\n  LDA $0100", { max: 60000 });
  eq("VINTWait returns after the vblank", r.ok, true);
  eq("VINTWait keeps $0100", r.a, 0xc0);
  eq("VINTWait leaves NMIs off", ram[0xff] & 0x80, 0);
  // IRQ: the game's handler at $DFFE when $0101 = $C0
  ram[0x101] = 0xc0;
  let i = call("  LDA #$00\n  STA $4020\n  LDA #$02\n  STA $4021\n  LDA #$02\n  STA $4022\n  CLI\nwait:\n  LDA $0413\n  BEQ wait\n  SEI", { irq: true, max: 60000 });
  eq("IRQ: $0101 = $C0 -> game vector $DFFE", i.ok && ram[0x413], 1);
  // $0101 = $80: the BIOS acknowledges it itself
  ram[0x101] = 0x80;
  i = call("  LDA #$00\n  STA $4020\n  LDA #$01\n  STA $4021\n  LDA #$02\n  STA $4022\n  CLI\n  LDX #$00\nwait:\n  NOP\n  NOP\n  DEX\n  BNE wait\n  SEI", { irq: true, max: 60000 });
  eq("IRQ: $0101 = $80 -> acknowledged by the BIOS", i.ok && ram[0x413] === 1 && !nes.mapper.irq, true);
}

// VRAM
{
  // struct: 3 bytes, a fill, a column of 2 (step 32), a call into another struct, the end
  ram.set([0x21, 0x00, 0x03, 0x0a, 0x0b, 0x0c, 0x21, 0x20, 0x44, 0x07, 0x20, 0x42, 0x82, 0x11, 0x12, 0x4c, 0x40, 0x05, 0x20, 0x10, 0x01, 0x55, 0xff], 0x0500);
  ram.set([0x23, 0x00, 0x01, 0x33, 0x60], 0x0540);
  call("  JSR VRAMStructWrite\n  .word $0500");
  const v = nes.ppu.vram;
  eq("VRAMStructWrite: bytes", hex(v.subarray(0x100, 0x103)), "0a 0b 0c");
  eq("VRAMStructWrite: fill", hex(v.subarray(0x120, 0x124)), "07 07 07 07");
  eq("VRAMStructWrite: column", hex([v[0x042], v[0x062]]), "11 12");
  eq("VRAMStructWrite: call + return", hex([v[0x300], v[0x010]]), "33 55");
  // the VRAM buffer at $0302
  ram.set([0x7d, 0x00, 0xff], 0x300);
  ram.set([0x1a, 0x1b, 0x1c], 0x0560);
  let r = call("  LDA #$21\n  LDX #$80\n  LDY #3\n  JSR PrepareVRAMString\n  .word $0560");
  eq("PrepareVRAMString: fits ($FF)", r.a, 0xff);
  eq("PrepareVRAMString: buffer", hex(ram.subarray(0x302, 0x309)), "21 80 03 1a 1b 1c ff");
  call("  JSR WriteVRAMBuffer");
  eq("WriteVRAMBuffer: to VRAM", hex(v.subarray(0x180, 0x183)), "1a 1b 1c");
  eq("WriteVRAMBuffer: buffer emptied", hex(ram.subarray(0x301, 0x303)), "00 ff");
  ram[0x300] = 0x04;
  eq("PrepareVRAMString: too big -> $01", call("  LDA #$21\n  LDX #$80\n  LDY #3\n  JSR PrepareVRAMString\n  .word $0560").a, 1);
  ram[0x300] = 0x7d;
  // a 2x2 block of strings
  ram.set([0x22, 1, 2, 3, 4], 0x0568);
  call("  LDA #$21\n  LDX #$C0\n  JSR PrepareVRAMStrings\n  .word $0568\n  JSR WriteVRAMBuffer");
  eq("PrepareVRAMStrings: 2 rows of 2", hex([v[0x1c0], v[0x1c1], v[0x1e0], v[0x1e1]]), "01 02 03 04");
  // read back: records of address hi, lo, byte
  ram.set([0x21, 0x81, 0x00, 0x21, 0xc1, 0x00], 0x0310);
  call("  LDX #$10\n  LDY #2\n  JSR ReadVRAMBuffer");
  eq("ReadVRAMBuffer", hex([ram[0x312], ram[0x315]]), "1b 02");
  // fills
  call("  LDA #$24\n  LDX #$2A\n  LDY #$55\n  JSR VRAMFill");
  eq("VRAMFill: nametable + attributes", hex([v[0x000], v[0x3bf], v[0x3c0], v[0x3ff]]), "2a 2a 55 55");
  call("  LDA #$12\n  LDX #$FF\n  LDY #1\n  JSR VRAMFill");
  eq("VRAMFill: pattern rows", hex([nes.mapper.chr[0x1200], nes.mapper.chr[0x12ff], nes.mapper.chr[0x1300]]), "ff ff 00");
  // tiles: one plane from RAM as plane 0, plane 1 filled with $FF
  ram.set([1, 2, 3, 4, 5, 6, 7, 8], 0x0570);
  call("  LDA #$25\n  LDY #$05\n  LDX #1\n  JSR LoadTileset\n  .word $0570");
  eq("LoadTileset: 1 plane + fill", hex(nes.mapper.chr.subarray(0x520, 0x530)), "01 02 03 04 05 06 07 08 ff ff ff ff ff ff ff ff");
  ram.fill(0, 0x0578, 0x0588);
  call("  LDA #$22\n  LDY #$05\n  LDX #1\n  JSR LoadTileset\n  .word $0578");
  eq("LoadTileset: read a tile back", hex(ram.subarray(0x578, 0x580)), "01 02 03 04 05 06 07 08");
  // screen + scroll mirrors
  ram[0xfe] = 0x1e; call("  JSR DisPF"); eq("DisPF", ram[0xfe], 0x16);
  call("  JSR EnPFObj"); eq("EnPFObj", ram[0xfe], 0x1e);
  call("  JSR DisObj"); eq("DisObj", ram[0xfe], 0x0e);
  call("  JSR DisPFObj"); eq("DisPFObj", ram[0xfe], 0x06);
  ram[0xfc] = 0x10; ram[0xfd] = 0x20; call("  JSR SetScroll");
  eq("SetScroll", nes.ppu.fineX + (nes.ppu.t & 0x1f) * 8, 0x20);
  // positions
  ram[0x02] = 100; ram[0x03] = 50; call("  JSR Pixel2NamConv");
  eq("Pixel2NamConv", hex(ram.subarray(0, 2)), "21 86");
  ram[0x02] = 0; ram[0x03] = 0; call("  JSR Nam2PixelConv");
  eq("Nam2PixelConv", ram[0x02] + "," + ram[0x03], "96,48");
}

// sprites, controllers, memory, maths
{
  ram.fill(0, 0x200, 0x300); ram[0x200] = 0x42;
  call("  JSR SpriteDMA");
  eq("SpriteDMA", nes.ppu.oam[0], 0x42);
  // UploadObject: a 2x1 object at (40, 30), tiles from $10, flipped in X
  ram.set([0, 30, 0, 40, 0, 0, 0x00, 0x10, 0x10, 0x02, 0x12, 0x08], 0x0580);
  call("  LDA #$80\n  STA $00\n  LDA #$05\n  STA $01\n  JSR UploadObject");
  eq("UploadObject", hex(ram.subarray(0x208, 0x210)), "1e 10 42 30 1e 11 42 28");
  nes.pads[0].set("A", true); nes.pads[0].set("RIGHT", true);
  call("  JSR ReadPads");
  eq("ReadPads", ram[0xf5], 0x81);
  ram[0xf7] = 0; call("  JSR ReadDownPads"); const first = ram[0xf5];
  call("  JSR ReadDownPads");
  eq("ReadDownPads: new presses, then held", hex([first, ram[0xf5], ram[0xf7]]), "81 00 81");
  call("  JSR ReadDownVerifyPads");
  eq("ReadDownVerifyPads", ram[0xf7], 0x81);
  nes.pads[0].set("A", false); nes.pads[0].set("RIGHT", false);
  call("  LDA #$77\n  LDX #$05\n  LDY #$05\n  JSR MemFill");
  eq("MemFill", ram[0x500] === 0x77 && ram[0x5ff] === 0x77 && ram[0x4ff] !== 0x77, true);
  const j = call("  LDA #1\n  JSR JumpEngine\n  .word one\n  .word two\none:\n  LDA #1\n  JMP done\ntwo:\n  LDA #2");
  eq("JumpEngine", j.a, 2);
  ram[0x20] = 0x02; ram[0x21] = 0x00;
  call("  LDX #$20\n  LDY #2\n  JSR Random");
  eq("Random: shift register", hex(ram.subarray(0x20, 0x22)), "81 00");
  ram.set([0, 3, 0], 0x30);
  call("  LDX #$30\n  LDA #$32\n  JSR CounterLogic");
  eq("CounterLogic: wraps 0 -> 9 and counts the others down", hex(ram.subarray(0x30, 0x33)), "09 02 00");
  const k = call("  JSR ReadKeyboard");
  eq("ReadKeyboard: no keyboard plugged in", k.a, 0);
}

// each routine changes only what the documentation says it may (games count on the rest)
{
  // [routine, setup before the JSR, what it may change: registers + zero page addresses]
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const cases = [
    ["Delay131", "", []],
    ["Delayms", "  LDY #1", ["x", "y"]],
    ["DisPF", "", ["a", 0xfe]], ["EnPF", "", ["a", 0xfe]], ["DisObj", "", ["a", 0xfe]], ["EnObj", "", ["a", 0xfe]],
    ["DisPFObj", "", ["a", 0xfe]], ["EnPFObj", "", ["a", 0xfe]],
    ["VINTWait", "", [0xff]],
    ["SpriteDMA", "", ["a"]],
    ["SetScroll", "", ["a"]],
    ["Pixel2NamConv", "", ["a", 0x00, 0x01]],
    ["Nam2PixelConv", "", ["a", 0x02, 0x03]],
    ["Random", "  LDX #$20\n  LDY #2", ["a", "x", "y", 0x00, 0x20, 0x21]],
    ["CounterLogic", "  LDX #$30\n  LDA #$32", ["a", "x", 0x00, 0x30, 0x31, 0x32]],
    ["ReadPads", "", ["a", "x", 0xf5, 0xf6, 0x00, 0x01]],
    ["OrPads", "", ["a", 0xf5, 0xf6]],
    ["ReadDownPads", "", ["a", "x", 0x00, 0x01, ...range(0xf5, 0xf8)]],
    ["ReadOrDownPads", "", ["a", "x", 0x00, 0x01, ...range(0xf5, 0xf8)]],
    ["ReadDownVerifyPads", "", ["a", "x", 0x00, 0x01, ...range(0xf5, 0xf8)]],
    ["ReadOrDownVerifyPads", "", ["a", "x", 0x00, 0x01, ...range(0xf5, 0xf8)]],
    ["ReadDownExpPads", "", ["a", "x", 0x00, 0x01, ...range(0xf1, 0xf8)]],
    ["MemFill", "  LDA #0\n  LDX #5\n  LDY #5", ["a", "x", "y", 0x00, 0x01]],
    ["VRAMFill", "  LDA #$12\n  LDX #0\n  LDY #1", ["a", "x", "y", 0x00, 0x01, 0x02, 0xff]],
    ["LoadTileset\n  .word $0570", "  LDA #$2D\n  LDY #$05\n  LDX #2", ["a", "x", "y", ...range(0x00, 0x04), 0xff]],
    ["UploadObject", "  LDA #$80\n  STA $00\n  LDA #$05\n  STA $01", ["a", "x", "y", ...range(0x02, 0x0c)]],
    ["ReadKeyboard", "", ["a", "x", "y", ...range(0x00, 0x08), 0xfb]],
  ];
  ram.set([0, 30, 0, 40, 0, 0, 0x00, 0x10, 0x10, 0x02, 0x12, 0x08], 0x0580);
  const bad = [];
  for (const [name, setup, may] of cases) {
    const zp0 = ram.slice(0, 0x100);
    for (const a of [...range(0x00, 0x0f), ...range(0xf0, 0xfd)]) zp0[a] = (a * 7 + 3) & 0xff;
    zp0[0x20] = 0x5a; zp0[0x21] = 0x3c; zp0[0x30] = 4; zp0[0x31] = 3; zp0[0x32] = 2; zp0[0xff] = 0x10; zp0[0xfe] = 0x06;
    ram.set(zp0, 0);
    const r = call(`${setup}\n  STA $0110\n  STX $0111\n  STY $0112\n  JSR ${name}`, { max: 60000 });
    const before = { a: ram[0x110], x: ram[0x111], y: ram[0x112] };
    const zpSetup = zp0; // (setup code doesn't touch zero page except UploadObject's pointer)
    const changed = [];
    if (!r.ok) changed.push("didn't return");
    for (const reg of ["a", "x", "y"]) if (!may.includes(reg) && r[reg] !== before[reg]) changed.push(reg.toUpperCase());
    for (let a = 0; a < 0x100; a++) if (!may.includes(a) && ram[a] !== zpSetup[a] && !(name === "UploadObject" && a < 2)) changed.push("$" + a.toString(16).padStart(2, "0"));
    if (changed.length) bad.push(name.split("\n")[0] + ": " + changed.join(" "));
  }
  eq("routines change only what they're documented to", bad.join("; "), "");
  ram[0x100] = 0xc0;
  call("  JSR DisPFObj"); // (picture off again for the VRAM tests below)
}
// LoadTileset kind 3 (plane 0 = data XOR fill) and reading one plane back
{
  ram.set([0x81, 0x42, 0x24, 0x18, 0, 0xff, 0x0f, 0xf0], 0x0570);
  call("  LDA #$0D\n  LDY #$05\n  LDX #1\n  JSR LoadTileset\n  .word $0570");
  eq("LoadTileset kind 3 with fill: plane 0 = data XOR $FF, plane 1 = data", hex(nes.mapper.chr.subarray(0x500, 0x510)), "7e bd db e7 ff 00 f0 0f 81 42 24 18 00 ff 0f f0");
  call("  LDA #$08\n  LDY #$05\n  LDX #1\n  JSR LoadTileset\n  .word $0578");
  ram.fill(0, 0x0578, 0x0580);
  call("  LDA #$0A\n  LDY #$05\n  LDX #1\n  JSR LoadTileset\n  .word $0578");
  eq("LoadTileset kind 2: write, then read the data plane back", hex(ram.subarray(0x578, 0x580)), hex(nes.mapper.chr.subarray(0x508, 0x510)));
}

// ---------------- db_fds boots on it too ----------------
{
  const db = new Uint8Array(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "roms", "audio", "db_fds.fds")));
  const n = new NES(db);
  let f = 0;
  for (; f < 600 && !(n.cpu.pc < 0x800 && f > 10); f++) n.runFrame();
  eq("db_fds boots on our BIOS", n.cpu.pc < 0x800, true);
  // with your own BIOS dump, the same disk ends up in the same state (the picture, after a while)
  const biosFile = join(homedir(), ".sprite0", "bios", "disksys.rom");
  if (existsSync(biosFile)) {
    const g = new NES(db, { bios: new Uint8Array(readFileSync(biosFile)) });
    let gf = 0;
    for (; gf < 1200 && !(g.cpu.pc < 0x800 && gf > 10); gf++) g.runFrame();
    for (let i = 0; i < 120; i++) { n.runFrame(); g.runFrame(); }
    eq("db_fds: same RAM as on Nintendo's BIOS", n.mapper.prgRam.every((v, i) => v === g.mapper.prgRam[i]) && n.bus.ram.subarray(0x200).every((v, i) => v === g.bus.ram[0x200 + i]), true);
    eq("db_fds: same picture as on Nintendo's BIOS", n.ppu.frame.every((v, i) => v === g.ppu.frame[i]), true);
  } else console.log("SKIP  comparing with Nintendo's BIOS (no dump at " + biosFile + ")");
}

// ---------------- which BIOS the app picks ----------------
{
  const home = mkdtempSync(join(tmpdir(), "sp0bios"));
  let note = "";
  const b = loadBios(home, disk, (m) => { note = m; });
  eq("app without a BIOS dump: uses the built-in one", b.length === 8192 && b.every((v, i) => v === bios[i]), true);
  eq("...and says where your own dump would go", note.includes(join(home, "bios", "disksys.rom")), true);
  mkdirSync(join(home, "bios"));
  const mine = new Uint8Array(8192).fill(0x60);
  writeFileSync(join(home, "bios", "disksys.rom"), mine);
  note = "";
  const b2 = loadBios(home, disk, (m) => { note = m; });
  eq("app with a BIOS dump: uses yours", b2[0] === 0x60 && note === "", true);
  eq("the font has every letter and digit", [..."0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"].every((c) => tileOf(c) < 36), true);
}

console.log(fails ? `${fails} of ${checks} built-in FDS BIOS checks FAILED` : `all ${checks} built-in FDS BIOS checks passed`);
process.exitCode = fails ? 1 : 0;
