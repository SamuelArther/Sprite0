// How loud is each sound chip compared to the NES's own pulse channel?
// Brad Smith's db_* test ROMs (test/roms/audio, freely redistributable) play a full-volume APU
// pulse wave, then a full-volume wave on the expansion chip. People recorded these on real
// Famicoms (nesdev forum thread "Expansion audio volume survey", t=17741), so we play the same
// ROMs, measure both tones, and check the difference matches what the hardware did.
// The Disk System one needs your FDS BIOS (~/.sprite0/bios/disksys.rom); skipped without it.
// run: node test/audio-levels.js
import { readFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { homedir } from "os";
import { fileURLToPath } from "url";
import { NES } from "../src/nes.js";

const dir = join(dirname(fileURLToPath(import.meta.url)), "roms", "audio");
const biosFile = join(homedir(), ".sprite0", "bios", "disksys.rom");
const bios = existsSync(biosFile) ? new Uint8Array(readFileSync(biosFile)) : undefined;

// [rom, chip, hardware result in dB (expansion minus APU), how far off we may be]
const CASES = [
  ["db_apu.nes", "APU triangle vs pulse", -0.17, 0.5],     // -0.3 / -0.03
  ["db_vrc6a.nes", "VRC6", -0.45, 1.0],                     // +0.2 (Esper Dream 2) / -1.11 (Akumajou Densetsu)
  ["db_vrc6b.nes", "VRC6 (mapper 26)", -0.45, 1.0],
  ["db_vrc7.nes", "VRC7", 11.1, 1.0],                       // 11.3 / 10.88 (Lagrange Point)
  ["db_mmc5.nes", "MMC5", 0.5, 1.0],                        // 1.0 / 0.05
  ["db_n163.nes", "Namco 163", 15.5, 4.0],                  // 11.6 to 19.2: it depends on the game's board
  ["db_5b.nes", "Sunsoft 5B (volume 12)", -1.3, 1.0],
  ["db_fds.fds", "Famicom Disk System", 6.6, 1.0],
];

function measure(file) {
  const nes = new NES(new Uint8Array(readFileSync(join(dir, file))), { bios });
  nes.apu.setSampleRate(44100);
  const W = 4410, rms = []; // 0.1s windows
  let acc = 0, n = 0;
  for (let f = 0; f < 60 * 30 && rms.length < 300; f++) {
    nes.runFrame();
    for (const s of nes.apu.takeSamples()) { acc += s * s; if (++n === W) { rms.push(Math.sqrt(acc / W)); acc = 0; n = 0; } }
    // the two tones are the first two long stretches of sound (the short buzzes before them are skipped)
    const g = groups(rms);
    if (g.length >= 2) return 20 * Math.log10(median(g[1]) / median(g[0]));
  }
  return NaN;
}
function groups(rms) {
  const out = []; let cur = [];
  for (const v of rms) { if (v > 0.005) cur.push(v); else { if (cur.length >= 10) out.push(cur); cur = []; } }
  return out;
}
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

let fails = 0, ran = 0;
for (const [file, chip, want, tol] of CASES) {
  if (file.endsWith(".fds") && !bios) { console.log(`SKIP  ${chip} (no FDS BIOS at ${biosFile})`); continue; }
  const got = measure(file); ran++;
  const ok = Math.abs(got - want) <= tol;
  if (!ok) fails++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${chip.padEnd(24)} ${got >= 0 ? "+" : ""}${got.toFixed(2)} dB (real hardware ${want >= 0 ? "+" : ""}${want} dB)`);
}
console.log(fails ? `${fails} of ${ran} audio level checks FAILED` : `all ${ran} audio level checks passed`);
process.exitCode = fails ? 1 : 0;
