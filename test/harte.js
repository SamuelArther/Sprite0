// Tom Harte's SingleStepTests: 10,000 tests for EVERY opcode (2.56 million total).
// Each test sets up the CPU + RAM, runs ONE instruction, then checks the final
// registers, RAM, AND every single bus access cycle by cycle (incl. dummy reads).
// run:  node test/harte.js            (all opcodes)
//       node test/harte.js a9 b1      (just these)
// The test files aren't in the repo (see tools/verify.py for where they come from). Missing ones
// are listed and never count as passes; with FROM0_STRICT=1 any missing file is a failure.
import { readFileSync, existsSync } from "fs";
import { CPU, TABLE, hex } from "../src/cpu.js";

class TestBus {
  constructor() { this.mem = new Uint8Array(65536); this.log = []; }
  read(a) { const v = this.mem[a]; this.log.push([a, v, "read"]); return v; }
  write(a, v) { this.mem[a] = v; this.log.push([a, v, "write"]); }
}

const dir = new URL("./harte/", import.meta.url);
const only = process.argv.slice(2);
const ops = only.length ? only.map((s) => parseInt(s, 16)) : [...Array(256).keys()];
let pass = 0, fail = 0;
const missing = [];
const bad = [];

for (const op of ops) {
  const file = new URL(`${hex(op).toLowerCase()}.json`, dir);
  if (!existsSync(file)) { missing.push(file.pathname.replace(/^\/([A-Za-z]:)/, "$1")); continue; }
  const tests = JSON.parse(readFileSync(file, "utf8"));
  let opFail = 0, first = null;
  for (const t of tests) {
    const bus = new TestBus(), cpu = new CPU(bus), s = t.initial;
    cpu.lxaMagic = 0xee; // these tests captured a chip that uses 0xEE (see cpu.js)
    cpu.pc = s.pc; cpu.sp = s.s; cpu.a = s.a; cpu.x = s.x; cpu.y = s.y; cpu.p = s.p;
    for (const [a, v] of s.ram) bus.mem[a] = v;
    cpu.step();
    // a JAMmed CPU reads $FFFF forever; the tests just capture a fixed window of that
    while (cpu.jammed && bus.log.length < t.cycles.length) cpu.step();
    const f = t.final, why = [];
    for (const r of ["pc", "a", "x", "y", "p"]) if (cpu[r] !== f[r]) why.push(`${r}=${hex(cpu[r])} want ${hex(f[r])}`);
    if (cpu.sp !== f.s) why.push(`sp=${hex(cpu.sp)} want ${hex(f.s)}`);
    for (const [a, v] of f.ram) if (bus.mem[a] !== v) why.push(`ram[${hex(a, 4)}]=${hex(bus.mem[a])} want ${hex(v)}`);
    const want = t.cycles.map((c) => c.join(",")).join(" "), got = bus.log.map((c) => c.join(",")).join(" ");
    if (want !== got) why.push(`cycles:\n      got  ${got}\n      want ${want}`);
    if (why.length) { opFail++; if (!first) first = `${t.name}: ${why.join("; ")}`; } else pass++;
  }
  fail += opFail;
  if (opFail) bad.push(`$${hex(op)} ${TABLE[op].name}.${TABLE[op].mode}: ${opFail} failed. first -> ${first}`);
}
for (const b of bad) console.log(b);
if (missing.length) console.log(`missing test files (${missing.length}):\n  ${missing.join("\n  ")}`);
console.log(`\n${pass} passed, ${fail} failed${missing.length ? `, ${missing.length} opcode files missing` : ""}`);
const strict = process.env.FROM0_STRICT === "1";
if (missing.length && strict) console.log("FROM0_STRICT=1: missing test files count as a failure");
process.exit(fail || (missing.length && strict) ? 1 : 0);
