// TV systems. The NES was sold in three main flavors that run at different speeds:
//   NTSC  (USA, Japan):  60 frames a second, 262 lines per frame.
//   PAL   (Europe, Australia): 50 frames a second, 312 lines, a slower CPU, and its own sound
//         timing tables (so the music plays at the right pitch on European TVs).
//   Dendy (the Russian/Eastern European famiclone): a PAL TV signal, but timed so NTSC games
//         run at almost full speed: the CPU is faster than PAL's and vblank starts 50 lines later.
// Everything comes from one "master" crystal; the CPU and PPU divide it down. (nesdev wiki: "Cycle reference chart")
const NTSC_NOISE = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068];
const PAL_NOISE = [4, 8, 14, 30, 60, 88, 118, 148, 188, 236, 354, 472, 708, 944, 1890, 3778];
const NTSC_DMC = [428, 380, 340, 320, 286, 254, 226, 214, 190, 160, 142, 128, 106, 84, 72, 54];
const PAL_DMC = [398, 354, 316, 298, 276, 236, 210, 198, 176, 148, 132, 118, 98, 78, 66, 50];
// frame counter steps, in CPU cycles: [1st quarter, 1st half, 2nd quarter, IRQ (4-step), last step (5-step)]
const NTSC_STEPS = [7457, 14913, 22371, 29828, 37281];
const PAL_STEPS = [8313, 16627, 24939, 33252, 41565];

export const REGIONS = {
  ntsc: { name: "NTSC", master: 21477272, cpuDiv: 12, ppuDiv: 4, lines: 262, vblankLine: 241, oddSkip: true,
    noise: NTSC_NOISE, dmc: NTSC_DMC, steps: NTSC_STEPS, pixelAspect: 8 / 7 },
  pal: { name: "PAL", master: 26601712, cpuDiv: 16, ppuDiv: 5, lines: 312, vblankLine: 241, oddSkip: false,
    noise: PAL_NOISE, dmc: PAL_DMC, steps: PAL_STEPS, pixelAspect: 1.3862, swapEmphasis: true },
  dendy: { name: "Dendy", master: 26601712, cpuDiv: 15, ppuDiv: 5, lines: 312, vblankLine: 291, oddSkip: false,
    noise: NTSC_NOISE, dmc: NTSC_DMC, steps: NTSC_STEPS, pixelAspect: 1.3862 },
};
for (const r of Object.values(REGIONS)) {
  r.cpuHz = r.master / r.cpuDiv;
  // frames per second: master clock / (master clocks per frame). NTSC skips a dot every other frame
  r.fps = r.master / (r.ppuDiv * 341 * r.lines - (r.oddSkip ? r.ppuDiv / 2 : 0));
}
