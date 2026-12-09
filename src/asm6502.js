// A small 6502 assembler (all the official instructions and addressing modes). Sprite0 uses it to
// build its own Famicom Disk System BIOS from source when it starts (see fdsbios.js).
//
// Source format, one statement per line ("; ..." is a comment):
//   label:              a label (can share the line with an instruction)
//   NAME = expr         a constant
//   .org expr           continue at this address (never backwards: that would overwrite code)
//   .byte a, b, "TEXT"  raw bytes (strings become their ASCII codes)
//   .word a, b          16-bit little-endian values
//   LDA #expr / LDA expr / LDA expr,X / LDA (expr),Y / LDA (expr,X) / JMP (expr) / ASL A / ASL
// Numbers: $hex, %binary or decimal. expr: numbers, labels, constants, + and -, <x (low byte),
// >x (high byte), * (the current address). An address below $100 uses the zero-page form when
// that exists, if its value is already known on the first pass (constants defined earlier).

// opcode table: mnemonic -> { mode: opcode }
// modes: imp, acc, imm, zp, zpx, zpy, abs, abx, aby, ind, izx, izy, rel
const T = {};
const def = (list, mode) => { for (const [m, op] of list) (T[m] ||= {})[mode] = op; };
const each = (s) => s.trim().split(/\s+/).map((x) => { const [m, op] = x.split(":"); return [m, parseInt(op, 16)]; });
def(each("BRK:00 CLC:18 CLD:D8 CLI:58 CLV:B8 DEX:CA DEY:88 INX:E8 INY:C8 NOP:EA PHA:48 PHP:08 PLA:68 PLP:28 RTI:40 RTS:60 SEC:38 SED:F8 SEI:78 TAX:AA TAY:A8 TSX:BA TXA:8A TXS:9A TYA:98"), "imp");
def(each("ASL:0A LSR:4A ROL:2A ROR:6A"), "acc");
def(each("ADC:69 AND:29 CMP:C9 CPX:E0 CPY:C0 EOR:49 LDA:A9 LDX:A2 LDY:A0 ORA:09 SBC:E9"), "imm");
def(each("ADC:65 AND:25 ASL:06 BIT:24 CMP:C5 CPX:E4 CPY:C4 DEC:C6 EOR:45 INC:E6 LDA:A5 LDX:A6 LDY:A4 LSR:46 ORA:05 ROL:26 ROR:66 SBC:E5 STA:85 STX:86 STY:84"), "zp");
def(each("ADC:75 AND:35 ASL:16 CMP:D5 DEC:D6 EOR:55 INC:F6 LDA:B5 LDY:B4 LSR:56 ORA:15 ROL:36 ROR:76 SBC:F5 STA:95 STY:94"), "zpx");
def(each("LDX:B6 STX:96"), "zpy");
def(each("ADC:6D AND:2D ASL:0E BIT:2C CMP:CD CPX:EC CPY:CC DEC:CE EOR:4D INC:EE JMP:4C JSR:20 LDA:AD LDX:AE LDY:AC LSR:4E ORA:0D ROL:2E ROR:6E SBC:ED STA:8D STX:8E STY:8C"), "abs");
def(each("ADC:7D AND:3D ASL:1E CMP:DD DEC:DE EOR:5D INC:FE LDA:BD LDY:BC LSR:5E ORA:1D ROL:3E ROR:7E SBC:FD STA:9D"), "abx");
def(each("ADC:79 AND:39 CMP:D9 EOR:59 LDA:B9 LDX:BE ORA:19 SBC:F9 STA:99"), "aby");
def(each("JMP:6C"), "ind");
def(each("ADC:61 AND:21 CMP:C1 EOR:41 LDA:A1 ORA:01 SBC:E1 STA:81"), "izx");
def(each("ADC:71 AND:31 CMP:D1 EOR:51 LDA:B1 ORA:11 SBC:F1 STA:91"), "izy");
def(each("BCC:90 BCS:B0 BEQ:F0 BMI:30 BNE:D0 BPL:10 BVC:50 BVS:70"), "rel");
const SIZE = { imp: 1, acc: 1, imm: 2, zp: 2, zpx: 2, zpy: 2, abs: 3, abx: 3, aby: 3, ind: 3, izx: 2, izy: 2, rel: 2 };

// assemble source text into a memory image covering [base, base + size). Unused bytes are fill.
// returns { bytes, labels }
export function assemble(src, { base, size, fill = 0xff }) {
  const lines = src.split("\n").map((l, i) => ({ text: l.replace(/;.*$/, "").trim(), n: i + 1 }));
  const syms = {};
  const fail = (l, msg) => { throw new Error(`asm line ${l.n}: ${msg}  [${l.text}]`); };

  // evaluate an expression; returns undefined if it uses a symbol not known yet
  function evaluate(e, pc, l) {
    e = e.trim();
    let total = 0, sign = 1, known = true;
    const parts = e.match(/[+-]|[^+-]+/g) || fail(l, "empty expression");
    for (let p of parts) {
      p = p.trim();
      if (p === "+") { sign = 1; continue; }
      if (p === "-") { sign = -1; continue; }
      let op = null;
      if (p[0] === "<" || p[0] === ">") { op = p[0]; p = p.slice(1).trim(); }
      let v;
      if (p === "*") v = pc;
      else if (/^\$[0-9a-f]+$/i.test(p)) v = parseInt(p.slice(1), 16);
      else if (/^%[01]+$/.test(p)) v = parseInt(p.slice(1), 2);
      else if (/^\d+$/.test(p)) v = parseInt(p, 10);
      else if (/^'.'$/.test(p)) v = p.charCodeAt(1);
      else if (/^[a-z_][\w.]*$/i.test(p)) { v = syms[p]; if (v === undefined) known = false; }
      else fail(l, "bad expression part " + p);
      if (v === undefined) continue;
      if (op === "<") v &= 0xff; else if (op === ">") v = (v >> 8) & 0xff;
      total += sign * v; sign = 1;
    }
    return known ? total : undefined;
  }

  // work out an instruction's addressing mode and operand expression
  function parse(l, mn, arg, pc, final) {
    const modes = T[mn];
    if (!modes) fail(l, "unknown instruction " + mn);
    if (!arg) return { mode: modes.imp !== undefined ? "imp" : "acc" };
    if (/^a$/i.test(arg) && modes.acc !== undefined) return { mode: "acc" };
    if (arg[0] === "#") return { mode: "imm", e: arg.slice(1) };
    if (modes.rel !== undefined) return { mode: "rel", e: arg };
    let m;
    if ((m = arg.match(/^\((.+),\s*x\)$/i))) return { mode: "izx", e: m[1] };
    if ((m = arg.match(/^\((.+)\),\s*y$/i))) return { mode: "izy", e: m[1] };
    if ((m = arg.match(/^\((.+)\)$/))) return { mode: "ind", e: m[1] };
    let idx = "";
    if ((m = arg.match(/^(.+),\s*([xy])$/i))) { arg = m[1]; idx = m[2].toLowerCase(); }
    const v = evaluate(arg, pc, l);
    const zpMode = idx === "x" ? "zpx" : idx === "y" ? "zpy" : "zp", absMode = idx === "x" ? "abx" : idx === "y" ? "aby" : "abs";
    // zero page only if the value is known now (so both passes agree on the size)
    const zp = v !== undefined && v >= 0 && v < 0x100 && modes[zpMode] !== undefined && !(final && l.forceAbs);
    if (!final) l.forceAbs = !zp;
    return { mode: zp ? zpMode : absMode, e: arg };
  }

  const mem = new Uint8Array(size).fill(fill), used = new Uint8Array(size);
  for (const final of [false, true]) {
    let pc = base;
    const emit = (l, b) => {
      if (!final) { pc++; return; }
      const i = pc - base;
      if (i < 0 || i >= size) fail(l, `address $${pc.toString(16)} is outside the image`);
      if (used[i]) fail(l, `overlaps code already at $${pc.toString(16)}`);
      mem[i] = b & 0xff; used[i] = 1; pc++;
    };
    for (const l of lines) {
      let t = l.text;
      if (!t) continue;
      let m;
      while ((m = t.match(/^([a-z_][\w.]*):\s*/i))) {
        if (!final) { if (m[1] in syms) fail(l, "label defined twice: " + m[1]); syms[m[1]] = pc; }
        t = t.slice(m[0].length);
      }
      if (!t) continue;
      if ((m = t.match(/^([a-z_][\w.]*)\s*=\s*(.+)$/i))) {
        const v = evaluate(m[2], pc, l);
        if (v === undefined) fail(l, "constants must use values defined above them");
        syms[m[1]] = v; continue;
      }
      if ((m = t.match(/^\.org\s+(.+)$/i))) {
        const v = evaluate(m[1], pc, l);
        if (v === undefined || v < pc) fail(l, `.org $${(v ?? 0).toString(16)} is behind the current address $${pc.toString(16)}`);
        pc = v; continue;
      }
      if ((m = t.match(/^\.(byte|word)\s+(.+)$/i))) {
        const items = m[2].match(/"[^"]*"|[^,]+/g).map((s) => s.trim());
        for (const it of items) {
          if (it[0] === '"') { for (const ch of it.slice(1, -1)) emit(l, ch.charCodeAt(0)); continue; }
          const v = final ? evaluate(it, pc, l) : 0;
          if (final && v === undefined) fail(l, "unknown symbol in " + it);
          if (m[1].toLowerCase() === "byte") emit(l, v);
          else { emit(l, v); emit(l, v >> 8); }
        }
        continue;
      }
      if ((m = t.match(/^\.res\s+(.+)$/i))) { // reserve (skip) n bytes, leaving them as fill
        const v = evaluate(m[1], pc, l); if (v === undefined) fail(l, "bad .res"); pc += v; continue;
      }
      m = t.match(/^([a-z]{3})\s*(.*)$/i) || fail(l, "can't read this line");
      const mn = m[1].toUpperCase(), arg = m[2].trim();
      const ins = parse(l, mn, arg, pc, final);
      const op = T[mn][ins.mode];
      if (op === undefined) fail(l, `${mn} has no ${ins.mode} mode`);
      const at = pc;
      emit(l, op);
      if (SIZE[ins.mode] === 1) continue;
      const v = final ? evaluate(ins.e, at, l) : 0;
      if (final && v === undefined) fail(l, "unknown symbol in " + ins.e);
      if (ins.mode === "rel") {
        const d = v - (at + 2);
        if (final && (d < -128 || d > 127)) fail(l, "branch too far");
        emit(l, d);
      } else if (SIZE[ins.mode] === 2) {
        if (final && (v < 0 || v > 0xff)) fail(l, `value $${v.toString(16)} doesn't fit in a byte`);
        emit(l, v);
      } else { emit(l, v); emit(l, v >> 8); }
    }
  }
  return { bytes: mem, labels: syms };
}
