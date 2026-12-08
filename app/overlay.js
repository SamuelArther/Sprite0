// Tiny on-screen messages ("STATE SAVED"), drawn right into the picture like an old
// console menu would, so there's no extra UI layer. 5x7 pixel letters.
const FONT = {
  A: "01110 10001 10001 11111 10001 10001 10001", D: "11110 10001 10001 10001 10001 10001 11110",
  E: "11111 10000 10000 11110 10000 10000 11111", L: "10000 10000 10000 10000 10000 10000 11111",
  N: "10001 11001 10101 10011 10001 10001 10001", O: "01110 10001 10001 10001 10001 10001 01110",
  S: "01111 10000 10000 01110 00001 00001 11110", T: "11111 00100 00100 00100 00100 00100 00100",
  V: "10001 10001 10001 10001 10001 01010 00100", Y: "10001 10001 01010 00100 00100 00100 00100",
  R: "11110 10001 10001 11110 10100 10010 10001", I: "01110 00100 00100 00100 00100 00100 01110",
  " ": "00000 00000 00000 00000 00000 00000 00000",
};

export class Overlay {
  constructor() { this.text = ""; this.until = 0; }
  show(text, ms = 1500) { this.text = text; this.until = performance.now() + ms; }
  // draw into a 0xAARRGGBB buffer of width w (bottom-left, dark box, white letters)
  draw(pixels, w, h) {
    if (!this.text || performance.now() > this.until) return;
    const tw = this.text.length * 6 + 3, th = 11, x0 = 6, y0 = h - th - 6;
    for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) {
      const i = (y0 + y) * w + x0 + x;
      const c = pixels[i]; // darken what's behind
      pixels[i] = 0xff000000 | ((((c >> 16) & 0xff) >> 2) << 16) | ((((c >> 8) & 0xff) >> 2) << 8) | ((c & 0xff) >> 2);
    }
    [...this.text].forEach((ch, n) => {
      const rows = (FONT[ch] || FONT[" "]).split(" ");
      rows.forEach((row, ry) => [...row].forEach((bit, rx) => {
        if (bit === "1") pixels[(y0 + 2 + ry) * w + x0 + 2 + n * 6 + rx] = 0xffffffff;
      }));
    });
  }
}
