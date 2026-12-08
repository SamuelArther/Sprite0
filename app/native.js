// The HVC game window: a real native window (no browser), using SDL2.
// SDL handles the window, sound card and controllers; HVC does all the emulation.
// SDL2.dll lives in vendor/ (zlib license), loaded through koffi (calls C libraries from node).
import koffi from "koffi";
import { join } from "path";
import { readFileSync, writeFileSync, existsSync, renameSync, mkdirSync } from "fs";
import { NES } from "../src/nes.js";
import { makePalette } from "../src/palette.js";
import { loadRomFile } from "./rom.js";

function loadSDL(root) {
  const lib = koffi.load(join(root, "vendor", "SDL2.dll"));
  const AudioSpec = koffi.struct("SDL_AudioSpec", {
    freq: "int", format: "uint16", channels: "uint8", silence: "uint8",
    samples: "uint16", padding: "uint16", size: "uint32", callback: "void *", userdata: "void *",
  });
  const f = (sig) => lib.func(sig);
  return {
    AudioSpec,
    Init: f("int SDL_Init(uint32 flags)"),
    Quit: f("void SDL_Quit()"),
    GetError: f("const char *SDL_GetError()"),
    SetHint: f("int SDL_SetHint(const char *name, const char *value)"),
    CreateWindow: f("void *SDL_CreateWindow(const char *title, int x, int y, int w, int h, uint32 flags)"),
    SetWindowTitle: f("void SDL_SetWindowTitle(void *win, const char *title)"),
    SetWindowFullscreen: f("int SDL_SetWindowFullscreen(void *win, uint32 flags)"),
    DestroyWindow: f("void SDL_DestroyWindow(void *win)"),
    CreateRenderer: f("void *SDL_CreateRenderer(void *win, int index, uint32 flags)"),
    RenderSetLogicalSize: f("int SDL_RenderSetLogicalSize(void *r, int w, int h)"),
    RenderSetIntegerScale: f("int SDL_RenderSetIntegerScale(void *r, int on)"),
    CreateTexture: f("void *SDL_CreateTexture(void *r, uint32 format, int access, int w, int h)"),
    UpdateTexture: f("int SDL_UpdateTexture(void *tex, void *rect, void *pixels, int pitch)"),
    SetRenderDrawColor: f("int SDL_SetRenderDrawColor(void *r, uint8 cr, uint8 cg, uint8 cb, uint8 ca)"),
    RenderClear: f("int SDL_RenderClear(void *r)"),
    RenderCopy: f("int SDL_RenderCopy(void *r, void *tex, void *src, void *dst)"),
    RenderPresent: f("void SDL_RenderPresent(void *r)"),
    PollEvent: f("int SDL_PollEvent(void *ev)"),
    GetKeyboardState: f("void *SDL_GetKeyboardState(int *numkeys)"),
    Delay: f("void SDL_Delay(uint32 ms)"),
    OpenAudioDevice: f("uint32 SDL_OpenAudioDevice(const char *dev, int capture, const SDL_AudioSpec *want, _Out_ SDL_AudioSpec *have, int changes)"),
    PauseAudioDevice: f("void SDL_PauseAudioDevice(uint32 dev, int pause)"),
    QueueAudio: f("int SDL_QueueAudio(uint32 dev, void *data, uint32 len)"),
    GetQueuedAudioSize: f("uint32 SDL_GetQueuedAudioSize(uint32 dev)"),
    CloseAudioDevice: f("void SDL_CloseAudioDevice(uint32 dev)"),
    NumJoysticks: f("int SDL_NumJoysticks()"),
    IsGameController: f("int SDL_IsGameController(int i)"),
    GameControllerOpen: f("void *SDL_GameControllerOpen(int i)"),
    GameControllerGetButton: f("uint8 SDL_GameControllerGetButton(void *gc, int button)"),
    GameControllerGetAxis: f("int16 SDL_GameControllerGetAxis(void *gc, int axis)"),
  };
}

// SDL constants
const INIT = 0x20 /* video */ | 0x10 /* audio */ | 0x2000 /* controllers */ | 0x4000 /* events */;
const CENTERED = 0x2fff0000, RESIZABLE = 0x20, ALLOW_HIGHDPI = 0x2000;
const ABGR8888 = 0x16762004, STREAMING = 1, AUDIO_F32 = 0x8120;
const EV_QUIT = 0x100, EV_KEYDOWN = 0x300, EV_PAD_ADDED = 0x653;
const SC = { X: 27, Z: 29, ENTER: 40, ESC: 41, F2: 59, F11: 68, RIGHT: 79, LEFT: 80, DOWN: 81, UP: 82, RSHIFT: 229 };
// keyboard: arrows, X = A, Z = B, Enter = Start, Right Shift = Select
const KEYMAP = [["UP", SC.UP], ["DOWN", SC.DOWN], ["LEFT", SC.LEFT], ["RIGHT", SC.RIGHT], ["A", SC.X], ["B", SC.Z], ["START", SC.ENTER], ["SELECT", SC.RSHIFT]];
// controller (Xbox layout): the NES's B/A sit left/right, so Xbox A = NES B, Xbox B = NES A
const PADMAP = [["B", 0], ["A", 1], ["B", 2], ["A", 3], ["SELECT", 4], ["START", 6], ["UP", 11], ["DOWN", 12], ["LEFT", 13], ["RIGHT", 14]];

export function launch(game, home, root) {
  const sdl = loadSDL(root);
  const rom = loadRomFile(game.path);
  const nes = new NES(rom); // throws a clear message for unsupported games

  // battery saves: write to a temp file then swap it in, so a crash mid-save can't wipe the old one
  const saveDir = join(home, "saves");
  mkdirSync(saveDir, { recursive: true });
  const saveFile = join(saveDir, game.title.replace(/[<>:"/\\|?*]/g, "_") + ".sav");
  if (nes.cart.battery && existsSync(saveFile)) nes.mapper.prgRam.set(readFileSync(saveFile).subarray(0, nes.mapper.prgRam.length));
  let lastSave = nes.mapper.prgRam.slice();
  const save = () => {
    if (!nes.cart.battery) return;
    const ram = nes.mapper.prgRam;
    if (lastSave.every((v, i) => v === ram[i])) return;
    lastSave = ram.slice();
    writeFileSync(saveFile + ".tmp", lastSave); renameSync(saveFile + ".tmp", saveFile);
  };

  if (sdl.Init(INIT) !== 0) throw new Error("SDL couldn't start: " + sdl.GetError());
  sdl.SetHint("SDL_RENDER_SCALE_QUALITY", "0"); // sharp pixels
  sdl.SetHint("SDL_WINDOWS_DPI_AWARENESS", "permonitorv2");
  const win = sdl.CreateWindow(`${game.title} · HVC`, CENTERED, CENTERED, 256 * 3, 240 * 3, RESIZABLE | ALLOW_HIGHDPI);
  if (!win) throw new Error("couldn't open a window: " + sdl.GetError());
  const ren = sdl.CreateRenderer(win, -1, 0x2 /* accelerated */);
  sdl.RenderSetLogicalSize(ren, 256, 240);
  sdl.RenderSetIntegerScale(ren, 1);
  const tex = sdl.CreateTexture(ren, ABGR8888, STREAMING, 256, 240);

  // sound: 48kHz mono float. the sound card's pace is what keeps the game at exactly NES speed
  const have = {};
  const dev = sdl.OpenAudioDevice(null, 0, { freq: 48000, format: AUDIO_F32, channels: 1, silence: 0, samples: 512, padding: 0, size: 0, callback: null, userdata: null }, have, 0);
  if (dev) { nes.apu.setSampleRate(have.freq); sdl.PauseAudioDevice(dev, 0); }
  const bytesPerFrame = dev ? (have.freq / 60.0988) * 4 : 0;

  const palette = makePalette();
  const pixels = new Uint32Array(256 * 240);
  const event = Buffer.alloc(64);
  let pads = [];
  const findPads = () => { pads = []; for (let i = 0; i < sdl.NumJoysticks(); i++) if (sdl.IsGameController(i)) pads.push(sdl.GameControllerOpen(i)); };
  findPads();

  let fullscreen = false;
  let running = true;
  const t0 = performance.now(); let framesRun = 0;
  const saveTimer = setInterval(save, 2000);

  return new Promise((resolve) => {
    const stop = () => {
      running = false; clearInterval(saveTimer); save();
      if (dev) sdl.CloseAudioDevice(dev);
      sdl.DestroyWindow(win); sdl.Quit();
      resolve();
    };
    const tick = () => {
      if (!running) return;
      while (sdl.PollEvent(event)) {
        const type = event.readUInt32LE(0);
        if (type === EV_QUIT) return stop();
        if (type === EV_PAD_ADDED) findPads();
        if (type === EV_KEYDOWN && !event[13]) { // ignore key repeat
          const sc = event.readInt32LE(16);
          if (sc === SC.ESC) return stop();
          if (sc === SC.F2) nes.reset();
          if (sc === SC.F11) { fullscreen = !fullscreen; sdl.SetWindowFullscreen(win, fullscreen ? 0x1001 : 0); }
        }
      }
      const kb = koffi.decode(sdl.GetKeyboardState(null), koffi.array("uint8", 512));
      const p = nes.pads[0];
      for (const [b, sc] of KEYMAP) p.set(b, !!kb[sc]);
      for (const gc of pads) {
        for (const [b, i] of PADMAP) if (sdl.GameControllerGetButton(gc, i)) p.set(b, true);
        const x = sdl.GameControllerGetAxis(gc, 0), y = sdl.GameControllerGetAxis(gc, 1);
        if (x < -16000) p.set("LEFT", true); if (x > 16000) p.set("RIGHT", true);
        if (y < -16000) p.set("UP", true); if (y > 16000) p.set("DOWN", true);
      }

      // run frames until ~3 frames of sound are queued (or by the clock if there's no sound card)
      let ran = 0;
      try {
        if (dev) {
          while (sdl.GetQueuedAudioSize(dev) < bytesPerFrame * 3 && ran < 4) {
            nes.runFrame(); ran++;
            const s = nes.apu.takeSamples();
            sdl.QueueAudio(dev, s, s.byteLength);
          }
        } else {
          const due = Math.floor(((performance.now() - t0) / 1000) * 60.0988);
          while (framesRun < due && ran < 4) { nes.runFrame(); nes.apu.takeSamples(); framesRun++; ran++; }
        }
      } catch (e) {
        console.log(`\n${game.title} hit a problem and was stopped safely:\n  ${e.message}`);
        return stop();
      }
      if (ran) {
        const f = nes.ppu.frame;
        for (let i = 0; i < pixels.length; i++) pixels[i] = palette[f[i]];
        sdl.UpdateTexture(tex, null, pixels, 256 * 4);
        sdl.SetRenderDrawColor(ren, 0, 0, 0, 255);
        sdl.RenderClear(ren);
        sdl.RenderCopy(ren, tex, null, null);
        sdl.RenderPresent(ren);
      } else sdl.Delay(1);
      setImmediate(tick);
    };
    tick();
  });
}
