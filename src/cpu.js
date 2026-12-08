// CPU: the NES's brain, a 6502 (the "2A03" version, which has no decimal mode).
//
// It has:
//   A, X, Y  - three 8-bit registers (tiny variables)
//   SP       - stack pointer (where the stack is, in RAM $0100-$01FF)
//   PC       - program counter (address of the next instruction)
//   P        - status flags, one bit each:
const C = 0x01; // Carry        - last math went over 255 (or under 0)
const Z = 0x02; // Zero         - last result was 0
const I = 0x04; // Interrupt    - ignore IRQ interrupts
const D = 0x08; // Decimal      - does nothing on NES
const B = 0x10; // Break        - only exists when P is pushed to the stack
const U = 0x20; // Unused       - always 1
const V = 0x40; // oVerflow     - signed math overflowed
const N = 0x80; // Negative     - bit 7 of the last result
//
// The loop is: FETCH the opcode byte at PC -> DECODE it with the table below
// -> EXECUTE it. Every emulator in existence works like this.

export class CPU {
  constructor(bus) {
    this.bus = bus;
    this.a = 0; this.x = 0; this.y = 0;
    this.sp = 0xfd; this.p = 0x24; this.pc = 0;
    this.cycles = 0; // total CPU cycles run so far
    this.table = buildTable();
  }

  // ---------- memory helpers ----------
  read(addr) { return this.bus.read(addr & 0xffff); }
  write(addr, v) { this.bus.write(addr & 0xffff, v & 0xff); }
  read16(addr) { return this.read(addr) | (this.read(addr + 1) << 8); }
  push(v) { this.write(0x100 | this.sp, v); this.sp = (this.sp - 1) & 0xff; }
  pull() { this.sp = (this.sp + 1) & 0xff; return this.read(0x100 | this.sp); }

  setFlag(f, on) { this.p = on ? this.p | f : this.p & ~f; }
  setZN(v) { this.setFlag(Z, v === 0); this.setFlag(N, v & 0x80); }

  // ---------- power on / interrupts ----------
  reset() {
    this.pc = this.read16(0xfffc); // the game tells us where to start
    this.sp = 0xfd; this.p = 0x24; this.cycles = 7;
  }
  nmi() { // the PPU fires this every frame (vblank)
    this.push(this.pc >> 8); this.push(this.pc & 0xff);
    this.push((this.p | U) & ~B);
    this.p |= I; this.pc = this.read16(0xfffa); this.cycles += 7;
  }
  irq() {
    if (this.p & I) return;
    this.push(this.pc >> 8); this.push(this.pc & 0xff);
    this.push((this.p | U) & ~B);
    this.p |= I; this.pc = this.read16(0xfffe); this.cycles += 7;
  }

  // ---------- run ONE instruction, return how many cycles it took ----------
  step() {
    const op = this.read(this.pc);                    // FETCH
    const ins = this.table[op];                       // DECODE
    if (!ins) throw new Error(`unknown opcode $${hex(op)} at $${hex(this.pc, 4)}`);
    this.pc = (this.pc + 1) & 0xffff;
    this.crossed = false; this.extra = 0;
    const addr = MODES[ins.mode].call(this);          // find what it works on
    ins.fn.call(this, addr, ins.mode);                // EXECUTE
    const c = ins.cycles + this.extra + (this.crossed && ins.penalty ? 1 : 0);
    this.cycles += c;
    return c;
  }

  // ---------- shared pieces of instructions ----------
  adc(v) {
    const sum = this.a + v + (this.p & C);
    this.setFlag(C, sum > 0xff);
    this.setFlag(V, ~(this.a ^ v) & (this.a ^ sum) & 0x80);
    this.a = sum & 0xff; this.setZN(this.a);
  }
  compare(reg, v) { this.setFlag(C, reg >= v); this.setZN((reg - v) & 0xff); }
  branch(cond, target) {
    if (!cond) return;
    this.extra++; // taken branch = +1 cycle
    if ((target & 0xff00) !== (this.pc & 0xff00)) this.extra++; // crossed a page = +1 more
    this.pc = target;
  }
  // read-modify-write: works on A (accumulator mode) or on memory
  rmw(addr, mode, f) {
    if (mode === "acc") { this.a = f(this.a); return this.a; }
    const v = f(this.read(addr)); this.write(addr, v); return v;
  }
  asl(v) { this.setFlag(C, v & 0x80); v = (v << 1) & 0xff; this.setZN(v); return v; }
  lsr(v) { this.setFlag(C, v & 1); v >>= 1; this.setZN(v); return v; }
  rol(v) { const c = this.p & C; this.setFlag(C, v & 0x80); v = ((v << 1) | c) & 0xff; this.setZN(v); return v; }
  ror(v) { const c = this.p & C; this.setFlag(C, v & 1); v = (v >> 1) | (c << 7); this.setZN(v); return v; }
}

// ---------- addressing modes: HOW an instruction finds its data ----------
// each one reads the operand bytes after the opcode and returns an address
const MODES = {
  imp() { return 0; },                                    // implied: no operand (INX)
  acc() { return 0; },                                    // accumulator: works on A (ASL A)
  imm() { return this.pc++; },                            // immediate: the next byte IS the value (LDA #$05)
  zp()  { return this.read(this.pc++); },                 // zero page: address $00xx
  zpx() { return (this.read(this.pc++) + this.x) & 0xff; },
  zpy() { return (this.read(this.pc++) + this.y) & 0xff; },
  abs() { const a = this.read16(this.pc); this.pc += 2; return a; }, // full 16-bit address
  abx() { const b = this.read16(this.pc); this.pc += 2; const a = (b + this.x) & 0xffff; this.crossed = (a & 0xff00) !== (b & 0xff00); return a; },
  aby() { const b = this.read16(this.pc); this.pc += 2; const a = (b + this.y) & 0xffff; this.crossed = (a & 0xff00) !== (b & 0xff00); return a; },
  ind() { // only JMP uses this. real 6502 bug: JMP ($10FF) reads $10FF and $1000, not $1100
    const p = this.read16(this.pc); this.pc += 2;
    return this.read(p) | (this.read((p & 0xff00) | ((p + 1) & 0xff)) << 8);
  },
  izx() { const z = (this.read(this.pc++) + this.x) & 0xff; return this.read(z) | (this.read((z + 1) & 0xff) << 8); },
  izy() {
    const z = this.read(this.pc++);
    const b = this.read(z) | (this.read((z + 1) & 0xff) << 8);
    const a = (b + this.y) & 0xffff; this.crossed = (a & 0xff00) !== (b & 0xff00); return a;
  },
  rel() { const o = this.read(this.pc++); return (this.pc + (o < 0x80 ? o : o - 256)) & 0xffff; }, // branches
};

// ---------- what each instruction DOES ----------
const OPS = {
  // load / store
  LDA(a) { this.a = this.read(a); this.setZN(this.a); },
  LDX(a) { this.x = this.read(a); this.setZN(this.x); },
  LDY(a) { this.y = this.read(a); this.setZN(this.y); },
  STA(a) { this.write(a, this.a); },
  STX(a) { this.write(a, this.x); },
  STY(a) { this.write(a, this.y); },
  // transfers
  TAX() { this.x = this.a; this.setZN(this.x); },
  TAY() { this.y = this.a; this.setZN(this.y); },
  TXA() { this.a = this.x; this.setZN(this.a); },
  TYA() { this.a = this.y; this.setZN(this.a); },
  TSX() { this.x = this.sp; this.setZN(this.x); },
  TXS() { this.sp = this.x; },
  // stack
  PHA() { this.push(this.a); },
  PHP() { this.push(this.p | B | U); },
  PLA() { this.a = this.pull(); this.setZN(this.a); },
  PLP() { this.p = (this.pull() & ~B) | U; },
  // math + logic
  ADC(a) { this.adc(this.read(a)); },
  SBC(a) { this.adc(this.read(a) ^ 0xff); }, // subtract = add the opposite
  AND(a) { this.a &= this.read(a); this.setZN(this.a); },
  ORA(a) { this.a |= this.read(a); this.setZN(this.a); },
  EOR(a) { this.a ^= this.read(a); this.setZN(this.a); },
  CMP(a) { this.compare(this.a, this.read(a)); },
  CPX(a) { this.compare(this.x, this.read(a)); },
  CPY(a) { this.compare(this.y, this.read(a)); },
  BIT(a) { const v = this.read(a); this.setFlag(Z, !(this.a & v)); this.setFlag(V, v & 0x40); this.setFlag(N, v & 0x80); },
  // increment / decrement
  INC(a) { const v = (this.read(a) + 1) & 0xff; this.write(a, v); this.setZN(v); },
  DEC(a) { const v = (this.read(a) - 1) & 0xff; this.write(a, v); this.setZN(v); },
  INX() { this.x = (this.x + 1) & 0xff; this.setZN(this.x); },
  INY() { this.y = (this.y + 1) & 0xff; this.setZN(this.y); },
  DEX() { this.x = (this.x - 1) & 0xff; this.setZN(this.x); },
  DEY() { this.y = (this.y - 1) & 0xff; this.setZN(this.y); },
  // shifts
  ASL(a, m) { this.rmw(a, m, (v) => this.asl(v)); },
  LSR(a, m) { this.rmw(a, m, (v) => this.lsr(v)); },
  ROL(a, m) { this.rmw(a, m, (v) => this.rol(v)); },
  ROR(a, m) { this.rmw(a, m, (v) => this.ror(v)); },
  // jumps
  JMP(a) { this.pc = a; },
  JSR(a) { const r = (this.pc - 1) & 0xffff; this.push(r >> 8); this.push(r & 0xff); this.pc = a; },
  RTS() { this.pc = ((this.pull() | (this.pull() << 8)) + 1) & 0xffff; },
  RTI() { this.p = (this.pull() & ~B) | U; this.pc = this.pull() | (this.pull() << 8); },
  BRK() {
    this.pc = (this.pc + 1) & 0xffff;
    this.push(this.pc >> 8); this.push(this.pc & 0xff); this.push(this.p | B | U);
    this.p |= I; this.pc = this.read16(0xfffe);
  },
  // branches (jump only if a flag is set/clear)
  BCC(a) { this.branch(!(this.p & C), a); }, BCS(a) { this.branch(this.p & C, a); },
  BNE(a) { this.branch(!(this.p & Z), a); }, BEQ(a) { this.branch(this.p & Z, a); },
  BPL(a) { this.branch(!(this.p & N), a); }, BMI(a) { this.branch(this.p & N, a); },
  BVC(a) { this.branch(!(this.p & V), a); }, BVS(a) { this.branch(this.p & V, a); },
  // flags
  CLC() { this.p &= ~C; }, SEC() { this.p |= C; },
  CLI() { this.p &= ~I; }, SEI() { this.p |= I; },
  CLD() { this.p &= ~D; }, SED() { this.p |= D; },
  CLV() { this.p &= ~V; },
  NOP() {},

  // "illegal" opcodes: Nintendo never documented these, but a few games use them
  LAX(a) { this.a = this.x = this.read(a); this.setZN(this.a); },
  SAX(a) { this.write(a, this.a & this.x); },
  DCP(a) { const v = (this.read(a) - 1) & 0xff; this.write(a, v); this.compare(this.a, v); },
  ISB(a) { const v = (this.read(a) + 1) & 0xff; this.write(a, v); this.adc(v ^ 0xff); },
  SLO(a) { const v = this.asl(this.read(a)); this.write(a, v); this.a |= v; this.setZN(this.a); },
  RLA(a) { const v = this.rol(this.read(a)); this.write(a, v); this.a &= v; this.setZN(this.a); },
  SRE(a) { const v = this.lsr(this.read(a)); this.write(a, v); this.a ^= v; this.setZN(this.a); },
  RRA(a) { const v = this.ror(this.read(a)); this.write(a, v); this.adc(v); },
};

// ---------- the opcode table: byte -> instruction, mode, cycles ----------
// "*" = +1 cycle if the address crosses into a new 256-byte page
const TABLE = `
A9 LDA imm 2|A5 LDA zp 3|B5 LDA zpx 4|AD LDA abs 4|BD LDA abx 4*|B9 LDA aby 4*|A1 LDA izx 6|B1 LDA izy 5*
A2 LDX imm 2|A6 LDX zp 3|B6 LDX zpy 4|AE LDX abs 4|BE LDX aby 4*
A0 LDY imm 2|A4 LDY zp 3|B4 LDY zpx 4|AC LDY abs 4|BC LDY abx 4*
85 STA zp 3|95 STA zpx 4|8D STA abs 4|9D STA abx 5|99 STA aby 5|81 STA izx 6|91 STA izy 6
86 STX zp 3|96 STX zpy 4|8E STX abs 4
84 STY zp 3|94 STY zpx 4|8C STY abs 4
AA TAX imp 2|A8 TAY imp 2|8A TXA imp 2|98 TYA imp 2|BA TSX imp 2|9A TXS imp 2
48 PHA imp 3|08 PHP imp 3|68 PLA imp 4|28 PLP imp 4
69 ADC imm 2|65 ADC zp 3|75 ADC zpx 4|6D ADC abs 4|7D ADC abx 4*|79 ADC aby 4*|61 ADC izx 6|71 ADC izy 5*
E9 SBC imm 2|E5 SBC zp 3|F5 SBC zpx 4|ED SBC abs 4|FD SBC abx 4*|F9 SBC aby 4*|E1 SBC izx 6|F1 SBC izy 5*
29 AND imm 2|25 AND zp 3|35 AND zpx 4|2D AND abs 4|3D AND abx 4*|39 AND aby 4*|21 AND izx 6|31 AND izy 5*
09 ORA imm 2|05 ORA zp 3|15 ORA zpx 4|0D ORA abs 4|1D ORA abx 4*|19 ORA aby 4*|01 ORA izx 6|11 ORA izy 5*
49 EOR imm 2|45 EOR zp 3|55 EOR zpx 4|4D EOR abs 4|5D EOR abx 4*|59 EOR aby 4*|41 EOR izx 6|51 EOR izy 5*
C9 CMP imm 2|C5 CMP zp 3|D5 CMP zpx 4|CD CMP abs 4|DD CMP abx 4*|D9 CMP aby 4*|C1 CMP izx 6|D1 CMP izy 5*
E0 CPX imm 2|E4 CPX zp 3|EC CPX abs 4|C0 CPY imm 2|C4 CPY zp 3|CC CPY abs 4
24 BIT zp 3|2C BIT abs 4
E6 INC zp 5|F6 INC zpx 6|EE INC abs 6|FE INC abx 7|C6 DEC zp 5|D6 DEC zpx 6|CE DEC abs 6|DE DEC abx 7
E8 INX imp 2|C8 INY imp 2|CA DEX imp 2|88 DEY imp 2
0A ASL acc 2|06 ASL zp 5|16 ASL zpx 6|0E ASL abs 6|1E ASL abx 7
4A LSR acc 2|46 LSR zp 5|56 LSR zpx 6|4E LSR abs 6|5E LSR abx 7
2A ROL acc 2|26 ROL zp 5|36 ROL zpx 6|2E ROL abs 6|3E ROL abx 7
6A ROR acc 2|66 ROR zp 5|76 ROR zpx 6|6E ROR abs 6|7E ROR abx 7
4C JMP abs 3|6C JMP ind 5|20 JSR abs 6|60 RTS imp 6|40 RTI imp 6|00 BRK imp 7
90 BCC rel 2|B0 BCS rel 2|D0 BNE rel 2|F0 BEQ rel 2|10 BPL rel 2|30 BMI rel 2|50 BVC rel 2|70 BVS rel 2
18 CLC imp 2|38 SEC imp 2|58 CLI imp 2|78 SEI imp 2|D8 CLD imp 2|F8 SED imp 2|B8 CLV imp 2|EA NOP imp 2
1A NOP imp 2|3A NOP imp 2|5A NOP imp 2|7A NOP imp 2|DA NOP imp 2|FA NOP imp 2
80 NOP imm 2|82 NOP imm 2|89 NOP imm 2|C2 NOP imm 2|E2 NOP imm 2
04 NOP zp 3|44 NOP zp 3|64 NOP zp 3|0C NOP abs 4
14 NOP zpx 4|34 NOP zpx 4|54 NOP zpx 4|74 NOP zpx 4|D4 NOP zpx 4|F4 NOP zpx 4
1C NOP abx 4*|3C NOP abx 4*|5C NOP abx 4*|7C NOP abx 4*|DC NOP abx 4*|FC NOP abx 4*
A7 LAX zp 3|B7 LAX zpy 4|AF LAX abs 4|BF LAX aby 4*|A3 LAX izx 6|B3 LAX izy 5*
87 SAX zp 3|97 SAX zpy 4|8F SAX abs 4|83 SAX izx 6
EB SBC imm 2
C7 DCP zp 5|D7 DCP zpx 6|CF DCP abs 6|DF DCP abx 7|DB DCP aby 7|C3 DCP izx 8|D3 DCP izy 8
E7 ISB zp 5|F7 ISB zpx 6|EF ISB abs 6|FF ISB abx 7|FB ISB aby 7|E3 ISB izx 8|F3 ISB izy 8
07 SLO zp 5|17 SLO zpx 6|0F SLO abs 6|1F SLO abx 7|1B SLO aby 7|03 SLO izx 8|13 SLO izy 8
27 RLA zp 5|37 RLA zpx 6|2F RLA abs 6|3F RLA abx 7|3B RLA aby 7|23 RLA izx 8|33 RLA izy 8
47 SRE zp 5|57 SRE zpx 6|4F SRE abs 6|5F SRE abx 7|5B SRE aby 7|43 SRE izx 8|53 SRE izy 8
67 RRA zp 5|77 RRA zpx 6|6F RRA abs 6|7F RRA abx 7|7B RRA aby 7|63 RRA izx 8|73 RRA izy 8
`;

function buildTable() {
  const t = new Array(256).fill(null);
  for (const entry of TABLE.trim().split(/[|\n]/)) {
    const [op, name, mode, cyc] = entry.trim().split(" ");
    t[parseInt(op, 16)] = { name, mode, cycles: parseInt(cyc), penalty: cyc.endsWith("*"), fn: OPS[name] };
  }
  return t;
}

export function hex(v, digits = 2) { return v.toString(16).toUpperCase().padStart(digits, "0"); }
