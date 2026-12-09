// Hiding the Zapper "flash" frames.
// When you pull the trigger, light gun games (Duck Hunt, Hogan's Alley, Wild Gunman...) show a
// frame or two that's black with the targets as white boxes, so the real gun's light sensor can
// tell what it's pointed at. On a CRT that's a quick flicker; on a modern screen it's a harsh flash.
// The GAME still gets those frames exactly (the emulated PPU draws them and the Zapper reads the
// real pixels at the real beam timing, so hits work like on hardware). We just keep showing the
// last normal picture in the window while one is on screen.
// No per-game list: a frame counts as a "detection frame" when
//   - the trigger was pulled in the last few frames,
//   - the game read the gun during that frame, and
//   - the picture is mostly black (that's what all these games do to make the targets stand out).
// It can hold the picture for at most MAX_HOLD frames in a row, so it can never freeze the game.
import { LUMA } from "../src/controller.js";

const RECENT_PULL = 12;   // frames after a pull in which a detection frame can happen
const MAX_HOLD = 4;       // never hide more than this many frames in a row
const DARK = 48;          // brightness (0-255) below which a pixel counts as black
const MOSTLY = 0.7;       // "mostly black": at least this share of the picture

export function isDetectionLook(frame) {
  let dark = 0;
  for (let i = 0; i < frame.length; i += 3) if (LUMA[frame[i]] < DARK) dark++; // every 3rd pixel is plenty
  return dark >= (frame.length / 3) * MOSTLY;
}

export class FlashHider {
  constructor() { this.enabled = true; this.sincePull = 1e9; this.held = 0; this.hidden = 0; }
  // call once per emulated frame, after it finished. returns true to show it, false to keep
  // showing the previous picture
  show(frame, { pulled, gunRead }) {
    if (pulled) this.sincePull = 0; else this.sincePull++;
    if (this.enabled && this.sincePull <= RECENT_PULL && gunRead && this.held < MAX_HOLD && isDetectionLook(frame)) {
      this.held++; this.hidden++;
      return false;
    }
    this.held = 0;
    return true;
  }
}
