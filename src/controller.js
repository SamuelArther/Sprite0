// Standard NES controller: 8 buttons read one bit at a time through a shift register.
// Bit order: A, B, Select, Start, Up, Down, Left, Right
import { makePalette } from "./palette.js";

export const BUTTONS = { A: 0, B: 1, SELECT: 2, START: 3, UP: 4, DOWN: 5, LEFT: 6, RIGHT: 7 };

export class Controller {
  constructor() { this.buttons = 0; this.shift = 0; this.strobing = 0; }
  set(button, down) {
    const bit = 1 << BUTTONS[button];
    this.buttons = down ? this.buttons | bit : this.buttons & ~bit;
  }
  strobe(b) { this.strobing = b; if (b) this.shift = this.buttons; }
  read() {
    if (this.strobing) return this.buttons & 1; // while strobe is held, you always get A
    const v = this.shift & 1;
    this.shift = (this.shift >> 1) | 0x80; // after 8 reads it returns 1s, like the real pad
    return v;
  }
}

// The Zapper light gun (Duck Hunt, Hogan's Alley, Wild Gunman...). It plugs into port 2 and
// answers with two bits (nesdev wiki "Zapper"):
//   bit 3: 0 = the light sensor sees light right now, 1 = it doesn't
//   bit 4: 1 = the trigger is half-way pulled
// The sensor is a photodiode behind a lens, looking at a small spot of the TV. A CRT only lights
// each spot for an instant as the beam sweeps past, and the sensor's circuit stays "on" for a while
// after that (about 20 scanlines). So the gun sees light only if the spot it's aimed at is bright AND
// the beam drew it within the last ~20 lines. Games use this: when you pull the trigger they show a
// black frame with the targets as white boxes, and read the sensor as the beam goes past them.
// The trigger is a switch that closes half-way through the pull and opens again when the trigger
// bottoms out, so a pull shows up for a moment (about 1/10 s), not for as long as you hold it.
const LIGHT_LINES = 20;
const PULL_FRAMES = 6;
// how bright each of the 512 colors (64 colors x 8 emphasis combos) looks, 0-255
export const LUMA = makePalette().map((c) => {
  const r = c & 0xff, g = (c >> 8) & 0xff, b = (c >> 16) & 0xff;
  return Math.round(0.299 * r + 0.587 * g + 0.114 * b);
});
const BRIGHT = LUMA.map((l) => (l >= 160 ? 1 : 0)); // bright enough to trip the sensor
export class Zapper {
  // ppu: the PPU (we look at the pixels it's drawing)
  constructor(ppu) {
    this.ppu = ppu;
    this.x = -1; this.y = -1;  // where it's aimed, in NES pixels (-1 = off the screen)
    this.held = false;         // the trigger (mouse button) is being held
    this.pullFrame = -1e9;     // the frame it was pulled on
    this.lightReads = 0;       // how many times the game has read the gun (the app uses this)
  }
  aim(x, y) { this.x = x; this.y = y; }
  // the mouse button went down / is still down / came up
  setTrigger(down) {
    if (down && !this.held) this.pullFrame = this.ppu.frameCount;
    this.held = down;
  }
  get trigger() { return this.held && this.ppu.frameCount - this.pullFrame < PULL_FRAMES; }
  set trigger(down) { this.setTrigger(down); }
  strobe() {} // the Zapper ignores the strobe line
  lightSeen() {
    const { x, y, ppu } = this;
    if (x < 0 || y < 0 || x > 255 || y > 239) return false;
    const line = ppu.scanline, since = line - y;
    // the beam has to have passed the spot during this frame, recently enough
    if (since < 0 || since >= LIGHT_LINES || (since === 0 && ppu.dot <= x)) return false;
    // the lens sees a small area, not one pixel: a few pixels around the aim point, but only
    // ones the beam has already drawn this frame
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy > 239 || yy > line) continue;
      for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx;
        if (xx < 0 || xx > 255 || (yy === line && xx >= ppu.dot - 1)) continue;
        if (BRIGHT[ppu.frame[yy * 256 + xx]]) return true;
      }
    }
    return false;
  }
  read() { this.lightReads++; return (this.lightSeen() ? 0 : 0x08) | (this.trigger ? 0x10 : 0); }
}
