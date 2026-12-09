// A tiny 6502 assembler for building test programs inside the tests (only the handful of
// instructions they use). Lines are arrays: ["LDA#", 0x10], ["STA", 0x2000], ["BNE", "label"],
// or a string "label:". Zero-page forms are picked for addresses < $100 where they exist.
const OPS = {
  SEI: [0x78], CLD: [0xd8], TXS: [0x9a], INX: [0xe8], DEY: [0x88], PHA: [0x48], PLA: [0x68], TAY: [0xa8], RTI: [0x40], RTS: [0x60], NOP: [0xea],
  "LDA#": [0xa9, 1], "LDX#": [0xa2, 1], "LDY#": [0xa0, 1], "AND#": [0x29, 1], "CMP#": [0xc9, 1],
  LDA: [0xad, 2, 0xa5], STA: [0x8d, 2, 0x85], STY: [0x8c, 2, 0x84], BIT: [0x2c, 2, 0x24], INC: [0xee, 2, 0xe6], DEC: [0xce, 2, 0xc6],
  JMP: [0x4c, 2], JSR: [0x20, 2],
  BPL: [0x10, "rel"], BNE: [0xd0, "rel"], BEQ: [0xf0, "rel"], BMI: [0x30, "rel"],
};
export function assemble(lines, org) {
  const labels = {};
  const size = (l) => { const o = OPS[l[0]]; if (o[1] === "rel" || o[1] === 1) return 2; if (o[1] === 2) return o[2] !== undefined && typeof l[1] === "number" && l[1] < 0x100 ? 2 : 3; return 1; };
  let pc = org;
  for (const l of lines) if (typeof l === "string") labels[l.replace(":", "")] = pc; else pc += size(l);
  const out = []; pc = org;
  for (const l of lines) {
    if (typeof l === "string") continue;
    const o = OPS[l[0]], n = size(l), v = typeof l[1] === "string" ? labels[l[1]] : l[1];
    if (v === undefined && l.length > 1) throw new Error("unknown label " + l[1]);
    if (o[1] === "rel") { const d = v - (pc + 2); if (d < -128 || d > 127) throw new Error("branch too far: " + l[1]); out.push(o[0], d & 0xff); }
    else if (o[1] === 1) out.push(o[0], v & 0xff);
    else if (o[1] === 2) out.push(n === 2 ? o[2] : o[0], ...(n === 2 ? [v] : [v & 0xff, v >> 8]));
    else out.push(o[0]);
    pc += n;
  }
  return { bytes: Uint8Array.from(out), labels };
}
// wrap code into a 16KB NROM .nes (code at $C000, vectors at $FFFA). chr: 8KB of tile data
export function nrom(code, { nmi = "nmi", reset = "reset", chr = new Uint8Array(8192) } = {}) {
  const { bytes, labels } = assemble(code, 0xc000);
  const prg = new Uint8Array(16384); prg.set(bytes);
  const n = labels[nmi] ?? labels[reset], r = labels[reset];
  prg.set([n & 0xff, n >> 8, r & 0xff, r >> 8, r & 0xff, r >> 8], 0x3ffa);
  const rom = new Uint8Array(16 + 16384 + 8192);
  rom.set([0x4e, 0x45, 0x53, 0x1a, 1, 1, 0, 0]); rom.set(prg, 16); rom.set(chr, 16 + 16384);
  return rom;
}
