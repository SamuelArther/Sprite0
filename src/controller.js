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

// The Zapper light gun (Duck Hunt, Hogan's Alley...). It plugs into port 2 and gives two bits:
//   bit 3: 0 = the light sensor sees light right now, 1 = it doesn't
//   bit 4: 1 = the trigger is pulled
// The sensor is a photodiode looking at one spot on the TV. A CRT only lights each spot for an
// instant as the beam sweeps past, and the sensor's circuit stays "on" for a while after that
// (nesdev wiki: about 20 scanlines). So the gun sees light only if the spot it's aimed at is
// bright AND the beam drew it within the last ~20 lines. Games use this: they flash the
// target white for one frame, and read the sensor as the beam goes past it.
const LIGHT_LINES = 20;
// which of the 512 colors (64 colors x 8 emphasis combos) are bright enough to trip the sensor
const BRIGHT = makePalette().map((c) => {
  const r = c & 0xff, g = (c >> 8) & 0xff, b = (c >> 16) & 0xff;
  return 0.299 * r + 0.587 * g + 0.114 * b >= 160 ? 1 : 0;
});
export class Zapper {
  // ppu: the PPU (we look at the pixels it's drawing)
  constructor(ppu) {
    this.ppu = ppu;
    this.x = -1; this.y = -1;  // where it's aimed, in NES pixels (-1 = off the screen)
    this.trigger = false;
  }
  aim(x, y) { this.x = x; this.y = y; }
  strobe() {} // the Zapper ignores the strobe line
  lightSeen() {
    const { x, y, ppu } = this;
    if (x < 0 || y < 0 || x > 255 || y > 239) return false;
    const line = ppu.scanline, since = line - y;
    // the beam has to have passed the spot during this frame, recently enough
    if (since < 0 || since >= LIGHT_LINES || (since === 0 && ppu.dot <= x)) return false;
    // the lens sees a small area, not one pixel: check a few pixels around the aim point
    for (let dy = -1; dy <= 1; dy++) {
      const yy = y + dy;
      if (yy < 0 || yy > 239 || yy > line) continue;
      for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx;
        if (xx >= 0 && xx < 256 && BRIGHT[ppu.frame[yy * 256 + xx]]) return true;
      }
    }
    return false;
  }
  read() { return (this.lightSeen() ? 0 : 0x08) | (this.trigger ? 0x10 : 0); }
}
