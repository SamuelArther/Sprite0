// The real Duck Hunt, with the Zapper. Uses Samuel's own cartridge dump (the "Super Mario Bros. +
// Duck Hunt" multicart, packed as a .sp0), which is never part of the repo: without it this test
// says so and skips. Point SPRITE0_DUCKHUNT at the file if it lives somewhere else.
//   1. on the emulated console: pick Duck Hunt in the multicart menu, start Game A, aim the Zapper
//      at each duck and pull the trigger. Every shot has to hit (the score goes up, by the same
//      amount the game shows), and every shot makes the game draw its black "flash" frame.
//      Then the same game again, shooting at the sky: nothing may count.
//   2. the real game window (hidden, muted), shooting with a pretend mouse: the hit still counts,
//      and the window never shows the flash frame (the game sees it, the player doesn't)
// run: node test/duckhunt.js
import { existsSync, mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { homedir, tmpdir } from "os";
import { readCart } from "../app/cart.js";
import { NES } from "../src/nes.js";
import { saveState, loadState } from "../src/state.js";
import { isDetectionLook } from "../app/flash.js";

const path = process.env.SPRITE0_DUCKHUNT || join(homedir(), "Games", "NES", "Super Mario Bros. + Duck Hunt (USA).sp0");
if (!existsSync(path)) {
  console.log(`Duck Hunt test skipped: no ${path} (it's a real cartridge dump, so it isn't in the repo)`);
  process.exit(0);
}

let fails = 0, checks = 0;
const eq = (what, got, want) => { checks++; if (got !== want) { fails++; console.log(`FAIL ${what}: got ${got}, want ${want}`); } };

const { meta, files } = readCart(path);
const rom = files[meta.rom?.file || "game.nes"];
// Duck Hunt keeps the score as 6 decimal digits, 2 per byte, at $C4-$C6
const score = (ram) => +[ram[0xc4], ram[0xc5], ram[0xc6]].map((b) => b.toString(16).padStart(2, "0")).join("");

// where the duck is: the box around its sprites (tiles below $40; the dog and the score pop-ups use
// higher ones). null until it's fully up in the sky, above the grass
function duckBox(oam) {
  let x0 = 999, y0 = 999, x1 = -1, y1 = -1, n = 0;
  for (let i = 0; i < 256; i += 4) {
    const y = oam[i], tile = oam[i + 1], x = oam[i + 3];
    if (y >= 0xef || tile >= 0x40) continue;
    n++; x0 = Math.min(x0, x); x1 = Math.max(x1, x + 8); y0 = Math.min(y0, y + 1); y1 = Math.max(y1, y + 9);
  }
  if (n < 6 || y0 < 16 || y1 > 140 || x1 - x0 > 48) return null;
  return { x: (x0 + x1) >> 1, y: (y0 + y1) >> 1 };
}

// the multicart menu: SELECT moves the cursor to DUCK HUNT, START picks it; then START = Game A
// (frame numbers from power-on, the same for the console and the window)
const MENU = [[200, 208, "SELECT"], [228, 236, "START"], [376, 384, "START"]];
const menuButtons = (f) => MENU.filter(([a, b]) => f >= a && f < b).map(([, , btn]) => btn);

// 1) the emulated console
const nes = new NES(rom), z = nes.plugZapper(true), ram = nes.bus.ram;
let flashes = 0;
const run = (n) => {
  for (let i = 0; i < n; i++) {
    const f = nes.ppu.frameCount;
    for (const b of ["SELECT", "START"]) nes.pads[0].set(b, menuButtons(f).includes(b));
    nes.runFrame();
    if (isDetectionLook(nes.ppu.frame)) flashes++;
  }
};
run(420);
const gameA = saveState(nes); // the moment Game A starts (to replay it with bad aim)
function shootDucks(aimAt, ducks = 3) {
  const scores = [];
  for (let d = 0; d < ducks; d++) {
    let box = null;
    for (let f = 0; f < 1500 && !box; f++) { run(1); box = duckBox(nes.ppu.oam); }
    if (!box) { scores.push(-1); continue; }
    const before = flashes;
    z.aim(...aimAt(box));
    z.setTrigger(true); run(2); z.setTrigger(false); run(60);
    eq(`duck ${d + 1}: the shot draws the flash frame`, flashes - before >= 1, true);
    scores.push(score(ram));
    run(380); // the duck falls (or flies off) and the dog shows it / laughs
  }
  return scores;
}
let s = shootDucks((b) => [b.x, b.y]);
eq("aimed at the duck: the 1st shot hits", s[0] > 0, true);
eq("aimed at the duck: the 2nd shot hits", s[1] > s[0], true);
eq("aimed at the duck: the 3rd shot hits", s[2] > s[1], true);

loadState(nes, gameA);
s = shootDucks((b) => [b.x < 128 ? 230 : 20, 40]); // the other side of the sky
eq("aimed at the sky: no shot counts", s.join(), "0,0,0");

// 2) the real window, hidden and muted, shooting the first duck with a pretend mouse
const { launch } = await import("../app/native.js");
{
  let con = null, flashShown = 0, flashDrawn = 0, aim = null, clicked = -1, presented = 0;
  // the 4:3 view trims 8 pixels each side: picture x = 8 + fx*240, y = 8 + fy*224
  // (the window can run a few frames per screen refresh when the PC is busy, so count the
  // frames ourselves instead of using the window's count: the same inputs land on the same frames)
  const mouse = () => {
    const f = presented;
    if (clicked < 0 && f > 420 && con) { aim = duckBox(con.ppu.oam); if (aim) clicked = f; }
    const p = aim || { x: -100, y: -100 };
    return { fx: (p.x - 8) / 240, fy: (p.y - 8) / 224, left: clicked >= 0 && f >= clicked && f < clicked + 2, right: false };
  };
  const home = mkdtempSync(join(tmpdir(), "sp0duck"));
  await launch({ path, title: "Duck Hunt", cart: true }, home, home, {
    hidden: true, mute: true, frames: 1200, zapper: true, mouse, buttons: () => menuButtons(presented),
    onStart: (n) => { con = n; },
    // (only around the shot: the menu and title screens are black too)
    onPresent: (shown, drawn) => {
      const f = presented++;
      if (clicked < 0 || f < clicked || f > clicked + 30) return;
      if (isDetectionLook(drawn)) flashDrawn++;
      if (isDetectionLook(shown)) flashShown++;
    },
  });
  eq("window: a duck showed up and got shot at", clicked > 0, true);
  eq("window: the hit counts", score(con.bus.ram) > 0, true);
  eq("window: the game drew its flash frame", flashDrawn >= 1, true);
  eq("window: the flash frame never reaches the screen", flashShown, 0);
  rmSync(home, { recursive: true, force: true });
}

console.log(fails ? `${fails} of ${checks} Duck Hunt checks FAILED` : `all ${checks} Duck Hunt checks passed`);
process.exitCode = fails ? 1 : 0;
