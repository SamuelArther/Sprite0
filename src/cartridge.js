// Cartridge: reads a .nes file (iNES format) and pulls out the game data.
//
// A .nes file is a 16-byte header, then PRG ROM (the game's code),
// then CHR ROM (the game's graphics tiles).

export function loadROM(bytes) {
  // every .nes file starts with "NES" + 0x1A
  if (bytes[0] !== 0x4e || bytes[1] !== 0x45 || bytes[2] !== 0x53 || bytes[3] !== 0x1a) {
    throw new Error("not a .nes file");
  }
  const prgBanks = bytes[4]; // how many 16KB chunks of code
  const chrBanks = bytes[5]; // how many 8KB chunks of graphics
  const flags6 = bytes[6];
  const flags7 = bytes[7];

  // the mapper is the chip on the cartridge that swaps memory around.
  // mapper 0 (NROM) = no swapping. SMB1, Donkey Kong, etc.
  const mapper = (flags7 & 0xf0) | (flags6 >> 4);

  // how the 2 background screens are arranged
  const mirroring = flags6 & 8 ? "four" : flags6 & 1 ? "vertical" : "horizontal";

  let offset = 16 + (flags6 & 4 ? 512 : 0); // skip the "trainer" if there is one
  const prg = bytes.slice(offset, offset + prgBanks * 16384);
  offset += prgBanks * 16384;
  const chr = chrBanks ? bytes.slice(offset, offset + chrBanks * 8192) : new Uint8Array(8192);

  const battery = !!(flags6 & 2); // has a save battery (Zelda, Final Fantasy...)
  return { prg, chr, chrIsRAM: chrBanks === 0, mapper, mirroring, battery };
}
