// AccuracyCoin (by 100thCoin, MIT license): 147 accuracy tests on one cartridge.
// https://github.com/100thCoin/AccuracyCoin
//
// The cartridge has a menu with 22 pages of tests. On a real NES you pick a page with
// left/right and press A to run every test on it. We do exactly that, one page per emulator,
// all pages side by side on the CPU cores. A test that hangs only stalls its own page.
// Each test writes its result into RAM ($0400-$04FF):
//   (n<<2) | 1 = passed (n is usually 0; where real consoles differ, n says which behavior was seen)
//   (n<<2) | 2 = failed with error code n (AccuracyCoin's README explains every code)
//   0          = never ran (the page hung before reaching it), 3 = started but never finished
// Five "DRAW" tests on the Power On State page only print things and aren't scored.
// run: node test/accuracycoin.js          (prints only the failures)
//      node test/accuracycoin.js -v       (prints every test)
import { readFileSync } from "fs";
import { Worker, isMainThread, parentPort, workerData } from "worker_threads";
import { cpus } from "os";
import { NES } from "../src/nes.js";

const rom = new Uint8Array(readFileSync(new URL("./roms/accuracycoin/AccuracyCoin.nes", import.meta.url)));
const TESTS = JSON.parse(readFileSync(new URL("./roms/accuracycoin/tests.json", import.meta.url), "utf8"));
const PAGES = [...new Set(TESTS.map(([page]) => page))]; // in menu order
const scored = ([, , addr]) => addr !== 0x3ff;

function runPage(pageIndex) {
  const nes = new NES(rom);
  const ram = nes.bus.ram;
  const frames = (n) => { for (let i = 0; i < n; i++) nes.runFrame(); };
  const press = (button) => { nes.pads[0].set(button, true); frames(3); nes.pads[0].set(button, false); frames(3); };
  // the menu comes up after a few power-on checks, then NMI gets turned on
  for (let f = 0; f < 1200 && !(nes.ppu.ctrl & 0x80); f++) nes.runFrame();
  frames(10);
  for (let i = 0; i < pageIndex; i++) press("RIGHT");
  press("A"); // cursor is on the page number: A runs the whole page
  const mine = TESTS.filter(([page]) => page === PAGES[pageIndex]).filter(scored);
  let f = 0;
  // 3 = "running right now" (the menu marks a test like that before starting it)
  while (f < 60 * 120 && mine.some(([, , a]) => ram[a] === 0 || ram[a] === 3)) { nes.runFrame(); f++; }
  return mine.map(([page, name, addr]) => ({ page, name, r: ram[addr] }));
}

if (!isMainThread) {
  parentPort.postMessage(runPage(workerData));
} else {
  const verbose = process.argv.includes("-v");
  const todo = PAGES.map((p, i) => i).filter((i) => TESTS.some((t) => t[0] === PAGES[i] && scored(t)));
  const results = await Promise.all(todo.map((i) => new Promise((done, fail) => {
    const w = new Worker(new URL(import.meta.url), { workerData: i });
    w.on("message", done); w.on("error", fail);
  })));
  let pass = 0, total = 0;
  for (const { page, name, r } of results.flat()) {
    total++;
    const ok = (r & 3) === 1;
    if (ok) pass++;
    const verdict = ok ? "PASS" : r === 0 ? "NOT RUN" : r === 3 ? "HUNG" : (r & 3) === 2 ? `FAIL #${(r >> 2).toString(36).toUpperCase()}` : `?? $${r.toString(16)}`;
    if (!ok || verbose) console.log(`${verdict.padEnd(8)} ${page}: ${name}${ok && r >> 2 ? ` (behavior ${r >> 2})` : ""}`);
  }
  console.log(`\nAccuracyCoin: ${pass} of ${total} passed`);
  process.exitCode = pass === total ? 0 : 1;
}
