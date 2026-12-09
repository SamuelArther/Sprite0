// Light gun games, end to end. A homemade "Duck Hunt" (built right here with a tiny assembler)
// does what the real light gun games do: when the trigger is pulled it shows one frame that's
// all black except a white target box, and polls the Zapper's light sensor all through that
// frame, counting a hit if the sensor ever sees light. Then:
//   1. the emulated Zapper: aimed at the box = hit, aimed at black = miss, off the TV = miss,
//      and holding the trigger down doesn't keep firing (the real trigger switch only blips)
//   2. the real game window (hidden, muted), shooting with a pretend mouse: the hit still
//      registers, and the window never shows the black flash frame
//   3. rewind: going back and replaying gives exactly the same pictures AND sound
//   4. fast-forward: runs 4x and doesn't let the sound pile up
// run: node test/lightgun.js
import { NES } from "../src/nes.js";
import { nrom } from "./lib/asm6502.js";
import { isDetectionLook } from "../app/flash.js";
import { Rewinder } from "../app/rewind.js";
import { mkdtempSync, writeFileSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

let fails = 0, checks = 0;
const eq = (what, got, want) => { checks++; if (got !== want) { fails++; console.log(`FAIL ${what}: got ${got}, want ${want}`); } };

// RAM: $10 = hits, $11 = "this frame is a detection frame", $12 = trigger last frame, $13 = flash frames left, $14 = shots
const HITS = 0x10, SHOTS = 0x14;
const chr = new Uint8Array(8192); chr.fill(0xff, 16, 24); // tile 1 = solid color 1
const code = [
  "reset:", ["SEI"], ["CLD"], ["LDX#", 0xff], ["TXS"],
  ["LDA#", 0], ["STA", 0x2000], ["STA", 0x2001],
  "w1:", ["BIT", 0x2002], ["BPL", "w1"], "w2:", ["BIT", 0x2002], ["BPL", "w2"],
  // clear nametable 0 (and its attributes), then put a 2x2-tile box at rows 14-15, columns 16-17
  ["LDA#", 0x20], ["STA", 0x2006], ["LDA#", 0], ["STA", 0x2006], ["LDX#", 0], ["LDY#", 4],
  "fill:", ["STA", 0x2007], ["INX"], ["BNE", "fill"], ["DEY"], ["BNE", "fill"],
  ["LDA#", 0x21], ["STA", 0x2006], ["LDA#", 0xd0], ["STA", 0x2006], ["LDA#", 1], ["STA", 0x2007], ["STA", 0x2007],
  ["LDA#", 0x21], ["STA", 0x2006], ["LDA#", 0xf0], ["STA", 0x2006], ["LDA#", 1], ["STA", 0x2007], ["STA", 0x2007],
  ["LDA#", 0], ["STA", HITS], ["STA", 0x11], ["STA", 0x12], ["STA", 0x13], ["STA", SHOTS],
  ["STA", 0x2006], ["STA", 0x2006], ["STA", 0x2005], ["STA", 0x2005],
  ["LDA#", 0x80], ["STA", 0x2000], ["LDA#", 0x0a], ["STA", 0x2001],
  "main:", ["LDA", 0x11], ["BEQ", "main"],
  ["LDA", 0x4017], ["AND#", 0x08], ["BNE", "main"], // bit 3 = 0: light!
  ["INC", HITS], ["JMP", "main"],
  "nmi:", ["PHA"],
  ["LDA", 0x4017], ["AND#", 0x10], ["TAY"], ["BEQ", "nopull"],
  ["LDA", 0x12], ["BNE", "nopull"], ["LDA#", 1], ["STA", 0x13], ["INC", SHOTS],
  "nopull:", ["STY", 0x12],
  ["LDA#", 0x3f], ["STA", 0x2006], ["LDA#", 0], ["STA", 0x2006],
  ["LDA", 0x13], ["BEQ", "normal"],
  ["DEC", 0x13], ["LDA#", 0x0f], ["STA", 0x2007], ["LDA#", 0x30], ["STA", 0x2007], ["LDA#", 1], ["STA", 0x11], ["JMP", "done"],
  "normal:", ["LDA#", 0x21], ["STA", 0x2007], ["STA", 0x2007], ["LDA#", 0], ["STA", 0x11], // sky blue, box hidden
  "done:", ["LDA#", 0], ["STA", 0x2006], ["STA", 0x2006], ["STA", 0x2005], ["STA", 0x2005],
  ["PLA"], ["RTI"],
];
const rom = nrom(code, { chr });

// 1) the Zapper against the game, straight on the emulated console
function shoot(x, y, holdFrames = 2) {
  const nes = new NES(rom), z = nes.plugZapper(true);
  z.aim(x, y);
  for (let f = 0; f < 30; f++) nes.runFrame();
  for (let f = 0; f < 30; f++) { z.setTrigger(f < holdFrames); nes.runFrame(); }
  return { hits: nes.bus.ram[HITS], shots: nes.bus.ram[SHOTS] };
}
let r = shoot(132, 116);
eq("aimed at the target: the shot happens", r.shots, 1);
eq("aimed at the target: a hit", r.hits > 0, true);
eq("aimed at the edge of the target: a hit", shoot(129, 113).hits > 0, true);
eq("aimed at the black: no hit", shoot(40, 40).hits, 0);
eq("aimed just below the target: no hit", shoot(132, 150).hits, 0);
eq("aimed off the TV: no hit", shoot(-1, -1).hits, 0);
r = shoot(132, 116, 30);
eq("holding the trigger fires once", r.shots, 1);
eq("the detection frame looks like one", (() => {
  const nes = new NES(rom), z = nes.plugZapper(true); let seen = false;
  for (let f = 0; f < 30; f++) nes.runFrame();
  z.setTrigger(true);
  for (let f = 0; f < 4; f++) { nes.runFrame(); if (isDetectionLook(nes.ppu.frame)) seen = true; }
  return seen;
})(), true);
eq("a normal frame doesn't", (() => { const nes = new NES(rom); for (let f = 0; f < 30; f++) nes.runFrame(); return isDetectionLook(nes.ppu.frame); })(), false);

// 2) the real window (hidden, muted): shoot the target with a pretend mouse
const { launch } = await import("../app/native.js");
const home = mkdtempSync(join(tmpdir(), "sp0zap"));
const romPath = join(home, "Duck Test.nes"); writeFileSync(romPath, rom);
async function play(flashes) {
  let nes, flashShown = 0, flashDrawn = 0;
  // the 4:3 view trims 8 pixels each side: picture x = 8 + fx*240, y = 8 + fy*224. aim at (132,116)
  const mouse = (f) => ({ fx: (132 - 8) / 240, fy: (116 - 8) / 224, left: f >= 40 && f < 43, right: false });
  const st = await launch({ path: romPath, title: "Duck Test" }, home, home, {
    hidden: true, mute: true, frames: 80, zapper: true, mouse, zapperFlashes: flashes,
    onStart: (n) => { nes = n; },
    onPresent: (shown, drawn) => { if (isDetectionLook(drawn)) flashDrawn++; if (isDetectionLook(shown)) flashShown++; },
  });
  return { hits: nes.bus.ram[HITS], shots: nes.bus.ram[SHOTS], flashShown, flashDrawn, hidden: st.hidden };
}
r = await play("hide");
eq("window: the click fires", r.shots, 1);
eq("window: the hit registers", r.hits > 0, true);
eq("window: the game drew its flash frame", r.flashDrawn >= 1, true);
eq("window: the flash frame never reaches the screen", r.flashShown, 0);
r = await play("show");
eq("--zapper-flashes show: the flash is shown", r.flashShown >= 1, true);

// 3) rewind: back 1 second, replay, and everything matches the first time, sound included
{
  const nes = new NES(new Uint8Array(rom)), rw = new Rewinder(nes);
  const frames = [], sounds = [];
  for (let f = 0; f < 120; f++) {
    nes.runFrame(); rw.record();
    frames.push(nes.ppu.frame.slice()); sounds.push(nes.apu.takeSamples().slice());
  }
  // snapshots were taken after every 2nd frame (frames 1, 3, 5... counting from 0): going back 30
  // lands at the end of frame 61, so the replay starts with frame 62
  for (let i = 0; i < 30; i++) rw.back();
  let same = true, sameSound = true;
  for (let f = 62; f < 120; f++) {
    nes.runFrame(); const s = nes.apu.takeSamples();
    if (!nes.ppu.frame.every((v, i) => v === frames[f][i])) same = false;
    if (s.length !== sounds[f].length || !s.every((v, i) => v === sounds[f][i])) sameSound = false;
  }
  eq("rewind + replay: same pictures", same, true);
  eq("rewind + replay: same sound", sameSound, true);
}
// 4) fast-forward (hold Tab) in the real window: up to 4x speed, and the sound queue doesn't pile up
{
  const st = await launch({ path: romPath, title: "Duck Test" }, home, home, {
    hidden: true, mute: true, frames: 240, held: (vk, f) => vk === 0x09 && f >= 20 && f < 220,
    fastForwardMs: Infinity, // (4 frames every refresh, however fast this PC is right now)
  });
  // 200 of the 240 frames are fast-forwarded: several frames per screen refresh
  eq(`fast-forward: more than one frame per screen refresh (${st.shown} refreshes for 240 frames)`, st.shown < 220, true);
  const worst = Math.max(...st.queue);
  eq("fast-forward: sound queue stays small (< 0.15s)", worst < 48000 * 0.15, true);
}
rmSync(home, { recursive: true, force: true });
console.log(fails ? `${fails} of ${checks} light gun checks FAILED` : `all ${checks} light gun checks passed`);
process.exitCode = fails ? 1 : 0;
