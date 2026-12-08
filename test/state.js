// Save state test: save mid-game, keep playing, then load into a FRESH emulator and play
// the same inputs again. Every pixel, every byte of RAM and every sound sample must match.
// run: node test/state.js <rom.nes|zip> [...]
import { readFileSync } from "fs";
import { inflateRawSync } from "zlib";
import { createHash } from "crypto";
import { NES } from "../src/nes.js";
import { saveState, loadState } from "../src/state.js";
import { readZipNode } from "../src/zip.js";

const load = (p) => { const b = new Uint8Array(readFileSync(p)); return /\.zip$/i.test(p) ? readZipNode(b, inflateRawSync).bytes : b; };
const BTN = ["A", "B", "SELECT", "START", "UP", "DOWN", "LEFT", "RIGHT"];
// pseudo-random but repeatable button mashing
const inputs = (f) => { let x = (f * 2654435761) >>> 0; return BTN.filter((_, i) => (x >> (i * 3 + 5)) & 1 && (i !== 2)); };
function play(nes, from, n) {
  const h = createHash("sha1");
  for (let f = from; f < from + n; f++) {
    const down = f < 400 ? (f % 60 < 5 ? ["START"] : []) : inputs(f);
    for (const b of BTN) nes.pads[0].set(b, down.includes(b));
    nes.runFrame();
    h.update(nes.ppu.frame); h.update(nes.bus.ram); h.update(nes.apu.takeSamples());
  }
  return h.digest("hex");
}

let bad = 0;
const roms = process.argv.slice(2);
for (const path of roms) {
  const rom = load(path);
  const a = new NES(rom);
  play(a, 0, 900);
  const snap = saveState(a);
  const after1 = play(a, 900, 600);
  const b = new NES(rom); // brand new emulator
  b.runFrame(); // put it in some other state first
  loadState(b, snap);
  const after2 = play(b, 900, 600);
  const ok = after1 === after2;
  if (!ok) bad++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${path.split(/[\/]/).pop()}  (${(snap.length / 1024).toFixed(0)} KB)`);
}
process.exit(bad ? 1 : 0);
