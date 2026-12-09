// Famicom Disk System checks: the disk image format, the drive, the timer IRQ, the sound channel,
// and (if you have Nintendo's BIOS at ~/.sprite0/bios/disksys.rom) booting a real disk all the
// way into the game with it. The test disk is Brad Smith's db_fds (test/roms/audio, freely redistributable).
// run: node test/fds.js
import { readFileSync, existsSync, mkdtempSync } from "fs";
import { join, dirname } from "path";
import { homedir, tmpdir } from "os";
import { fileURLToPath } from "url";
import { NES } from "../src/nes.js";
import { FDS, loadFDS, gapSide, ungapSide, isFdsImage, SIDE_SIZE } from "../src/fds.js";
import { loadBios } from "../app/rom.js";
import { saveState, loadState } from "../src/state.js";

let fails = 0, checks = 0;
function eq(what, got, want) {
  checks++;
  if (got !== want) { fails++; console.log(`FAIL ${what}: got ${got}, want ${want}`); }
}
const disk = new Uint8Array(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "roms", "audio", "db_fds.fds")));
const biosFile = join(homedir(), ".sprite0", "bios", "disksys.rom");
const bios = existsSync(biosFile) ? new Uint8Array(readFileSync(biosFile)) : null;
const fakeBios = new Uint8Array(8192).fill(0xea);

// ---- the image format ----
eq("recognizes a .fds image", isFdsImage(disk), true);
eq("...and not a .nes", isFdsImage(new Uint8Array([0x4e, 0x45, 0x53, 0x1a, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), false);
const side = disk.subarray(16, 16 + SIDE_SIZE);
const gapped = gapSide(side);
eq("gapped side starts with the lead-in gap, then the $80 mark", [gapped[3536], gapped[3537], gapped[3538]].join(), `0,${0x80},1`);
eq("disk info block intact", String.fromCharCode(...gapped.subarray(3539, 3553)), "*NINTENDO-HVC*");
eq("gaps + CRCs come back out cleanly", ungapSide(gapped).every((v, i) => v === side[i]), true);

// ---- no BIOS dump: Sprite0's own BIOS, and a clear note (test/fdsbios.js tests that BIOS) ----
let msg = "";
eq("no BIOS given: the built-in one", new NES(disk).cart.builtinBios, true);
loadBios(mkdtempSync(join(tmpdir(), "sp0")), disk, (m) => { msg = m; });
eq("app tells you it's using the built-in BIOS", /built-in/.test(msg) && /isn't included/.test(msg), true);
eq("app tells you where your own BIOS goes", msg.includes(join("bios", "disksys.rom")), true);
msg = "";
try { loadFDS(disk, new Uint8Array(100)); } catch (e) { msg = e.message; }
eq("wrong-size BIOS is caught", /8192 bytes/.test(msg), true);

// ---- drive, timer, saving ----
{
  const m = new FDS(loadFDS(disk, fakeBios));
  m.cpuWrite(0x4023, 0x83);
  eq("disk in", m.cpuRead(0x4032) & 1, 0);
  m.eject(); eq("ejected: $4032 bit 0", m.cpuRead(0x4032) & 1, 1);
  m.insert(0); eq("back in", m.cpuRead(0x4032) & 1, 0);
  eq("one side in this image", m.sideCount, 1);
  // timer IRQ: reload 10, enabled -> fires on the 11th cycle, and once only without repeat
  m.cpuWrite(0x4020, 10); m.cpuWrite(0x4021, 0); m.cpuWrite(0x4022, 2);
  for (let i = 0; i < 10; i++) m.cpuClock();
  eq("timer IRQ not yet", m.irq, false); m.cpuClock(); eq("timer IRQ", m.irq, true);
  eq("$4030 reports it (and acks)", m.cpuRead(0x4030) & 1, 1); eq("acked", m.irq, false);
  // reading: motor on, start reading, wait for the first block's first byte (type 1)
  m.delay = 0; m.cpuWrite(0x4025, 0x2f); m.cpuClock(); m.cpuWrite(0x4025, 0x2d); m.cpuWrite(0x4025, 0x6d);
  let cyc = 0; while (!(m.cpuRead(0x4030) & 2) && cyc < 2e6) { m.cpuClock(); cyc++; }
  eq("first byte read is the block type", m.cpuRead(0x4031), 1);
  eq("it took the lead-in gap to get there", Math.abs(cyc - 3539 * 149) < 300, true);
  // writing a byte marks the disk changed, and the change survives exporting to .fds
  m.cpuWrite(0x4025, 0x2f); m.cpuClock();                // back to the start
  m.cpuWrite(0x4024, 0x77); m.cpuWrite(0x4025, 0x41);    // motor on, write mode, writing data
  m.pos = 3538 + 21; m.byteTimer = 1; m.cpuClock();      // write over byte 21 of the disk info block
  eq("drive wrote the byte", m.disk()[3559], 0x77);
  eq("disk marked as changed (to be saved)", m.diskDirty, true);
  eq("exported .fds has the change", m.exportDisk()[21], 0x77);
  const m2 = new FDS(loadFDS(disk, fakeBios)); m2.importDisk(m.exportDisk());
  eq("a saved disk loads back", m2.disk()[3559], 0x77);
}

// ---- sound ----
{
  const m = new FDS(loadFDS(disk, fakeBios));
  m.cpuWrite(0x4023, 0x83);
  m.cpuWrite(0x4089, 0x80); for (let i = 0; i < 64; i++) m.cpuWrite(0x4040 + i, i < 32 ? 63 : 0); m.cpuWrite(0x4089, 0x00); // a square wave
  m.cpuWrite(0x4080, 0x80 | 32);           // volume 32, no envelope
  m.cpuWrite(0x4087, 0x80);                // modulator off
  m.cpuWrite(0x4082, 1000 & 0xff); m.cpuWrite(0x4083, 1000 >> 8); // pitch 1000 -> 1789773*1000/(16*2^18) = 426.7Hz
  let crossings = 0, prev = 0, peak = 0;
  const N = 1789773;
  for (let i = 0; i < N; i++) {
    m.cpuClock();
    const s = m.audioOut() - 0.358 / 2016 * 63 * 32 / 2; // centered
    if (prev <= 0 && s > 0) crossings++;
    prev = s; peak = Math.max(peak, m.audioOut());
  }
  eq("FDS wave pitch within 1% of 426.7Hz", Math.abs(crossings - 426.7) < 4.3, true);
  eq("FDS full volume level", Math.abs(peak - 0.358) < 0.03, true);
  m.cpuWrite(0x4080, 0x80 | 0); eq("volume 0 mutes right away", m.outVol, 0);
}

// ---- a real boot through the BIOS ----
if (!bios) console.log(`SKIP  booting a disk (no FDS BIOS at ${biosFile})`);
else {
  const nes = new NES(disk, { bios });
  const text = (page) => [...nes.ppu.vram.subarray(page * 0x400, page * 0x400 + 0x3c0)]
    .map((t) => (t < 10 ? String(t) : t < 36 ? String.fromCharCode(55 + t) : " ")).join("");
  let sawLoading = false, f = 0;
  for (; f < 60 * 20; f++) {
    nes.runFrame();
    if (text(0).includes("NOW LOADING")) sawLoading = true;
    if (sawLoading && nes.cpu.pc < 0x0800) break; // the test's code runs from RAM once it's loaded
  }
  eq("BIOS shows NOW LOADING", sawLoading, true);
  eq("game loaded and running", nes.cpu.pc < 0x0800, true);
  eq("no BIOS error on screen", text(0).includes("ERR"), false);
  // save states work for disk games too (the disk itself is part of the state)
  const st = saveState(nes), copy = new NES(disk, { bios });
  loadState(copy, st);
  for (let i = 0; i < 30; i++) { nes.runFrame(); copy.runFrame(); }
  eq("save state of a disk game plays on identically", nes.ppu.frame.every((v, i) => v === copy.ppu.frame[i]) && nes.cpu.pc === copy.cpu.pc, true);
}
console.log(fails ? `${fails} of ${checks} FDS checks FAILED` : `all ${checks} FDS checks passed`);
process.exitCode = fails ? 1 : 0;
