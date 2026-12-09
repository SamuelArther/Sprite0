# Clean-room record: Sprite0's Famicom Disk System BIOS

This file says how Sprite0's own FDS BIOS was made, what it was written from, and how it was
checked, so anyone can judge for themselves that it's clean-room.

## What it is

Famicom Disk System games need a BIOS: an 8 KB ROM in the Disk System's RAM adapter
($E000-$FFFF). It boots the disk, and games call its routines to load and save files, read the
controllers, write to video memory, wait for timing, and so on.

`src/fdsbios.js` builds Sprite0's own version of that ROM. It's written in 6502 assembly and
assembled by Sprite0's own small assembler (`src/asm6502.js`). It:

- boots a disk and hands over to the game
- loads and writes disk files, and reports the documented error numbers
- has every documented routine at its documented address (games jump straight to those
  addresses, so they have to match), changing only the registers and RAM the documentation says
  each one changes
- has its own font at $E000 and its own boot screen (no Nintendo logo, no license screen)

If you have your own dump of Nintendo's BIOS at `~/.sprite0/bios/disksys.rom`, Sprite0 uses that
by default. Sprite0's BIOS is the fallback, and Sprite0 tells you which one it's using. Nintendo's
BIOS is not in this repository and never will be.

## What it was written from

Public documentation of what the BIOS does, from the nesdev wiki:

- **"FDS BIOS"**: the entry points and their addresses, each routine's inputs and outputs, which
  registers and RAM each one changes, the vectors, the reset flags and the error numbers
- **"FDS disk format"**: how files and blocks are laid out on a disk
- **"Family Computer Disk System"**: the hardware the BIOS talks to (the drive and its registers)

The documentation doesn't cover everything. The gaps were filled by watching what games do, and
each guess is marked as one in the header of `src/fdsbios.js` ("Guesses"): a few entry points in
the middle of routines that some games call, what FileMatchTest reads, what the IRQ handlers do,
and the punctuation tiles in the font.

## What was never done

- Nintendo's BIOS was never disassembled or decompiled.
- Its code and data were never read, looked at or copied. Every routine is our own, the font is
  our own drawing, and the boot screen is our own.
- The tools used to study game code during this work only disassemble the game's own memory.
  They read the whole BIOS area ($E000 and up) as zeros, so they can't show BIOS code.

## How Nintendo's BIOS was used: only as a black box

Games depend on how long BIOS calls take, so matching only the documented results isn't enough.
To match the timing, Nintendo's BIOS (Samuel's own dump, never committed) was run inside Sprite0
as a black box:

- Call a routine, count the CPU cycles from the call to the return, try other inputs, and work
  out how the count grows (so much per byte, per tile, per row...). Ours was then padded to take
  the same time. The same was done for the moment the BIOS hands over to the game and for when
  the disk routines talk to the drive.
- Only timings and results were observed (cycle counts, RAM, the picture, what a game sees),
  never the instructions themselves.

One routine doesn't match: UploadObject leaves the same results as Nintendo's, but its timing is
only close (within about 30-60 cycles for small objects). The header of `src/fdsbios.js` explains
why.

The same black-box idea is used to compare whole games: run a game on both BIOSes and compare
RAM and pictures.

## How it was checked

As of the commit that added it (dc95e5e, 2026-12-09) and the code on `main`:

- `node test/fdsbios.js`: **107 of 107** checks pass. They cover the assembler, every documented
  entry point being at its address, the reset/NMI/IRQ vectors, each routine changing only what
  it's documented to change, the cycle counts, booting, and loading and writing files on a test
  disk built inside the test (so it needs nothing from outside the repository). With your own
  BIOS dump present, it also checks that `db_fds` (a Disk System test program in `test/roms`)
  ends up with the same RAM and the same picture on both BIOSes.
- `node test/fds.js`: **30 of 30** Disk System checks pass.
- Real disk games: when the BIOS was added it had been checked against **57** real disk games on
  both BIOSes (using Samuel's own disk images and BIOS dump, which aren't in the repository).
  Checking the rest of the library is still going on, and a test for it is still being written.

## The rule for AI agents

Sprite0's code is written by AI coding agents (Claude Code) working under Samuel's rules. For
clean-room code the rule is: **an agent writing clean-room code is never given the real BIOS
bytes or a disassembly of it as input.** It gets the public documentation and black-box results
only.

---

© fROM0, Samuel Arther 2026
