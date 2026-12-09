# Sprite0

> Part of **[fROM0](https://github.com/SamuelArther/fROM0)**, Samuel's family of from-scratch emulators: every console, built from zero. Website: https://samuelarther.github.io/fROM0/ · Status: **Beta** (playable, still closing its last gaps)

A from-scratch, cycle-accurate NES emulator, written in JavaScript by Samuel.

The goal: the most **stable**, **reliable**, **accurate** and **simple** NES emulator out there, proven by
heavy testing instead of guesswork. Every part is our own code. No other emulator's code is used.

The name comes from **sprite zero hit**, the famous NES trick: the graphics chip flags the moment it draws
sprite 0 over the background, and games like Super Mario Bros. use it to split the screen so the status bar
stays still while the level scrolls. (Sprite0 used to be called HVC; older `.hvc` cartridges and save states still work.)

## What it does

- **Type `sprite0` and play.** A game picker in your terminal: arrow keys and Enter, or type to search.
- **`sprite0 smb3`** jumps straight into a game. It understands initials and partial names.
- **A real Windows program.** Sprite0 draws its own window with Windows' built-in graphics, sound and
  controller support. No browser, no SDL, no extra runtime.
- **Feels like a PC port.** Fills the window at the right TV shape, trims the edges an old TV would hide
  (so scrolling glitches like SMB3's stay off-screen), and stays locked to your screen's refresh.
- **Save states.** F5 saves, F9 loads. Save states from older Sprite0 versions keep loading in newer ones.
- **Battery saves.** Games like Zelda II save like the real cartridge, crash-safe.
- **Famicom Disk System.** `.fds` disk games boot through a Disk System BIOS, with the drive,
  disk saves and the FDS sound channel emulated. F6 flips the disk to the next side. Nintendo's BIOS
  isn't included: if you have your own dump, put it at `~/.sprite0/bios/disksys.rom` and Sprite0 uses
  it. Without it, Sprite0 uses its own BIOS (`src/fdsbios.js`), written from scratch from the public
  documentation: every documented routine at its documented address, our own font and boot screen.
  Sprite0 tells you which one it's using. How it was made clean-room: [CLEANROOM.md](CLEANROOM.md).
- **NTSC, PAL and Dendy.** European games run on a PAL console's timing (50 frames a second, slower CPU,
  its own sound tables, taller frame) and Russian famiclone games on Dendy timing. The NES 2.0 header
  decides; older headers fall back to the game's name ("(Europe)") and otherwise NTSC.
- **Famicom expansion sound.** VRC6, VRC7 (FM synth), Namco 163, Sunsoft 5B, MMC5 and FDS audio, each
  level-matched to recordings of real hardware.
- **Xbox controllers** work out of the box.
- **`.sp0` cartridges** bundle a game with its name, year, publisher, box art and saves in one file
  (see below).

## Install

**Download the beta:** a ready-to-run Windows zip (Node.js is inside, nothing to install) is on the [Releases page](https://github.com/SamuelArther/Sprite0/releases). Unzip it and run `sprite0` in that folder. To run it from source instead:

You need [Node.js](https://nodejs.org) on Windows.

```
git clone https://github.com/SamuelArther/Sprite0
cd Sprite0
npm install
npm link
```

Then tell Sprite0 where your games are:

```
sprite0 romdir "C:\Games\NES"
sprite0
```

Sprite0 doesn't come with any games. Use ROMs you've dumped from your own cartridges.

## Commands

| Command | What it does |
| --- | --- |
| `sprite0` | Open the game picker |
| `sprite0 <name>` | Start a game by name or initials (`sprite0 smb3`, `sprite0 zelda`) |
| `sprite0 romdir <folder>` | Set your game folder (`sprite0 romdir` on its own shows it) |
| `sprite0 list` | List every game |
| `sprite0 pack <game>` / `sprite0 pack all` | Turn `.nes` / `.zip` files into `.sp0` cartridges |
| `sprite0 test` | Run the test suite |
| `--region ntsc` / `pal` / `dendy` | Force a TV system for this launch (normally picked automatically) |
| `--aspect 4:3` / `--aspect native` | Picture shape (add to any game command). `4:3` (the default) is how a NES looked on a TV: pixels a bit wider than tall (8:7, or about 1.39 on a European PAL NES) with the TV's cut-off edges trimmed. `native` shows the raw 256x240 picture with square pixels. F3 flips it while playing, and Sprite0 remembers your pick in `~/.sprite0/config.json`. Screenshots and tests always use the raw pixels. |

## Controls

| Keyboard | Xbox controller | NES |
| --- | --- | --- |
| Arrow keys | D-pad / left stick | D-pad |
| X | B or Y | A |
| Z | A or X | B |
| Enter | Menu | Start |
| Right Shift | View | Select |

| Key | Does |
| --- | --- |
| F5 / F9 | Save state / load state |
| F2 | Reset |
| F3 | Picture shape: TV 4:3 or square pixels |
| F6 | Disk System games: flip the disk to the next side |
| Hold Tab | Fast-forward (4x) |
| Hold Backspace | Rewind (up to the last 10 seconds) |
| F7 | Plug the Zapper light gun into port 2 (or take it out) |
| F11 or Alt+Enter | Fullscreen |
| Esc | Quit |

**Zapper:** light gun games (Duck Hunt, Hogan's Alley, Wild Gunman...) get the Zapper automatically.
Aim with the mouse and left-click to shoot; right-click shoots away from the screen (how some games
reload). Like the real gun, it only "sees" bright spots right as the TV beam draws them, and a click
is a quick trigger pull (holding the button doesn't keep firing). When you shoot, these games flash a
black screen with white boxes for a frame so the gun can tell what it's aimed at. The game still gets
that frame exactly, but the window keeps showing the normal picture, so there's no flashing.
`--zapper-flashes show` brings the flashes back (`hide` is the default; Sprite0 remembers it).

## The `.sp0` cartridge format

A `.sp0` file is a digital cartridge: everything about one game in a single file.

| File inside | What it is |
| --- | --- |
| `cart.json` | Title, year, publisher, developer, region, ROM checksums, settings |
| `game.nes` | The ROM, untouched |
| `cover.png` | Box art (also used as the window and taskbar icon) |
| `save.sav` | The game's battery save |
| `quick.state` | Your F5 save state |

It's a normal zip underneath, so nothing is locked away. `sprite0 pack` fills in the details from public
game databases (and Wikipedia when those are missing). Your original files are kept in a `.originals`
folder.

## Accuracy and testing

Sprite0 is tested against the same community test programs other emulator developers use:

- **CPU:** passes `nestest` line-for-line, and all **2,560,000** of Tom Harte's single-step tests
  (every opcode, every bus cycle, including the unofficial ones).
- **PPU, APU and timing:** blargg's test ROMs and others (sprite 0 hit, sprite overflow, VBL/NMI timing,
  open bus, OAM, length counters, IRQ timing, DMC, PAL APU and more), plus Holy Mapperel for cartridges.
- **Save states:** every state is checked to replay pixel-for-pixel, and an old-format state is kept
  forever to make sure it still loads.

### Scoreboard

| Test | Result |
| --- | --- |
| nestest | passes |
| Tom Harte CPU tests | 2,560,000 / 2,560,000 |
| Test ROM suite (`test/suite.js`) | 144 pass, 0 fail (+12 that only draw something to look at) |
| AccuracyCoin (147 tests on one cartridge) | 147 / 147 |
| Mapper checks (`test/mappers.js`) | 226 / 226 |
| Expansion audio levels vs real hardware | 8 / 8 |
| Famicom Disk System | 30 / 30 |
| Sprite0's own FDS BIOS (boot, disk load/write, every documented routine) | 107 / 107 |
| NTSC / PAL / Dendy timing | 28 / 28 |
| Zapper + light gun games, rewind, fast-forward | 14 / 14 and 18 / 18 |
| Real Duck Hunt with the Zapper (your own cartridge dump, skipped without it) | 14 / 14 |
| Old save states still load | passes |

AccuracyCoin passes as a composite (NTSC) 2C02, the PPU in an American NES, including the deep internals:
the PPU's 2-dot memory reads colliding with `$2007` reads and `$2006` writes, and the sprite pixel that lands
at x=0 on scanline 0 every other frame.

How it works:

- The CPU runs **one bus cycle at a time**, including the dummy reads and writes real hardware does.
- The PPU draws **one dot at a time**, kept in sync with the CPU on the console's master clock.
- The APU has all 5 sound channels, the frame counter, DMC DMA, and the real console's non-linear mixer
  and filters.
- Colors come from simulating the NTSC video signal, not a fixed palette.

## Supported cartridges (mappers)

64 mapper numbers, covering nearly every licensed NES and Famicom game:

| Family | Mappers |
| --- | --- |
| Nintendo | NROM (0), MMC1 (1, incl. SOROM/SXROM RAM banking), UxROM (2), CNROM (3), MMC3 (4), MMC5 (5, with ExRAM, split screen and its sound), AxROM (7), MMC2 (9), MMC4 (10), CPROM (13), TxSROM (118), TQROM (119) |
| Konami | VRC1 (75), VRC2/VRC4 (21, 22, 23, 25), VRC3 (73), VRC6 (24, 26, with its 2 pulse + sawtooth sound), VRC7 (85, with its 6-channel FM synth) |
| Namco | 129/163 (19, with its wavetable sound), 175/340 (210), 108 (206) and its board variants (76, 88, 95, 154) |
| Sunsoft | Sunsoft-1 (184), Sunsoft-2 (89, 93), Sunsoft-3 (67), Sunsoft-4 (68, ROM nametables), FME-7 / 5B (69, with the 5B's tones, noise and envelope) |
| Bandai | FCG-1/2, LZ93D50 with 24C01/24C02 save EEPROM (16, 159), Famicom Jump II (153), 74161 boards (70, 152) |
| Taito | TC0190 (33), TC0690 (48), X1-005 (80, 207), X1-017 (82) |
| Irem | G-101 (32), H3001 (65), 74161 (78), TAM-S1 (97) |
| Jaleco | SS88006 (18), JF-13 (86), JF-17/JF-19 (72, 92), 87, JF-11/14 (140) |
| Others | Color Dreams (11), BNROM / NINA-001 (34), GxROM (66), Camerica (71), Camerica Quattro (232), NINA-03/06 (79), Tengen RAMBO-1 (64), UN1ROM (94), Nichibutsu (180), CNROM copy protection (185) |

NES 2.0 headers are read too (RAM sizes, submappers). A game that needs one Sprite0 doesn't have yet
shows a clear message instead of crashing.

## Project layout

```
bin/sprite0.js    the sprite0 command and game picker
app/              the Windows side: window, sound, controllers (win32.js), cartridges (cart.js)
src/              the emulator itself: cpu, ppu, apu, bus, save states, and the cartridge chips
                  (mappers.js + mapper-base.js, konami.js, namco.js, boards.js)
test/             test runners (nestest, Harte, test ROM suite, save states)
```

## The fROM0 family

Sprite0 is the first of the **[fROM0](https://github.com/SamuelArther/fROM0)** emulators, one for every retro console. Each one is named after a
piece of its console's hardware:

| Emulator | Console | Named after |
| --- | --- | --- |
| **Nintendo** | | |
| **Sprite0** | NES | the PPU's sprite 0 hit |
| **Mode7** | SNES | the SNES's rotating, scaling background mode |
| **DMG0** | Game Boy / Game Boy Color | DMG-01, the original Game Boy (and its boot ROM) |
| **Mode3** | Game Boy Advance | the GBA's 240x160 15-bit direct-color bitmap mode |
| **NUS0** | Nintendo 64 | NUS-001, the N64's model number (Nintendo Ultra Sixty-four) |
| **Sega** | | |
| **PSG0** | Master System / Game Gear | the SN76489 PSG sound chip |
| **VA6** | Genesis / Mega Drive | the VA6 Model 1 motherboard revision |
| **ASIC0** | Sega CD / Mega-CD | its custom rotation/scaling ASIC |
| **Quad0** | Saturn | its quadrilateral (four-cornered) rendering |
| **PVR2** | Dreamcast | the PowerVR2 tile-based deferred GPU |
| **PlayStation** | | |
| **PSXP** (PSXperience) | PlayStation | the PSX |
| **GS2** | PlayStation 2 | the PS2's Graphics Synthesizer |

## How it's made

**Samuel is the author.** fROM0 and everything in it are his ideas: which consoles to build and in what order, the rules (every accuracy test must pass, a clean-room BIOS, no ROMs in the repo, sharp pixels, own-view netplay), the features, and the design. He reviews the results and catches the bugs.

The code is written with **[Claude Code](https://claude.com/claude-code)** (AI coding agents) working under his rules. A change only lands when the full test suite passes in a clean copy of the code. For the whole mission, see the **[fROM0 README](https://github.com/SamuelArther/fROM0#readme)**.

## License

**GPL-3.0** (see [LICENSE](LICENSE)). You're free to use, study, share and change it. If you share a version built on it, it has to stay under the GPL with its full source code, and it has to keep the "© fROM0, Samuel Arther 2026" copyright. Nobody can turn it into a closed-source product or pass it off as their own. Test ROMs under `test/roms/` belong to their authors and keep their own licenses.

---

© fROM0, Samuel Arther 2026
