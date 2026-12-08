# HVC

A from-scratch, cycle-accurate NES emulator, written in JavaScript by Samuel.

The goal: the most **stable**, **reliable**, **accurate** and **simple** NES emulator out there, proven by
heavy testing instead of guesswork. Every part is our own code. No other emulator's code is used.

HVC is short for *Home Video Computer*, the original name of the Famicom.

## What it does

- **Type `hvc` and play.** A game picker in your terminal: arrow keys and Enter, or type to search.
- **`hvc smb3`** jumps straight into a game. It understands initials and partial names.
- **A real Windows program.** HVC draws its own window with Windows' built-in graphics, sound and
  controller support. No browser, no SDL, no extra runtime.
- **Feels like a PC port.** Fills the window at the right TV shape, trims the edges an old TV would hide
  (so scrolling glitches like SMB3's stay off-screen), and stays locked to your screen's refresh.
- **Save states.** F5 saves, F9 loads. Save states from older HVC versions keep loading in newer ones.
- **Battery saves.** Games like Zelda II save like the real cartridge, crash-safe.
- **Xbox controllers** work out of the box.
- **`.hvc` cartridges** bundle a game with its name, year, publisher, box art and saves in one file
  (see below).

## Install

You need [Node.js](https://nodejs.org) on Windows.

```
git clone https://github.com/SamuelArther/HVC
cd HVC
npm install
npm link
```

Then tell HVC where your games are:

```
hvc romdir "C:\Games\NES"
hvc
```

HVC doesn't come with any games. Use ROMs you've dumped from your own cartridges.

## Commands

| Command | What it does |
| --- | --- |
| `hvc` | Open the game picker |
| `hvc <name>` | Start a game by name or initials (`hvc smb3`, `hvc zelda`) |
| `hvc romdir <folder>` | Set your game folder (`hvc romdir` on its own shows it) |
| `hvc list` | List every game |
| `hvc pack <game>` / `hvc pack all` | Turn `.nes` / `.zip` files into `.hvc` cartridges |
| `hvc test` | Run the test suite |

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
| F11 or Alt+Enter | Fullscreen |
| Esc | Quit |

## The `.hvc` cartridge format

A `.hvc` file is a digital cartridge: everything about one game in a single file.

| File inside | What it is |
| --- | --- |
| `cart.json` | Title, year, publisher, developer, region, ROM checksums, settings |
| `game.nes` | The ROM, untouched |
| `cover.png` | Box art (also used as the window and taskbar icon) |
| `save.sav` | The game's battery save |
| `quick.state` | Your F5 save state |

It's a normal zip underneath, so nothing is locked away. `hvc pack` fills in the details from public
game databases (and Wikipedia when those are missing). Your original files are kept in a `.originals`
folder.

## Accuracy and testing

HVC is tested against the same community test programs other emulator developers use:

- **CPU:** passes `nestest` line-for-line, and all **2,560,000** of Tom Harte's single-step tests
  (every opcode, every bus cycle, including the unofficial ones).
- **PPU, APU and timing:** blargg's test ROMs and others (sprite 0 hit, sprite overflow, VBL/NMI timing,
  open bus, OAM, length counters, IRQ timing, DMC and more). Run `npm test` to see the current scoreboard.
- **Save states:** every state is checked to replay pixel-for-pixel, and an old-format state is kept
  forever to make sure it still loads.

How it works:

- The CPU runs **one bus cycle at a time**, including the dummy reads and writes real hardware does.
- The PPU draws **one dot at a time**, kept in sync with the CPU on the console's master clock.
- The APU has all 5 sound channels, the frame counter, DMC DMA, and the real console's non-linear mixer
  and filters.
- Colors come from simulating the NTSC video signal, not a fixed palette.

## Supported cartridges (mappers)

NROM (0), MMC1 (1), UxROM (2), CNROM (3), MMC3 (4), MMC5 (5, with its expansion sound), AxROM (7),
MMC2 (9), MMC4 (10), Color Dreams (11), BNROM / NINA-001 (34), GxROM (66), Sunsoft FME-7 / 5B (69),
Camerica (71), NINA-03/06 (79), Namco 108 (206). NES 2.0 headers are read too (RAM sizes, submappers).
A game that needs one HVC doesn't have yet shows a clear message instead of crashing.

## Project layout

```
bin/hvc.js        the hvc command and game picker
app/              the Windows side: window, sound, controllers (win32.js), cartridges (cart.js)
src/              the emulator itself: cpu, ppu, apu, mappers, bus, save states
test/             test runners (nestest, Harte, test ROM suite, save states)
```

## The family

HVC is the first of a set of emulators:

- **HVC**: NES
- **Mode7**: SNES
- **PSXP**: PlayStation
- **GBX**: Game Boy / Game Boy Color
- **AGB**: Game Boy Advance
- **GS2**: PlayStation 2

## License

Not decided yet.
