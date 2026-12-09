// Runs the community test ROMs and prints a pass/fail scoreboard.
// Newer blargg tests report through $6000 (status) + $6004 (text).
// Older ones only show the result on screen, so we also read the screen as text.
// run: node test/suite.js [filter]
// The ROMs are run side by side on all CPU cores (each in its own worker thread), then printed in order.
import { readFileSync, readdirSync, statSync, mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { Worker, isMainThread, parentPort, workerData } from "worker_threads";
import { cpus } from "os";
import { NES } from "../src/nes.js";
import { makePalette } from "../src/palette.js";
import { encodePNG } from "../src/png.js";

const root = new URL("./roms/suite/", import.meta.url).pathname.replace(/^\/(\w:)/, "$1");
const shots = join(root, "..", "..", "shots");
mkdirSync(shots, { recursive: true });
const pal = makePalette();
const filters = process.argv.slice(2); // any of these substrings (none = run everything)

function* walk(d) { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) yield* walk(p); else if (f.endsWith(".nes")) yield p; } }

function screenText(nes, lettersAt1 = false) {
  // blargg's fonts put ASCII in the tile numbers, so the nametable IS the text
  // (Holy Mapperel's font has digits/punctuation in ASCII but A-Z at tiles 1-26)
  const lines = [];
  for (let row = 0; row < 30; row++) {
    let s = "";
    for (let col = 0; col < 32; col++) {
      const t = nes.ppu.vram[row * 32 + col];
      s += lettersAt1 && t >= 1 && t <= 26 ? String.fromCharCode(64 + t) : t >= 32 && t < 127 ? String.fromCharCode(t) : " ";
    }
    if (s.trim()) lines.push(s.trimEnd());
  }
  return lines.join("\n");
}
function memText(nes, at) { let s = ""; for (let a = at; a < at + 1000; a++) { const c = nes.bus.read(a); if (!c) break; s += String.fromCharCode(c); } return s; }

// these just draw something to look at, there's no pass/fail. check their screenshot in test/shots
// apu_mixer = listen for silence. mmc5test(_v2) = interactive CHR bank viewer, exram = steady color bars
// dmc_tests/ = blargg's early DMC tests: they make clicks to LISTEN to, there's nothing on screen to check
const VISUAL = ["full_palette/", "apu_mixer/", "mmc5test/", "mmc5test_v2/", "exram/", "dmc_tests/"];
// some tests just print their results plus a checksum (CRC) of everything printed, and real consoles can
// give one of a few answers (depending on how the CPU and PPU happened to line up at power-on).
// these are the checksums the test's own source code lists as correct.
const GOOD_CRC = {
  "dmc_dma_during_read4/dma_2007_read.nes": ["159A7A8F", "5E3DF9C4"],
  "dmc_dma_during_read4/double_2007_read.nes": ["85CFD627", "F018C287", "440EF923", "E52F41A5"],
};
// these test the older MMC3 chip (rev A / "alt" IRQ). their iNES headers can't say so, so run
// them as an NES 2.0 MMC3 submapper 4, which is what the header would say if it could
const MMC3_REV_A = ["6-MMC3_alt", "5.MMC3_rev_A"];
function asMmc3RevA(rom) { rom[7] = (rom[7] & 0xf3) | 0x08; rom[8] = 0x40; rom.fill(0, 9, 16); return rom; }

// Holy Mapperel (a cartridge board tester) prints its findings: the mapper it detected,
// RAM sizes, and a 4-digit "detailed test result" that's 0000 when every check passed.
// file names say what the board is: M<mapper>_P<prg>_C<chr rom>/CR<chr ram>_W/S<prg ram>
function judgeMapperel(name, text) {
  const m = /M(\d+)[._]/.exec(name); // (M78.3 = mapper 78, submapper 3)
  const ram = /_[WS](\d+K)/.exec(name);
  const ok = text.trimStart().startsWith(String(m[1]).padStart(3, "0") + " ") && /DETAILED TEST RESULT: 0000/.test(text)
    && (ram ? text.includes(`${ram[1]} PRG RAM OK`) : text.includes("PRG RAM MISSING"));
  return ok ? "PASS" : "FAIL";
}
function runOne(file) {
  const name = file.slice(root.length).split(String.fromCharCode(92)).join("/");
  let verdict = "TIMEOUT", detail = "";
  const isVisual = VISUAL.some((v) => name.startsWith(v));
  try {
    let rom = new Uint8Array(readFileSync(file));
    if (MMC3_REV_A.some((r) => name.includes(r))) rom = asMmc3RevA(rom);
    const nes = new NES(rom, { region: name.startsWith("pal_") ? "pal" : undefined }); // PAL tests run on a PAL console
    const mapperel = name.startsWith("holy_mapperel/");
    let resetAt = -1;
    for (let f = 0; f < 60 * 60; f++) {
      nes.runFrame();
      const sig = nes.mapper.prgRam[1] === 0xde && nes.mapper.prgRam[2] === 0xb0 && nes.mapper.prgRam[3] === 0x61;
      if (sig) {
        const st = nes.mapper.prgRam[0];
        if (st === 0x81 && resetAt < 0) resetAt = f + 60; // test wants a reset press (blargg: wait at least 100ms; its message stays up a bit)
        if (f === resetAt) { nes.reset(); resetAt = -2; }
        if (st < 0x80) { verdict = st === 0 ? "PASS" : `FAIL(${st})`; detail = memText(nes, 0x6004); break; }
      } else if (mapperel && f > 60 * 10) {
        detail = screenText(nes, true); verdict = judgeMapperel(name, detail); break;
      } else if (f > 60 * 20) { // old style: just look at the screen after 20s
        const t = screenText(nes);
        const crc = GOOD_CRC[name];
        verdict = /passed/i.test(t) || t.trim() === "$01" ? "PASS" : /fail/i.test(t) ? "FAIL"
          : crc ? (crc.some((c) => t.includes(c)) ? "PASS" : "FAIL") : "??";
        detail = t; break;
      }
    }
    const px = new Uint32Array(256 * 240).map((_, i) => pal[nes.ppu.frame[i]]);
    writeFileSync(join(shots, name.replace(/\//g, "__") + ".png"), encodePNG(px, 256, 240));
    if (verdict === "TIMEOUT") detail = screenText(nes);
  } catch (e) { verdict = "CRASH"; detail = e.stack.split("\n").slice(0, 3).join(" | "); }
  if (isVisual) { verdict = "VISUAL"; detail = "(look at the screenshot)"; }
  return { name, verdict, detail };
}

if (!isMainThread) {
  parentPort.on("message", (file) => parentPort.postMessage(runOne(file)));
} else {
  const files = [...walk(root)].filter((file) => !filters.length || filters.some((f) => file.split(String.fromCharCode(92)).join("/").includes(f)));
  const results = new Array(files.length);
  let next = 0, done = 0;
  const workers = Math.max(1, Math.min(files.length, cpus().length - 2));
  await new Promise((finish) => {
    if (!files.length) finish();
    for (let w = 0; w < workers; w++) {
      const worker = new Worker(new URL(import.meta.url), { argv: process.argv.slice(2) });
      const give = () => { if (next < files.length) { worker.postMessage(files[next]); worker.job = next++; } else worker.terminate(); };
      worker.on("message", (r) => { results[worker.job] = r; if (++done === files.length) finish(); give(); });
      give();
    }
  });
  let pass = 0, fail = 0, visual = 0;
  for (const { name, verdict, detail } of results) {
    verdict === "PASS" ? pass++ : verdict === "VISUAL" ? visual++ : fail++;
    console.log(`${verdict.padEnd(8)} ${name}${verdict === "PASS" ? "" : "\n    " + detail.trim().replace(/\n/g, "\n    ")}`);
  }
  console.log(`\n${pass} passed, ${fail} not passing, ${visual} visual-only`);
  process.exitCode = fail ? 1 : 0;
}
