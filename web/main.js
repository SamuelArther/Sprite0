// The game window: runs the emulator, draws frames, plays sound, reads input.
import { NES } from "/src/nes.js";
import { makePalette } from "/src/palette.js";

const canvas = document.getElementById("screen");
const ctx = canvas.getContext("2d");
const image = ctx.createImageData(256, 240);
const pixels = new Uint32Array(image.data.buffer);
const palette = makePalette();
const msgEl = document.getElementById("msg");
let msgTimer = 0;
const say = (t) => { msgEl.textContent = t; msgEl.classList.add("show"); clearTimeout(msgTimer); msgTimer = setTimeout(() => msgEl.classList.remove("show"), 1800); };
const fatal = (t) => { const e = document.getElementById("err"); e.textContent = t; e.style.display = "flex"; canvas.style.display = "none"; };

// ---------- controls ----------
// keyboard: arrows, X = A, Z = B, Enter = Start, Right Shift = Select
const KEYS = { ArrowUp: "UP", ArrowDown: "DOWN", ArrowLeft: "LEFT", ArrowRight: "RIGHT", KeyX: "A", KeyZ: "B", Enter: "START", ShiftRight: "SELECT" };
const held = new Set();
// gamepads (Xbox layout): the NES's B/A sit left/right, so Xbox A = NES B, Xbox B = NES A
const PAD = [["B", 0], ["A", 1], ["B", 2], ["A", 3], ["SELECT", 8], ["START", 9], ["UP", 12], ["DOWN", 13], ["LEFT", 14], ["RIGHT", 15]];

// ---------- screen size: biggest whole-number scale that fits ----------
function fit() {
  const s = Math.max(1, Math.floor(Math.min(innerWidth / 256, innerHeight / 240)));
  canvas.style.width = 256 * s + "px"; canvas.style.height = 240 * s + "px";
}
addEventListener("resize", fit); fit();

async function main() {
  const info = await (await fetch("/info")).json();
  document.title = `${info.title} · HVC`;
  const rom = new Uint8Array(await (await fetch("/rom")).arrayBuffer());

  let nes;
  try { nes = new NES(rom); } catch (e) { return fatal(`${info.title}\n\n${e.message}`); }

  // battery saves
  if (nes.cart.battery) {
    const r = await fetch("/save");
    if (r.ok) { nes.mapper.prgRam.set(new Uint8Array(await r.arrayBuffer()).subarray(0, nes.mapper.prgRam.length)); say("save loaded"); }
  }
  let savedCopy = nes.cart.battery ? nes.mapper.prgRam.slice() : null;
  const saveNow = (beacon) => {
    if (!nes.cart.battery) return;
    const ram = nes.mapper.prgRam;
    if (savedCopy.every((v, i) => v === ram[i])) return;
    savedCopy = ram.slice();
    if (beacon) navigator.sendBeacon("/save", savedCopy);
    else fetch("/save", { method: "POST", body: savedCopy });
  };
  setInterval(() => saveNow(false), 2000);
  addEventListener("beforeunload", () => { saveNow(true); navigator.sendBeacon("/bye"); });

  // sound
  let audio = null, queued = 0;
  try {
    const ac = new AudioContext({ latencyHint: "interactive" });
    await ac.audioWorklet.addModule("/web/audio.js");
    audio = new AudioWorkletNode(ac, "hvc-audio", { outputChannelCount: [2] });
    audio.port.onmessage = (e) => { queued = e.data; };
    audio.connect(ac.destination);
    nes.apu.setSampleRate(ac.sampleRate);
    addEventListener("keydown", () => ac.resume(), { once: true });
  } catch { say("no sound"); }

  addEventListener("keydown", (e) => {
    if (KEYS[e.code]) { held.add(KEYS[e.code]); e.preventDefault(); }
    if (e.code === "Escape") { saveNow(true); navigator.sendBeacon("/bye"); window.close(); }
    if (e.code === "F2") { nes.reset(); say("reset"); e.preventDefault(); }
  });
  addEventListener("keyup", (e) => { if (KEYS[e.code]) held.delete(KEYS[e.code]); });

  const pad = nes.pads[0];
  function readInput() {
    const down = new Set(held);
    for (const gp of navigator.getGamepads()) {
      if (!gp) continue;
      for (const [btn, i] of PAD) if (gp.buttons[i]?.pressed) down.add(btn);
      const [x, y] = gp.axes;
      if (x < -0.5) down.add("LEFT"); if (x > 0.5) down.add("RIGHT");
      if (y < -0.5) down.add("UP"); if (y > 0.5) down.add("DOWN");
    }
    for (const b of ["A", "B", "SELECT", "START", "UP", "DOWN", "LEFT", "RIGHT"]) pad.set(b, down.has(b));
  }

  // ---------- main loop: exactly 60.0988 frames a second, like a real NTSC NES ----------
  const FRAME_MS = 1000 / 60.0988;
  let last = performance.now(), acc = 0;
  function runOne() {
    readInput();
    nes.runFrame();
    const s = nes.apu.takeSamples();
    if (audio && s.length) audio.port.postMessage(s, [s.buffer]);
  }
  function loop(now) {
    acc += Math.min(now - last, 100); last = now; // after a hitch, don't fast-forward forever
    try {
      while (acc >= FRAME_MS) { runOne(); acc -= FRAME_MS; }
      // keep the sound buffer between ~30ms and ~120ms by nudging the timing a tiny bit
      if (audio && queued < nes.apu.sampleRate * 0.03) acc += FRAME_MS / 4;
    } catch (e) {
      return fatal(`${info.title} hit a problem:\n\n${e.message}\n\n(the emulator stopped this game safely)`);
    }
    if (audio && queued > nes.apu.sampleRate * 0.12) acc -= FRAME_MS / 4;
    for (let i = 0; i < pixels.length; i++) pixels[i] = palette[nes.ppu.frame[i]];
    ctx.putImageData(image, 0, 0);
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
}
main().catch((e) => fatal(String(e)));
