// Save states: a snapshot of every chip at one instant, so you can jump back to it.
//
// Instead of hand-listing hundreds of fields (and forgetting one, which is how save states
// break in other emulators), this walks each chip's own fields automatically: numbers,
// true/false, text, memory arrays, and the little sub-parts (APU channels, envelopes...).
// Links between chips (the PPU's pointer to the cartridge, etc.) are skipped, and so is
// the cartridge ROM itself (it never changes, and it's already in the game file).

// THE PROMISE: a save state made by any Sprite0 version (including from back when it was
// called HVC) loads in every later version. (That's why the version field is still named "hvc".)
// - Everything is stored by name, so new fields just keep their defaults in old saves.
// - If a field is ever renamed or moved, bump VERSION and add an upgrade step to MIGRATIONS
//   (e.g. MIGRATIONS[1] turns a v1 state into a v2 state). Old saves are upgraded, never refused.
// - test/state-compat.js keeps a v1 state forever and fails if it stops loading cleanly.
const VERSION = 2;
const MIGRATIONS = {
  // v1 -> v2: the PPU's sprite circuitry was rebuilt to work like the real chip's parts
  // (secondary OAM is "oam2", the evaluation byte holder is "oamBuffer", slots count down to X).
  1: (s) => {
    const p = s.ppu;
    if (p) {
      if (p.secOam) p.oam2 = p.secOam;
      if ("oamLatch" in p) p.oamBuffer = p.oamLatch;
      if ("sprZeroOnLine" in p) p.spr0Line = p.sprZeroOnLine;
      if ("secHasZero" in p) p.spr0Next = p.secHasZero;
      // the old slots were drawn by comparing X; the new ones count down to it, so start them counting
      p.sprCounting = { $t: "Uint8Array", $b: Buffer.alloc(8, 1).toString("base64") };
      // OAM never stores attribute bits 2-4 (the old version only hid them when read back)
      if (p.oam && p.oam.$b) {
        const oam = Buffer.from(p.oam.$b, "base64");
        for (let i = 2; i < oam.length; i += 4) oam[i] &= 0xe3;
        p.oam.$b = oam.toString("base64");
      }
      for (const k of ["secOam", "oamLatch", "sprZeroOnLine", "secHasZero", "sprCount", "secCount", "evN", "evM", "evFound"]) delete p[k];
    }
    s.hvc = 2; return s;
  },
};
const TYPED = { Uint8Array, Int8Array, Uint16Array, Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array };

function capture(obj, skip) {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === null || v === undefined) { out[k] = v ?? null; continue; }
    const t = typeof v;
    if (t === "number" || t === "boolean" || t === "string") out[k] = v;
    else if (t === "function" || skip.has(v)) continue;
    else if (ArrayBuffer.isView(v)) out[k] = { $t: v.constructor.name, $b: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64") };
    else if (Array.isArray(v)) out[k] = { $a: v.map((x) => (x && typeof x === "object" ? capture(x, skip) : x)) };
    else if (t === "object") { skip.add(v); out[k] = { $o: capture(v, skip) }; } // add first: no loops
  }
  return out;
}

function restore(obj, data, skip) {
  for (const [k, v] of Object.entries(data)) {
    const cur = obj[k];
    if (typeof cur === "function" || (cur && typeof cur === "object" && skip.has(cur))) continue;
    if (v === null || typeof v !== "object") { obj[k] = v; continue; }
    if (v.$t) {
      const bytes = Buffer.from(v.$b, "base64");
      const arr = new TYPED[v.$t](bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      if (cur && ArrayBuffer.isView(cur) && cur.length === arr.length) cur.set(arr); else obj[k] = arr;
    } else if (v.$a) {
      if (!Array.isArray(cur)) obj[k] = v.$a;
      else v.$a.forEach((x, i) => { if (x && typeof x === "object") restore(cur[i], x, skip); else cur[i] = x; });
    } else if (v.$o && cur && typeof cur === "object") { skip.add(cur); restore(cur, v.$o, skip); }
  }
}

// every chip, plus the things that must never be saved (links + ROM)
function parts(nes) {
  const skip = new Set([nes, nes.cart, nes.mapper, nes.ppu, nes.apu, nes.cpu, nes.bus, ...nes.pads, nes.cpu.clock, nes.cpu.dmc]);
  if (nes.mapper.ppu) skip.add(nes.mapper.ppu);
  skip.add(nes.mapper.prg);
  if (!nes.cart.chrIsRAM) skip.add(nes.mapper.chr); // CHR RAM is drawn into by the game, so that one IS saved
  skip.add(nes.apu.samples); // sound already sent to the speakers
  return { skip, chips: { cpu: nes.cpu, ppu: nes.ppu, apu: nes.apu, mapper: nes.mapper, bus: nes.bus, pad1: nes.pads[0], pad2: nes.pads[1] } };
}

export function saveState(nes) {
  const { skip, chips } = parts(nes);
  const state = { hvc: VERSION, nes: { masterClock: nes.masterClock, ppuClock: nes.ppuClock } };
  for (const [name, chip] of Object.entries(chips)) state[name] = capture(chip, new Set(skip));
  return Buffer.from(JSON.stringify(state));
}

export function loadState(nes, bytes) {
  let state = JSON.parse(Buffer.from(bytes).toString());
  if (state.hvc > VERSION) throw new Error("that save state is from a newer Sprite0, update Sprite0 to load it");
  while (state.hvc < VERSION) state = MIGRATIONS[state.hvc](state);
  const { skip, chips } = parts(nes);
  for (const [name, chip] of Object.entries(chips)) if (state[name]) restore(chip, state[name], new Set(skip));
  nes.masterClock = state.nes.masterClock; nes.ppuClock = state.nes.ppuClock;
  nes.apu.sampleCount = 0;
}

// For the compatibility test: names in a saved state that the emulator no longer has.
// Any hit means a field was renamed/removed without a migration.
export function orphanFields(nes, bytes) {
  let state = JSON.parse(Buffer.from(bytes).toString());
  while (state.hvc < VERSION) state = MIGRATIONS[state.hvc](state);
  const { chips } = parts(nes);
  const out = [];
  const walk = (obj, data, path) => {
    for (const [k, v] of Object.entries(data)) {
      if (!(k in obj)) { out.push(path + k); continue; }
      if (v && v.$o && obj[k] && typeof obj[k] === "object") walk(obj[k], v.$o, path + k + ".");
    }
  };
  for (const [name, chip] of Object.entries(chips)) if (state[name]) walk(chip, state[name], name + ".");
  return out;
}
