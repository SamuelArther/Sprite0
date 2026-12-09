// The Sprite0 game window. Built on Sprite0/win (app/win32.js): our own layer straight on top of
// Windows, no SDL, no browser. Goal: feel like a native PC port of the game.
import { join } from "path";
import { readFileSync, writeFileSync, existsSync, renameSync, mkdirSync } from "fs";
import { NES } from "../src/nes.js";
import { makePalette } from "../src/palette.js";
import { gzipSync, gunzipSync } from "zlib";
import { loadRomFile, loadBios } from "./rom.js";
import { saveState, loadState } from "../src/state.js";
import { Overlay } from "./overlay.js";
import { FlashHider } from "./flash.js";
import { Rewinder } from "./rewind.js";
import { readCart, updateCart } from "./cart.js";
import { decodePNG, iconPixels } from "./pngread.js";
import { createWindow, openAudio, readPads, waitVsync, sleep, VK, XI } from "./win32.js";

// Two ways to show the picture (F3 flips between them, --aspect picks at launch):
//  "4:3"    what a TV showed. NES pixels were a bit wider than tall on a TV (8:7 on an American
//           NES, about 1.39 on a European PAL one), so the picture comes out about 4:3.
//           Old TVs also cut off the edges, and games knew it: they did their messy work there
//           (SMB3's color glitches when scrolling, half-drawn tiles, sprites popping in), so we
//           cut the same edges a TV did.
//  "native" the raw 256x240 picture with square pixels, edges and all.
// (screenshots and the tests always use the raw pixels, never this)
const VIEWS = {
  "4:3": { crop: 8, pixelAspect: (nes) => nes.timing.pixelAspect },
  native: { crop: 0, pixelAspect: () => 1 },
};
export const ASPECTS = Object.keys(VIEWS);

// Which TV system a game was made for, when its header doesn't say: its name (No-Intro style
// "(Europe)", "(E)"...) or the game database info packed into a .sp0 cartridge
export function regionFromName(text = "") {
  if (/\((?:[^)]*\b)?(USA|Japan|World)\b/i.test(text)) return undefined; // made for NTSC too: use NTSC
  if (/\((?:[^)]*\b)?(Russia|Dendy)\b/i.test(text)) return "dendy";
  if (/\((?:[^)]*\b)?(Europe|PAL|Australia|Germany|France|Spain|Italy|Sweden|Netherlands|UK|E)\b[^)]*\)/i.test(text)) return "pal";
  if (/^(Europe|PAL|Australia)$/i.test(text.trim())) return "pal";
  return undefined;
}

// Light gun games: the Zapper goes in port 2 automatically for these (F7 plugs it in/out for anything else)
const ZAPPER_GAMES = /duck hunt|hogan'?s alley|wild gunman|gumshoe|gotcha|freedom force|operation wolf|baby boomer|mechanized attack|shooting range|laser invasion|to the earth|barker bill|chiller|the lone ranger|track & field ii|space shadow|crime busters|lethal weapon|day dreamin/i;

// keyboard: arrows, X = A, Z = B, Enter = Start, Right Shift = Select
const KEYMAP = [["UP", VK.UP], ["DOWN", VK.DOWN], ["LEFT", VK.LEFT], ["RIGHT", VK.RIGHT], ["A", VK.X], ["B", VK.Z], ["START", VK.ENTER], ["SELECT", VK.RSHIFT]];
// Xbox controller: the NES's B/A sit left/right, so Xbox A/X = NES B and Xbox B/Y = NES A
const PADMAP = [["B", XI.A], ["A", XI.B], ["B", XI.X], ["A", XI.Y], ["START", XI.START], ["SELECT", XI.BACK], ["UP", XI.UP], ["DOWN", XI.DOWN], ["LEFT", XI.LEFT], ["RIGHT", XI.RIGHT]];
const BUTTONS = ["A", "B", "SELECT", "START", "UP", "DOWN", "LEFT", "RIGHT"];

// Where a game's battery save and quick state live:
// .sp0 cartridges keep them inside the cart; plain ROMs use files in ~/.sprite0.
function storage(game, home) {
  const name = game.title.replace(/[<>:"/\\|?*]/g, "_");
  const loose = { save: join(home, "saves", name + ".sav"), state: join(home, "states", name + ".state") };
  const readLoose = (k) => (existsSync(loose[k]) ? new Uint8Array(readFileSync(loose[k])) : null);
  if (!game.cart) {
    return {
      rom: loadRomFile(game.path),
      read: readLoose,
      write(k, bytes) {
        mkdirSync(join(loose[k], ".."), { recursive: true });
        writeFileSync(loose[k] + ".tmp", bytes); renameSync(loose[k] + ".tmp", loose[k]); // a crash mid-write can't wipe the old one
      },
    };
  }
  const { meta, files } = readCart(game.path);
  const inCart = { save: "save.sav", state: "quick.state" };
  return {
    rom: files[meta.rom?.file || "game.nes"],
    meta,
    cover: files["cover.png"],
    // saves made before the game was packed into a .sp0 still count
    read: (k) => files[inCart[k]] || readLoose(k),
    write(k, bytes) { files[inCart[k]] = bytes; updateCart(game.path, { [inCart[k]]: bytes }); },
  };
}

export function launch(game, home, root, opts = {}) {
  const store = storage(game, home);
  // throws a clear message for unsupported games (disk games without your BIOS dump get a note
  // and Sprite0's own BIOS)
  const regionHint = regionFromName(store.meta?.region || "") || regionFromName(game.path);
  const nes = new NES(store.rom, { bios: loadBios(home, store.rom), region: opts.region, regionHint });
  const NES_FPS = nes.timing.fps; // 60.1 for NTSC, 50.0 for PAL and Dendy
  if (opts.onStart) opts.onStart(nes); // (tests peek at the running console)
  // Zapper light gun: aim with the mouse, left click = trigger, right click = shoot away from the
  // screen (how you reload in some games)
  let zapper = opts.zapper || ZAPPER_GAMES.test(game.title) || ZAPPER_GAMES.test(game.path) ? nes.plugZapper(true) : null;
  const fds = nes.mapper.isFDS ? nes.mapper : null;

  // battery save. disk games save onto the disk itself, so their "save" is the whole disk
  const sav = (nes.cart.battery || fds) && store.read("save");
  if (sav && fds) fds.importDisk(sav);
  else if (sav) nes.mapper.prgRam.set(sav.subarray(0, nes.mapper.prgRam.length));
  let lastSave = nes.mapper.prgRam.slice();
  const save = () => {
    if (fds) {
      if (fds.diskDirty) { fds.diskDirty = false; store.write("save", fds.exportDisk()); }
      return;
    }
    if (!nes.cart.battery) return;
    const ram = nes.mapper.prgRam;
    if (lastSave.every((v, i) => v === ram[i])) return;
    lastSave = ram.slice();
    store.write("save", lastSave);
  };
  // disk games: F6 flips the disk (ejects it, then puts in the next side a second later,
  // like you'd do by hand). most games ask "PLEASE SET SIDE B" when it's time
  let insertIn = 0, nextSide = 0;
  const flipDisk = () => {
    if (!fds || insertIn) return;
    nextSide = (fds.side + 1) % fds.sideCount;
    fds.eject(); insertIn = 60;
    overlay.show("DISK EJECTED");
  };
  const diskTick = () => {
    if (insertIn && --insertIn === 0) {
      fds.insert(nextSide);
      overlay.show(`DISK ${(nextSide >> 1) + 1} SIDE ${nextSide & 1 ? "B" : "A"}`);
    }
  };

  // save states: F5 saves, F9 loads (one quick slot per game, like a PC game's quicksave)
  const overlay = new Overlay();
  const quickSave = () => { store.write("state", gzipSync(saveState(nes))); overlay.show("STATE SAVED"); };
  const quickLoad = () => {
    const st = store.read("state");
    if (!st) return overlay.show("NO STATE YET");
    try { loadState(nes, gunzipSync(st)); shown.set(nes.ppu.frame); overlay.show("STATE LOADED"); }
    catch { overlay.show("STATE ERROR"); }
  };

  // palette as Windows wants it (0xAARRGGBB)
  const palette = makePalette().map((c) => 0xff000000 | ((c & 0xff) << 16) | (c & 0xff00) | ((c >> 16) & 0xff));
  let aspect = VIEWS[opts.aspect] ? opts.aspect : "4:3";
  const view = () => {
    const v = VIEWS[aspect], w = 256 - 2 * v.crop, h = 240 - 2 * v.crop;
    return { crop: v.crop, w, h, shape: (w * v.pixelAspect(nes)) / h };
  };
  let pixels = null;

  const start = view();
  const win = createWindow(game.title, Math.round(start.h * 3 * start.shape), start.h * 3, { hidden: opts.hidden });
  if (store.cover) {
    // the box art becomes the window/taskbar icon, like an installed game
    try { const img = decodePNG(store.cover); win.setIcon(iconPixels(img, 256), 256, true); win.setIcon(iconPixels(img, 32), 32, false); } catch {}
  }
  win.onKey = (vk) => {
    if (vk === VK.ESC) win.open = false;
    else if (vk === VK.F2) nes.reset();
    else if (vk === VK.F3) {
      aspect = aspect === "4:3" ? "native" : "4:3";
      overlay.show(aspect === "4:3" ? "TV 4:3" : "SQUARE PIXELS");
      if (opts.onAspect) opts.onAspect(aspect); // remembered for next time
    }
    else if (vk === 0x74 /* F5 */) quickSave();
    else if (vk === 0x78 /* F9 */) quickLoad();
    else if (vk === 0x75 /* F6 */) flipDisk();
    else if (vk === 0x76 /* F7 */) {
      zapper = zapper ? (nes.plugZapper(false), null) : nes.plugZapper(true);
      overlay.show(zapper ? "ZAPPER IN PORT 2" : "CONTROLLER IN PORT 2");
    }
    else if (vk === VK.F11 || (vk === VK.ENTER && win.keyDown(0x12 /* alt */))) win.toggleFullscreen();
  };
  const draw = () => {
    const f = shown, v = view();
    if (!pixels || pixels.length !== v.w * v.h) pixels = new Uint32Array(v.w * v.h);
    let o = 0;
    for (let y = v.crop; y < 240 - v.crop; y++) {
      const row = y * 256;
      for (let x = v.crop; x < 256 - v.crop; x++) pixels[o++] = palette[f[row + x]];
    }
    overlay.draw(pixels, v.w, v.h);
    win.draw(pixels, v.w, v.h, v.shape);
  };

  // sound: 48kHz. we keep ~60ms queued, nudging the sample rate a hair to stay there
  const audio = openAudio(48000);
  if (audio) nes.apu.setSampleRate(audio.rate);
  const target = audio ? audio.rate * 0.06 : 0;
  if (audio) audio.write(new Float32Array(Math.round(target))); // a little silence up front so it never starts dry

  const readInput = () => {
    const p = nes.pads[0];
    const down = new Set();
    if (win.focused()) {
      for (const [b, vk] of KEYMAP) if (win.keyDown(vk)) down.add(b);
      for (const pad of readPads()) {
        for (const [b, bit] of PADMAP) if (pad.buttons & bit) down.add(b);
        if (pad.lx < -16000) down.add("LEFT"); if (pad.lx > 16000) down.add("RIGHT");
        if (pad.ly > 16000) down.add("UP"); if (pad.ly < -16000) down.add("DOWN");
      }
    }
    // (opts.buttons lets the headless tests press buttons without touching the real keyboard)
    if (opts.buttons) for (const b of opts.buttons(stats.frames)) down.add(b);
    // a real d-pad can't press opposite directions at once; some games break if you do
    if (down.has("LEFT") && down.has("RIGHT")) { down.delete("LEFT"); down.delete("RIGHT"); }
    if (down.has("UP") && down.has("DOWN")) { down.delete("UP"); down.delete("DOWN"); }
    for (const b of BUTTONS) p.set(b, down.has(b));
    pulledNow = false;
    if (zapper) {
      // (opts.mouse lets the headless tests aim and shoot without touching the real mouse)
      const m = opts.mouse ? opts.mouse(stats.frames) : win.mouse(), v = view();
      const on = m.fx >= 0 && m.fx < 1 && m.fy >= 0 && m.fy < 1;
      if (m.right || !on) zapper.aim(-1, -1); // pointing away from the TV
      else zapper.aim(Math.floor(v.crop + m.fx * v.w), Math.floor(v.crop + m.fy * v.h));
      const down = m.left || m.right;
      pulledNow = down && !zapper.held;
      zapper.setTrigger(down);
    }
  };
  let pulledNow = false;

  // rewind: hold Backspace to go back in time (up to 10 seconds)
  const rewinder = new Rewinder(nes);
  // the picture the window shows. normally the frame the game just drew, but while a light gun
  // game is showing its black-and-white "where's the gun pointed" frames, the last normal one
  const shown = new Uint16Array(256 * 240);
  const hider = new FlashHider();
  hider.enabled = opts.zapperFlashes !== "show";

  // sound = false while fast-forwarding (only one frame of sound per screen refresh gets played)
  const runFrame = (sound = true) => {
    readInput();
    if (fds) diskTick();
    const readsBefore = zapper ? zapper.lightReads : 0;
    nes.runFrame();
    rewinder.record();
    const show = !zapper || hider.show(nes.ppu.frame, { pulled: pulledNow, gunRead: zapper.lightReads > readsBefore });
    if (show) shown.set(nes.ppu.frame);
    else stats.hidden++;
    if (opts.onPresent) opts.onPresent(shown, nes.ppu.frame);
    const s = nes.apu.takeSamples();
    // fast-forward: only add sound when the queue is running low, so it never piles up
    if (audio && (sound || audio.queued() < target)) {
      if (opts.mute) s.fill(0);
      audio.write(s);
      const err = Math.max(-1, Math.min(1, (target - audio.queued()) / target));
      nes.apu.nudgeRate(1 + err * 0.005);
    }
  };

  // ---------- timing ----------
  // On a 60Hz screen: exactly one game frame per screen refresh (perfectly smooth, the
  // tiny 60 vs 60.0988 difference is soaked up by the sound nudge).
  // On anything else (like a 165Hz laptop screen): run frames on the real NES clock and
  // show each one on the next refresh.
  let vsyncMs = 1000 / 60, lastVsync = performance.now();
  let clockStart = performance.now(), framesByClock = 0;
  const stats = { frames: 0, shown: 0, hidden: 0, gaps: [], queue: [] };
  let running = true;
  const saveTimer = setInterval(save, 2000);

  return new Promise((resolve) => {
    const stop = () => {
      if (!running) return;
      running = false; clearInterval(saveTimer); save();
      if (audio) audio.close();
      win.close();
      resolve(stats);
    };
    const loop = () => {
      if (!running) return;
      if (!win.pump()) return stop();
      try {
        const locked = Math.abs(vsyncMs - 1000 / NES_FPS) < 0.4;
        let ran = 0;
        // (opts.held lets the headless tests "hold" Backspace/Tab without touching the real keyboard)
        const held = (vk) => (opts.held ? opts.held(vk, stats.frames) : win.keyDown(vk));
        if (held(0x08 /* Backspace */)) {
          // rewinding: step back one snapshot per refresh, quiet (a bit of silence keeps the sound flowing)
          if (rewinder.back()) { shown.set(nes.ppu.frame); overlay.show("REWIND", 200); draw(); stats.shown++; stats.rewound = (stats.rewound || 0) + 1; }
          else overlay.show("END OF REWIND", 200);
          if (audio) audio.write(new Float32Array(Math.round(audio.rate / NES_FPS)));
          nes.apu.takeSamples(); clockStart = performance.now(); framesByClock = 0;
        } else if (held(0x09 /* Tab */)) {
          // fast-forward: up to 4 frames per refresh (as many as fit in ~12ms, so the window stays
          // smooth on slower PCs), and only the last one's sound gets played.
          // (opts.fastForwardMs: the tests give it all the time it wants, so a busy PC can't change the count)
          const t0 = performance.now(), budget = opts.fastForwardMs ?? 12;
          do { runFrame(false); ran++; } while (ran < 4 && performance.now() - t0 < budget);
          overlay.show("FAST FORWARD", 200); clockStart = performance.now(); framesByClock = 0;
        } else if (locked) { runFrame(); ran = 1; clockStart = performance.now(); framesByClock = 0; }
        else {
          const due = Math.floor(((performance.now() - clockStart) / 1000) * NES_FPS);
          if (due - framesByClock > 3) framesByClock = due - 1; // fell way behind (window dragged): don't fast-forward
          while (framesByClock < due) { runFrame(); framesByClock++; ran++; }
        }
        if (ran) { draw(); stats.shown++; }
        stats.frames += ran;
        if (opts.frames && audio && ran) stats.queue.push(audio.queued());
      } catch (e) {
        console.log(`\n${game.title} hit a problem and was stopped safely:\n  ${e.message}`);
        return stop();
      }
      if (opts.frames && stats.frames >= opts.frames) return stop();
      waitVsync();
      const now = performance.now(), gap = now - lastVsync; lastVsync = now;
      if (gap < 1) sleep(2); // minimized: there's no refresh to wait for
      else { vsyncMs = vsyncMs * 0.95 + Math.min(gap, 50) * 0.05; if (opts.frames) stats.gaps.push(gap); }
      setImmediate(loop);
    };
    loop();
  });
}
