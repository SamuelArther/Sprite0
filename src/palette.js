// NES colors. The NES doesn't output RGB at all, it outputs an analog NTSC
// signal. So instead of copying someone's color table, we generate the colors
// the way a TV would decode them.
//
// Each color is a square wave: 12 "phases" per color cycle, sitting at a
// high or low voltage. The hue (0-15) decides WHEN in the cycle it's high,
// the brightness (0-3) decides the voltages. A TV turns that into
// brightness (Y) + two color signals (I and Q), then into RGB.
//
// Returns a Uint32Array of 512 colors (64 colors x 8 emphasis combos), as 0xAABBGGRR
// so it can be dropped straight into canvas ImageData.

// signal voltages from measurements of a real 2C02 (nesdev wiki)
const LOW = [0.228, 0.312, 0.552, 0.880];
const HIGH = [0.616, 0.840, 1.100, 1.100];
const BLACK = 0.312, WHITE = 1.100;
const ATTENUATE = 0.746; // emphasis bits dim the signal during part of the cycle

// defaults tuned so the decoded colors land close to captures of a real NES on a real TV
export function makePalette({ hueShift = 105, saturation = 0.7, gamma = 1.9 } = {}) {
  const out = new Uint32Array(512);
  for (let i = 0; i < 512; i++) {
    const hue = i & 15, level = (i >> 4) & 3, emph = i >> 6;
    let lo = LOW[level], hi = HIGH[level];
    if (hue === 0) lo = hi;          // column 0 = gray, no wave
    if (hue === 13) hi = lo;         // column D = darker gray
    if (hue >= 14) lo = hi = BLACK;  // columns E/F = black

    let y = 0, iq = 0, q = 0;
    for (let phase = 0; phase < 12; phase++) {
      const inPhase = (c) => (c + phase) % 12 < 6;
      let s = hue >= 1 && hue <= 12 ? (inPhase(hue) ? hi : lo) : hi;
      if ((emph & 1 && inPhase(0)) || (emph & 2 && inPhase(4)) || (emph & 4 && inPhase(8))) s *= ATTENUATE;
      s = (s - BLACK) / (WHITE - BLACK);
      const angle = (Math.PI * (phase + 0.5 + hueShift / 30)) / 6;
      y += s; iq += s * Math.cos(angle); q += s * Math.sin(angle);
    }
    y /= 12; iq = (iq / 12) * 2 * saturation; q = (q / 12) * 2 * saturation;

    // YIQ -> RGB (the standard FCC numbers)
    const r = y + 0.956 * iq + 0.621 * q;
    const g = y - 0.272 * iq - 0.647 * q;
    const b = y - 1.106 * iq + 1.703 * q;
    const to8 = (c) => Math.round(255 * Math.pow(Math.min(1, Math.max(0, c)), 2.2 / gamma));
    out[i] = 0xff000000 | (to8(b) << 16) | (to8(g) << 8) | to8(r);
  }
  return out;
}
