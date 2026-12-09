// CPU: the NES's brain, a 6502 (the "2A03" version, which has no decimal mode).
//
// CYCLE ACCURATE: on the real chip, every clock cycle does exactly one memory
// read or write, including "dummy" reads/writes whose results get thrown away.
// We copy that exactly. Every call to read()/write() = 1 cycle, so the timing
// isn't a lookup table, it falls out of doing the same bus accesses as the real thing.
//
// Registers:
//   A, X, Y  - three 8-bit registers
//   SP       - stack pointer (stack lives at $0100-$01FF)
//   PC       - program counter (address of the next instruction)
//   P        - status flags, one bit each:
export const C = 0x01; // Carry        - last math went over 255 (or under 0)
export const Z = 0x02; // Zero         - last result was 0
export const I = 0x04; // Interrupt    - ignore IRQ interrupts
export const D = 0x08; // Decimal      - can be set, but does nothing on NES
export const B = 0x10; // Break        - only exists in the copy of P pushed to the stack
export const U = 0x20; // Unused       - always 1 when pushed
export const V = 0x40; // oVerflow     - signed math overflowed
export const N = 0x80; // Negative     - bit 7 of the last result

export class CPU {
  constructor(bus) {
    this.bus = bus;
    this.a = 0; this.x = 0; this.y = 0;
    this.sp = 0; this.p = 0x24; this.pc = 0; // power-on; reset() brings SP to $FD
    this.cycles = 0;    // total cycles run
    this.jammed = false; // hit a JAM opcode: the real chip locks up until reset
    // the rest of the console (PPU, APU) plugs in here. if null, the CPU runs alone (tests)
    this.clock = null; // { startCycle(isRead), endCycle(isRead) }

    // interrupt lines. the real CPU checks them near the END of each instruction
    // (on the 2nd-to-last cycle), so we track "what did it see last cycle".
    this.nmiLine = false; this.prevNmiLine = false; this.nmiPending = false;
    this.irqLine = 0; // bitmask: each chip that can fire IRQ owns one bit
    this.runInt = false; this.prevRunInt = false;

    this.lxaMagic = 0xff; // see LXA below
    this.dmaPage = -1; // OAM DMA requested (sprite copy), runs before the next read
    this.dmaCount = 0; // how many times a DMA has paused the CPU (the SH* opcodes care)
    this.dmc = null;   // { pending(), address(), receive(byte) } from the APU
  }

  // ---------- the bus: every access is exactly 1 cycle ----------
  read(addr) {
    if (this.dmaPage >= 0 || (this.dmc && this.dmc.pending())) this.runDma(addr);
    else if (this.dmc && this.dmc.aborting()) this.dmaIdle(addr); // an aborted DMC DMA: 1 halt cycle, then it gives up
    this.startCycle(true);
    let v = this.bus.read(addr & 0xffff);
    this.endCycle(true);
    if (this.bus.lateRead) v = this.bus.finishRead(v); // some PPU bits are sampled at the end of the read
    return v;
  }
  write(addr, v) {
    this.startCycle(false);
    this.bus.write(addr & 0xffff, v & 0xff);
    this.endCycle(false);
  }
  startCycle(isRead) { this.cycles++; if (this.clock) this.clock.startCycle(isRead); }
  endCycle(isRead) {
    if (this.clock) this.clock.endCycle(isRead);
    // NMI is edge triggered: it fires when the line goes from off -> on
    if (this.nmiLine && !this.prevNmiLine) this.nmiPending = true;
    this.prevNmiLine = this.nmiLine;
    this.prevRunInt = this.runInt;
    this.runInt = this.nmiPending || (this.irqLine !== 0 && !(this.p & I));
  }

  // ---------- DMA: the 2A03's two copy machines ----------
  // OAM DMA (write $4014): copies 256 bytes of sprite data into the PPU.
  // DMC DMA (the sound chip): fetches 1 byte of sample data.
  // Both need the bus, so they "halt" the CPU. Rules from the nesdev wiki (DMA page):
  //  - The CPU can only be halted on a READ cycle. Writes always finish first.
  //  - The APU splits time into "get" and "put" cycles (they take turns).
  //    DMA can only read on a get cycle and only write on a put cycle.
  //  - The halt itself takes 1 cycle. The DMC also needs 1 more cycle after
  //    the halt before it may read (a "dummy" cycle), then waits for a get cycle.
  //    So a DMC DMA that halts on a get takes 3 cycles, one that halts on a put takes 4.
  //  - OAM DMA: halt, (1 cycle to line up with a get if needed), then 256 x (get read + put write).
  //  - If the DMC needs a byte in the middle of an OAM DMA, it wins the next get cycle
  //    and the OAM copy just waits (usually 2 extra cycles).
  //  - While halted, the CPU keeps putting the address it was stuck on onto the bus, so every
  //    idle cycle is another READ of that address (extra $2007 / $4016 / $2002 reads: real side effects).
  //  - When the CPU is stuck on an address in $4000-$401F, the APU's registers are switched on,
  //    and they only look at the low 5 address bits, so a DMA read of e.g. $FF16 ALSO reads $4016
  //    ("bus conflict").
  runDma(haltAddr) {
    haltAddr &= 0xffff;
    this.dmaCount++;
    const dmc = this.dmc;
    let oam = this.dmaPage >= 0, oamPage = this.dmaPage << 8;
    this.dmaPage = -1;
    let oamIndex = 0, oamHave = false, oamByte = 0;
    // the DMC needs 2 cycles of being halted (its "halt" + a "dummy") before it may read.
    // the CPU's halt cycle counts. during an OAM DMA, the OAM copy's cycles count (it keeps going)
    let dmcWaited = dmc.pending() ? 1 : 0;
    this.dmaIdle(haltAddr); // the halt cycle
    while (oam || dmc.pending()) {
      const dmcWants = dmc.pending();
      if (dmc.isGet()) {
        if (dmcWants && dmcWaited >= 2) {
          dmc.receive(this.dmaRead(dmc.address(), haltAddr));
        } else if (oam && !oamHave) {
          oamByte = this.dmaRead(oamPage | oamIndex, haltAddr); oamHave = true;
        } else this.dmaIdle(haltAddr);
      } else if (oam && oamHave) {
        this.startCycle(false); this.bus.write(0x2004, oamByte); this.endCycle(false);
        oamHave = false;
        if (++oamIndex === 256) { oam = false; }
      } else this.dmaIdle(haltAddr);
      if (dmcWants) dmcWaited++;
      // $4014 can be written again by nothing here (the CPU is halted), so one copy at a time
    }
  }
  // an idle DMA cycle: the halted CPU reads its address again
  dmaIdle(addr) { this.startCycle(true); this.bus.read(addr); this.endCycle(true); }
  // a DMA read cycle (with the APU register bus conflict described above)
  dmaRead(addr, haltAddr) {
    this.startCycle(true);
    const cpuOnApu = haltAddr >= 0x4000 && haltAddr < 0x4020;
    // the APU registers only answer when the CPU's own address is in $4000-$401F
    let v = addr >= 0x4000 && addr < 0x4020 && !cpuOnApu ? this.bus.openBus : this.bus.read(addr, true);
    if (cpuOnApu) {
      this.bus.prevAddr = haltAddr; // to the controller it's still the CPU's same long read
      // the DMA gets the register's answer. ($4015 only answers on the chip's INSIDE data bus,
      // so the outside bus, which later open-bus reads see, keeps the memory byte)
      v = this.bus.read(0x4000 | (addr & 0x1f), true);
    }
    this.endCycle(true);
    return v;
  }
  fetch() { const v = this.read(this.pc); this.pc = (this.pc + 1) & 0xffff; return v; }
  push(v) { this.write(0x100 | this.sp, v); this.sp = (this.sp - 1) & 0xff; }
  pull() { this.sp = (this.sp + 1) & 0xff; return this.read(0x100 | this.sp); }

  setFlag(f, on) { this.p = on ? this.p | f : this.p & ~f; }
  setZN(v) { this.setFlag(Z, v === 0); this.setFlag(N, v & 0x80); }

  // ---------- power on / interrupts ----------
  reset() {
    // real reset = 7 cycles: 2 dummy reads, 3 fake pushes (reads, SP still drops), vector
    this.read(this.pc); this.read(this.pc);
    for (let i = 0; i < 3; i++) { this.read(0x100 | this.sp); this.sp = (this.sp - 1) & 0xff; }
    this.p |= I;
    this.pc = this.read(0xfffc) | (this.read(0xfffd) << 8);
    this.jammed = false;
  }
  // NMI / IRQ: 2 dummy reads, push PC + flags, jump to the handler.
  // if an NMI shows up while an IRQ (or BRK) is mid-push, the NMI "hijacks" it
  // and takes its vector instead. real hardware does that.
  interrupt(brk) {
    this.push(this.pc >> 8); this.push(this.pc & 0xff);
    let vector = 0xfffe;
    if (this.nmiPending) { this.nmiPending = false; vector = 0xfffa; }
    this.push(brk ? this.p | B | U : (this.p | U) & ~B);
    this.p |= I;
    const lo = this.read(vector);
    this.pc = lo | (this.read(vector + 1) << 8);
    // the first instruction of the handler always runs before another interrupt can hit
    this.prevRunInt = false;
  }
  serviceInterrupt() { this.read(this.pc); this.read(this.pc); this.interrupt(false); }

  // ---------- run ONE instruction (plus an interrupt if one was seen in time) ----------
  step() {
    const start = this.cycles;
    if (this.jammed) { this.read(0xffff); return this.cycles - start; } // locked up: just burns cycles
    const op = this.fetch();            // FETCH
    const ins = TABLE[op];              // DECODE
    ins.run.call(this, ins);            // EXECUTE
    if (this.prevRunInt) this.serviceInterrupt();
    return this.cycles - start;
  }

  // ---------- addressing: find the address, doing the real chip's bus accesses ----------
  // kind: "r" = read, "w" = write, "m" = read-modify-write.
  // indexed modes do a dummy read at the not-yet-fixed address. reads skip it
  // when no page was crossed; writes and RMW always do it.
  addr(mode, kind) {
    switch (mode) {
      case "zp": return this.fetch();
      case "zpx": { const z = this.fetch(); this.read(z); return (z + this.x) & 0xff; }
      case "zpy": { const z = this.fetch(); this.read(z); return (z + this.y) & 0xff; }
      case "abs": { const lo = this.fetch(); return lo | (this.fetch() << 8); }
      case "abx": return this.indexed(this.fetch(), this.fetch(), this.x, kind);
      case "aby": return this.indexed(this.fetch(), this.fetch(), this.y, kind);
      case "izx": {
        const z = this.fetch(); this.read(z);
        const p = (z + this.x) & 0xff;
        const lo = this.read(p); return lo | (this.read((p + 1) & 0xff) << 8);
      }
      case "izy": {
        const z = this.fetch();
        const lo = this.read(z), hi = this.read((z + 1) & 0xff);
        return this.indexed(lo, hi, this.y, kind);
      }
    }
  }
  indexed(lo, hi, idx, kind) {
    const sum = lo + idx;
    const full = ((hi << 8) + sum) & 0xffff;
    if (kind !== "r" || sum > 0xff) this.read((hi << 8) | (sum & 0xff)); // dummy read, wrong page
    return full;
  }

  // ---------- shared math ----------
  adc(v) {
    const sum = this.a + v + (this.p & C);
    this.setFlag(C, sum > 0xff);
    this.setFlag(V, ~(this.a ^ v) & (this.a ^ sum) & 0x80);
    this.a = sum & 0xff; this.setZN(this.a);
  }
  compare(reg, v) { this.setFlag(C, reg >= v); this.setZN((reg - v) & 0xff); }
  asl(v) { this.setFlag(C, v & 0x80); v = (v << 1) & 0xff; this.setZN(v); return v; }
  lsr(v) { this.setFlag(C, v & 1); v >>= 1; this.setZN(v); return v; }
  rol(v) { const c = this.p & C; this.setFlag(C, v & 0x80); v = ((v << 1) | c) & 0xff; this.setZN(v); return v; }
  ror(v) { const c = this.p & C; this.setFlag(C, v & 1); v = (v >> 1) | (c << 7); this.setZN(v); return v; }
}

// ======================================================================
// instruction kinds. each one knows its exact bus pattern.
// ======================================================================

// READ: get a value, do something with it (LDA, ADC, CMP...)
function runRead(ins) {
  const v = ins.mode === "imm" ? this.fetch() : this.read(this.addr(ins.mode, "r"));
  ins.op.call(this, v);
}
// WRITE: compute a value, store it (STA, STX...)
function runWrite(ins) {
  const a = this.addr(ins.mode, "w");
  this.write(a, ins.op.call(this, a));
}
// READ-MODIFY-WRITE: read, write the OLD value back (real chip does this!), write the new one
function runRMW(ins) {
  if (ins.mode === "acc") { this.read(this.pc); this.a = ins.op.call(this, this.a); return; }
  const a = this.addr(ins.mode, "m");
  const v = this.read(a);
  this.write(a, v);
  this.write(a, ins.op.call(this, v));
}
// IMPLIED: 1 dummy read of the next byte, then do the thing (INX, CLC, TAX...)
function runImplied(ins) { this.read(this.pc); ins.op.call(this); }
// BRANCH: +1 cycle if taken, +1 more if it lands on a different page
function runBranch(ins) {
  const off = this.fetch();
  if (!ins.op.call(this)) return;
  // quirk: a taken branch that stays on the same page doesn't check for
  // interrupts on its extra cycle, so one more instruction runs first
  if (this.runInt && !this.prevRunInt) this.runInt = false;
  this.read(this.pc);
  const target = (this.pc + (off < 0x80 ? off : off - 256)) & 0xffff;
  if ((target & 0xff00) !== (this.pc & 0xff00)) this.read((this.pc & 0xff00) | (target & 0xff));
  this.pc = target;
}
// "unstable" store opcodes (SHA/SHX/SHY/TAS): value = reg & (high byte + 1),
// and if a page was crossed, that same value replaces the high byte of the address
function runUnstableStore(ins) {
  let lo, hi, idx;
  if (ins.mode === "izy") {
    const z = this.fetch(); lo = this.read(z); hi = this.read((z + 1) & 0xff); idx = this.y;
  } else { lo = this.fetch(); hi = this.fetch(); idx = ins.mode === "abx" ? this.x : this.y; }
  const sum = lo + idx;
  const dmas = this.dmaCount;
  this.read((hi << 8) | (sum & 0xff));
  // if a DMA paused the CPU right before the write, the "& (high byte + 1)" part never
  // happens: SHX just becomes STX, SHA becomes "store A & X", and so on (AccuracyCoin)
  const v = ins.op.call(this, this.dmaCount !== dmas ? 0xff : (hi + 1) & 0xff);
  const addrHi = sum > 0xff ? v : (((hi << 8) + sum) >> 8) & 0xff;
  this.write((addrHi << 8) | (sum & 0xff), v);
}

// ---------- the special ones, written out cycle by cycle ----------
const SPECIAL = {
  BRK() { this.fetch(); this.interrupt(true); },
  JSR() {
    const lo = this.fetch();
    this.read(0x100 | this.sp); // internal cycle
    this.push(this.pc >> 8); this.push(this.pc & 0xff);
    this.pc = lo | (this.read(this.pc) << 8);
  },
  RTS() {
    this.read(this.pc); this.read(0x100 | this.sp);
    const lo = this.pull(); this.pc = lo | (this.pull() << 8);
    this.read(this.pc); this.pc = (this.pc + 1) & 0xffff;
  },
  RTI() {
    this.read(this.pc); this.read(0x100 | this.sp);
    this.p = (this.pull() & ~B) | U;
    const lo = this.pull(); this.pc = lo | (this.pull() << 8);
  },
  JMP_abs() { const lo = this.fetch(); this.pc = lo | (this.read(this.pc) << 8); },
  JMP_ind() {
    const lo = this.fetch(), hi = this.fetch();
    const ptr = (hi << 8) | lo;
    const tlo = this.read(ptr);
    // real 6502 bug: JMP ($10FF) reads the high byte from $1000, not $1100
    this.pc = tlo | (this.read((hi << 8) | ((lo + 1) & 0xff)) << 8);
  },
  PHA() { this.read(this.pc); this.push(this.a); },
  PHP() { this.read(this.pc); this.push(this.p | B | U); },
  PLA() { this.read(this.pc); this.read(0x100 | this.sp); this.a = this.pull(); this.setZN(this.a); },
  PLP() { this.read(this.pc); this.read(0x100 | this.sp); this.p = (this.pull() & ~B) | U; },
  JAM() { this.jammed = true; this.read(this.pc); this.read(0xffff); this.read(0xfffe); this.read(0xfffe); },
};

// ---------- what each instruction does with its value ----------
const READS = {
  LDA(v) { this.a = v; this.setZN(v); },
  LDX(v) { this.x = v; this.setZN(v); },
  LDY(v) { this.y = v; this.setZN(v); },
  LAX(v) { this.a = this.x = v; this.setZN(v); },
  ADC(v) { this.adc(v); },
  SBC(v) { this.adc(v ^ 0xff); }, // subtract = add the opposite
  AND(v) { this.a &= v; this.setZN(this.a); },
  ORA(v) { this.a |= v; this.setZN(this.a); },
  EOR(v) { this.a ^= v; this.setZN(this.a); },
  CMP(v) { this.compare(this.a, v); },
  CPX(v) { this.compare(this.x, v); },
  CPY(v) { this.compare(this.y, v); },
  BIT(v) { this.setFlag(Z, !(this.a & v)); this.setFlag(V, v & 0x40); this.setFlag(N, v & 0x80); },
  NOP() {},
  // illegal immediate ops
  ANC(v) { this.a &= v; this.setZN(this.a); this.setFlag(C, this.a & 0x80); },
  ALR(v) { this.a = this.lsr(this.a & v); },
  ARR(v) {
    this.a = ((this.a & v) >> 1) | ((this.p & C) << 7); this.setZN(this.a);
    this.setFlag(C, this.a & 0x40); this.setFlag(V, ((this.a >> 6) ^ (this.a >> 5)) & 1);
  },
  AXS(v) { const t = this.a & this.x; this.setFlag(C, t >= v); this.x = (t - v) & 0xff; this.setZN(this.x); },
  LAS(v) { this.a = this.x = this.sp = v & this.sp; this.setZN(this.a); },
  // these two are "unstable": a "magic" constant gets mixed in and it varies chip to chip.
  // ANE: 0xEE (what the SingleStepTests captured). LXA: 0xFF, what real NES consoles do
  // (blargg's tests check it on hardware). the SingleStepTests used 0xEE for LXA, so the
  // harte runner sets lxaMagic to 0xEE.
  ANE(v) { this.a = (this.a | 0xee) & this.x & v; this.setZN(this.a); },
  LXA(v) { this.a = this.x = (this.a | this.lxaMagic) & v; this.setZN(this.a); },
};
const WRITES = {
  STA() { return this.a; }, STX() { return this.x; }, STY() { return this.y; },
  SAX() { return this.a & this.x; },
};
const RMWS = {
  ASL(v) { return this.asl(v); }, LSR(v) { return this.lsr(v); },
  ROL(v) { return this.rol(v); }, ROR(v) { return this.ror(v); },
  INC(v) { v = (v + 1) & 0xff; this.setZN(v); return v; },
  DEC(v) { v = (v - 1) & 0xff; this.setZN(v); return v; },
  SLO(v) { v = this.asl(v); this.a |= v; this.setZN(this.a); return v; },
  RLA(v) { v = this.rol(v); this.a &= v; this.setZN(this.a); return v; },
  SRE(v) { v = this.lsr(v); this.a ^= v; this.setZN(this.a); return v; },
  RRA(v) { v = this.ror(v); this.adc(v); return v; },
  DCP(v) { v = (v - 1) & 0xff; this.compare(this.a, v); return v; },
  ISB(v) { v = (v + 1) & 0xff; this.adc(v ^ 0xff); return v; },
};
const IMPLIEDS = {
  TAX() { this.x = this.a; this.setZN(this.x); }, TAY() { this.y = this.a; this.setZN(this.y); },
  TXA() { this.a = this.x; this.setZN(this.a); }, TYA() { this.a = this.y; this.setZN(this.a); },
  TSX() { this.x = this.sp; this.setZN(this.x); }, TXS() { this.sp = this.x; },
  INX() { this.x = (this.x + 1) & 0xff; this.setZN(this.x); }, INY() { this.y = (this.y + 1) & 0xff; this.setZN(this.y); },
  DEX() { this.x = (this.x - 1) & 0xff; this.setZN(this.x); }, DEY() { this.y = (this.y - 1) & 0xff; this.setZN(this.y); },
  CLC() { this.p &= ~C; }, SEC() { this.p |= C; }, CLI() { this.p &= ~I; }, SEI() { this.p |= I; },
  CLD() { this.p &= ~D; }, SED() { this.p |= D; }, CLV() { this.p &= ~V; },
  NOP() {},
};
const BRANCHES = {
  BCC() { return !(this.p & C); }, BCS() { return this.p & C; },
  BNE() { return !(this.p & Z); }, BEQ() { return this.p & Z; },
  BPL() { return !(this.p & N); }, BMI() { return this.p & N; },
  BVC() { return !(this.p & V); }, BVS() { return this.p & V; },
};
const UNSTABLE = { // value = register & m, where m = high byte of the base address + 1
  SHA(m) { return this.a & this.x & m; },
  SHX(m) { return this.x & m; },
  SHY(m) { return this.y & m; },
  TAS(m) { this.sp = this.a & this.x; return this.sp & m; },
};

// ---------- the opcode map: all 256 bytes ----------
// 16 rows of 16 opcodes ($00-$FF), written as NAME.mode ("-" = implied)
const MAP = `
BRK.- ORA.izx JAM.- SLO.izx NOP.zp ORA.zp ASL.zp SLO.zp PHP.- ORA.imm ASL.acc ANC.imm NOP.abs ORA.abs ASL.abs SLO.abs
BPL.rel ORA.izy JAM.- SLO.izy NOP.zpx ORA.zpx ASL.zpx SLO.zpx CLC.- ORA.aby NOP.- SLO.aby NOP.abx ORA.abx ASL.abx SLO.abx
JSR.abs AND.izx JAM.- RLA.izx BIT.zp AND.zp ROL.zp RLA.zp PLP.- AND.imm ROL.acc ANC.imm BIT.abs AND.abs ROL.abs RLA.abs
BMI.rel AND.izy JAM.- RLA.izy NOP.zpx AND.zpx ROL.zpx RLA.zpx SEC.- AND.aby NOP.- RLA.aby NOP.abx AND.abx ROL.abx RLA.abx
RTI.- EOR.izx JAM.- SRE.izx NOP.zp EOR.zp LSR.zp SRE.zp PHA.- EOR.imm LSR.acc ALR.imm JMP.abs EOR.abs LSR.abs SRE.abs
BVC.rel EOR.izy JAM.- SRE.izy NOP.zpx EOR.zpx LSR.zpx SRE.zpx CLI.- EOR.aby NOP.- SRE.aby NOP.abx EOR.abx LSR.abx SRE.abx
RTS.- ADC.izx JAM.- RRA.izx NOP.zp ADC.zp ROR.zp RRA.zp PLA.- ADC.imm ROR.acc ARR.imm JMP.ind ADC.abs ROR.abs RRA.abs
BVS.rel ADC.izy JAM.- RRA.izy NOP.zpx ADC.zpx ROR.zpx RRA.zpx SEI.- ADC.aby NOP.- RRA.aby NOP.abx ADC.abx ROR.abx RRA.abx
NOP.imm STA.izx NOP.imm SAX.izx STY.zp STA.zp STX.zp SAX.zp DEY.- NOP.imm TXA.- ANE.imm STY.abs STA.abs STX.abs SAX.abs
BCC.rel STA.izy JAM.- SHA.izy STY.zpx STA.zpx STX.zpy SAX.zpy TYA.- STA.aby TXS.- TAS.aby SHY.abx STA.abx SHX.aby SHA.aby
LDY.imm LDA.izx LDX.imm LAX.izx LDY.zp LDA.zp LDX.zp LAX.zp TAY.- LDA.imm TAX.- LXA.imm LDY.abs LDA.abs LDX.abs LAX.abs
BCS.rel LDA.izy JAM.- LAX.izy LDY.zpx LDA.zpx LDX.zpy LAX.zpy CLV.- LDA.aby TSX.- LAS.aby LDY.abx LDA.abx LDX.aby LAX.aby
CPY.imm CMP.izx NOP.imm DCP.izx CPY.zp CMP.zp DEC.zp DCP.zp INY.- CMP.imm DEX.- AXS.imm CPY.abs CMP.abs DEC.abs DCP.abs
BNE.rel CMP.izy JAM.- DCP.izy NOP.zpx CMP.zpx DEC.zpx DCP.zpx CLD.- CMP.aby NOP.- DCP.aby NOP.abx CMP.abx DEC.abx DCP.abx
CPX.imm SBC.izx NOP.imm ISB.izx CPX.zp SBC.zp INC.zp ISB.zp INX.- SBC.imm NOP.- SBC.imm CPX.abs SBC.abs INC.abs ISB.abs
BEQ.rel SBC.izy JAM.- ISB.izy NOP.zpx SBC.zpx INC.zpx ISB.zpx SED.- SBC.aby NOP.- ISB.aby NOP.abx SBC.abx INC.abx ISB.abx
`;

function build() {
  const cells = MAP.trim().split(/\s+/);
  if (cells.length !== 256) throw new Error(`opcode map has ${cells.length} entries, want 256`);
  return cells.map((cell, op) => {
    const [name, mode] = cell.split(".");
    const ins = { op: null, name, mode, run: null, code: op };
    if (name === "JMP") ins.run = mode === "abs" ? SPECIAL.JMP_abs : SPECIAL.JMP_ind;
    else if (SPECIAL[name]) ins.run = SPECIAL[name];
    else if (BRANCHES[name]) { ins.run = runBranch; ins.op = BRANCHES[name]; }
    else if (UNSTABLE[name]) { ins.run = runUnstableStore; ins.op = UNSTABLE[name]; }
    else if (RMWS[name]) { ins.run = runRMW; ins.op = RMWS[name]; }
    else if (WRITES[name]) { ins.run = runWrite; ins.op = WRITES[name]; }
    else if (mode === "-") { ins.run = runImplied; ins.op = IMPLIEDS[name]; }
    else if (READS[name]) { ins.run = runRead; ins.op = READS[name]; }
    if (!ins.run || (ins.run !== SPECIAL[name] && !ins.op && name !== "JMP")) throw new Error(`opcode $${hex(op)} ${cell} not wired up`);
    return ins;
  });
}
export const TABLE = build();

export function hex(v, digits = 2) { return v.toString(16).toUpperCase().padStart(digits, "0"); }
