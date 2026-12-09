// Rewind: a ring of save states, one every other frame, the newest at the head.
// Going back = loading the newest one and dropping it. A save state holds EVERYTHING (every chip,
// the picture, the sound chip's filters...), so after rewinding the game carries on exactly as it
// did the first time from that moment, sound included.
import { saveState, loadState } from "../src/state.js";

export class Rewinder {
  // slots: how many snapshots to keep (300 x every 2 frames = 10 seconds at 60fps)
  constructor(nes, { slots = 300, every = 2 } = {}) {
    this.nes = nes; this.ring = new Array(slots); this.slots = slots; this.every = every;
    this.head = 0; this.size = 0; this.frame = 0;
  }
  // after each frame the game runs forward
  record() {
    if (++this.frame % this.every) return;
    this.ring[this.head] = saveState(this.nes);
    this.head = (this.head + 1) % this.slots; this.size = Math.min(this.size + 1, this.slots);
  }
  // one step back in time. false = nothing older is left
  back() {
    if (!this.size) return false;
    this.head = (this.head - 1 + this.slots) % this.slots; this.size--;
    loadState(this.nes, this.ring[this.head]);
    this.ring[this.head] = undefined;
    return true;
  }
  clear() { this.ring.fill(undefined); this.size = 0; }
}
