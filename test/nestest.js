// Runs nestest.nes (a famous CPU test ROM) and compares our CPU, instruction by
// instruction, against a log from a known-perfect emulator.
// run:  node test/nestest.js
import { readFileSync } from "fs";
import { loadROM } from "../src/cartridge.js";
import { Bus } from "../src/bus.js";
import { createMapper } from "../src/mappers.js";
import { CPU, hex } from "../src/cpu.js";

const dir = new URL("./roms/", import.meta.url);
const cart = loadROM(new Uint8Array(readFileSync(new URL("nestest.nes", dir))));
const log = readFileSync(new URL("nestest.log", dir), "utf8").trim().split(/\r?\n/);

const bus = new Bus(createMapper(cart));
const cpu = new CPU(bus);
cpu.pc = 0xc000; // "automation mode" start address for nestest
cpu.sp = 0xfd;
cpu.cycles = 7;

const state = () =>
  `${hex(cpu.pc, 4)} A:${hex(cpu.a)} X:${hex(cpu.x)} Y:${hex(cpu.y)} P:${hex(cpu.p)} SP:${hex(cpu.sp)} CYC:${cpu.cycles}`;

for (let i = 0; i < log.length; i++) {
  const m = log[i].match(/^(\w{4}).*?(A:\w\w X:\w\w Y:\w\w P:\w\w SP:\w\w).*CYC:(\d+)/);
  const want = `${m[1]} ${m[2]} CYC:${m[3]}`;
  const got = state();
  if (got !== want) {
    console.log(`MISMATCH on line ${i + 1} of ${log.length}`);
    if (i > 0) console.log(`  previous: ${log[i - 1]}`);
    console.log(`  expected: ${want}`);
    console.log(`  got:      ${got}`);
    process.exit(1);
  }
  cpu.step();
}
const err = (bus.read(2) << 8) | bus.read(3);
console.log(`all ${log.length} instructions match the reference log ✔`);
console.log(err === 0 ? "nestest says: CPU PASSED" : `nestest error code: $${hex(err, 4)}`);
