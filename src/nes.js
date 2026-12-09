// NES: wires every chip together and keeps them in sync.
//
// Timing is done on the "master clock" (21.477 MHz on NTSC):
//   1 CPU cycle = 12 master clocks, 1 PPU dot = 4 master clocks.
// Each CPU cycle is split around its bus access (5+7 for reads, 7+5 for writes),
// and the PPU catches up before and after. That's what makes races like
// "reading $2002 on the exact dot vblank starts" come out like real hardware.
import { loadROM } from "./cartridge.js";
import { createMapper } from "./mappers.js";
import { isFdsImage, loadFDS, FDS } from "./fds.js";
import { REGIONS } from "./region.js";
import { Bus } from "./bus.js";
import { CPU } from "./cpu.js";
import { PPU } from "./ppu.js";
import { APU } from "./apu.js";
import { Controller, Zapper } from "./controller.js";

export class NES {
  // opts.bios: the Famicom Disk System BIOS (8KB), needed only for .fds disk images
  // opts.region: "ntsc" / "pal" / "dendy" to force a TV system. otherwise the ROM header decides,
  //   and when the header doesn't say, opts.regionHint (from the game's name or a game database), else NTSC
  constructor(romBytes, opts = {}) {
    if (isFdsImage(romBytes)) { this.cart = loadFDS(romBytes, opts.bios); this.mapper = new FDS(this.cart); }
    else { this.cart = loadROM(romBytes); this.mapper = createMapper(this.cart); }
    this.region = REGIONS[opts.region] ? opts.region : this.cart.region || (REGIONS[opts.regionHint] ? opts.regionHint : "ntsc");
    const R = this.timing = REGIONS[this.region];
    // each CPU cycle is split around its bus access (NTSC: 5 master clocks before a read, 7 after)
    const readEarly = Math.round((R.cpuDiv * 5) / 12), writeEarly = R.cpuDiv - readEarly;
    const ppuDiv = R.ppuDiv;
    this.ppuDiv = ppuDiv;
    this.bus = new Bus(this.mapper);
    this.cpu = new CPU(this.bus);
    this.ppu = new PPU(this.mapper);
    this.apu = new APU();
    this.ppu.setRegion(R); this.apu.setRegion(R);
    this.cpu.dmc = this.apu.dmaPort();
    this.pads = [new Controller(), new Controller()];
    Object.assign(this.bus, { ppu: this.ppu, apu: this.apu, cpu: this.cpu, pads: this.pads });

    this.mapper.cpuCycles = () => this.cpu.cycles;
    this.mapper.ppuTime = () => this.ppu.totalDots;
    this.mapper.ppu = this.ppu; // for chips that watch the PPU (MMC5)
    const mapperClock = !!this.mapper.cpuClock; // cycle-counting carts (FME-7 IRQ, MMC5, expansion audio)
    if (this.mapper.audioOut) this.apu.extAudio = () => this.mapper.audioOut();
    this.masterClock = 0;
    this.ppuClock = 0;
    const nes = this;
    this.cpu.clock = {
      startCycle(isRead) { nes.masterClock += isRead ? readEarly : writeEarly; nes.runPpu(); },
      endCycle(isRead) {
        nes.masterClock += isRead ? writeEarly : readEarly; nes.runPpu();
        nes.apu.clock();
        if ((nes.apu.cycle & 1) === 0) nes.bus.updateOutPins(); // a get cycle just ended
        if (mapperClock) nes.mapper.cpuClock();
        nes.cpu.nmiLine = nes.ppu.nmiOut;
        // the frame counter's IRQ reaches the CPU one cycle after its flag is set (the DMC's right away)
        nes.cpu.irqLine = (nes.mapper.irq ? 1 : 0) | (nes.frameIrqOut || nes.apu.dmc.irq ? 2 : 0);
        nes.frameIrqOut = nes.apu.frameIrq && !nes.apu.irqInhibit;
      },
    };
    this.cpu.reset();
  }

  runPpu() {
    const to = this.masterClock - 1;
    const d = this.ppuDiv;
    while (this.ppuClock + d <= to) { this.ppuClock += d; this.ppu.tick(); }
  }

  // the reset button (not power cycle): RAM keeps its contents
  // plug the Zapper light gun into controller port 2 (false = put the normal controller back)
  plugZapper(on = true) {
    if (!this.pad2) this.pad2 = this.pads[1];
    if (!this.zapper) this.zapper = new Zapper(this.ppu);
    this.pads[1] = on ? this.zapper : this.pad2; // the bus shares this same list
    return this.zapper;
  }

  reset() { this.ppu.reset(); this.apu.reset(); if (this.mapper.reset) this.mapper.reset(); this.cpu.reset(); }

  // run until the PPU finishes a frame (start of vblank)
  runFrame() {
    this.ppu.frameDone = false;
    let guard = 0;
    while (!this.ppu.frameDone) {
      this.cpu.step();
      if (++guard > 200000) break; // rendering off + jammed CPU etc: never hang the app
    }
  }
}
