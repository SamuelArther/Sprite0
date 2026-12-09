// The save state promise: states saved by old Sprite0 (and HVC) versions must keep loading.
// test/states/ holds states made with each old format version, on a test ROM that lives
// in this repo. This fails if any stored field no longer exists (renamed without a
// migration in src/state.js) or if loading throws.
// node test/state-compat.js            check
// node test/state-compat.js --freeze   save a new state for the CURRENT format version
import { readFileSync, writeFileSync, readdirSync, existsSync } from "fs";
import { gzipSync, gunzipSync } from "zlib";
import { NES } from "../src/nes.js";
import { saveState, loadState, orphanFields } from "../src/state.js";

const dir = new URL("./states/", import.meta.url);
const rom = new Uint8Array(readFileSync(new URL("./roms/nestest.nes", import.meta.url)));

if (process.argv.includes("--freeze")) {
  const nes = new NES(rom);
  for (let i = 0; i < 120; i++) nes.runFrame();
  const bytes = saveState(nes);
  const v = JSON.parse(bytes.toString()).hvc;
  const file = new URL(`v${v}.state.gz`, dir);
  if (existsSync(file)) { console.log(`v${v} is already frozen. old states are never replaced.`); process.exit(1); }
  writeFileSync(file, gzipSync(bytes));
  console.log(`froze format v${v}`);
  process.exit(0);
}

let bad = 0;
for (const f of readdirSync(dir).filter((x) => x.endsWith(".state.gz")).sort()) {
  const bytes = gunzipSync(readFileSync(new URL(f, dir)));
  const nes = new NES(rom);
  for (let i = 0; i < 120; i++) nes.runFrame(); // some fields only appear once the chips are running
  const orphans = orphanFields(nes, bytes);
  let err = null;
  try { loadState(nes, bytes); for (let i = 0; i < 60; i++) nes.runFrame(); } catch (e) { err = e.message; }
  const ok = !orphans.length && !err;
  if (!ok) bad++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${f}${err ? "  " + err : ""}${orphans.length ? "  missing: " + orphans.join(", ") : ""}`);
}
process.exit(bad ? 1 : 0);
