// Standard NES controller: 8 buttons read one bit at a time through a shift register.
// Bit order: A, B, Select, Start, Up, Down, Left, Right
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
