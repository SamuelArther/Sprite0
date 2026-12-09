// Cartridge: reads a .nes file (iNES or NES 2.0 format) and pulls out the game data.
//
// A .nes file is a 16-byte header, then PRG ROM (the game's code),
// then CHR ROM (the game's graphics tiles).
// NES 2.0 is the newer header: same layout, plus exact RAM sizes and a "submapper"
// number for boards that share a mapper number but behave a little differently.

export function loadROM(bytes) {
  // every .nes file starts with "NES" + 0x1A
  if (bytes[0] !== 0x4e || bytes[1] !== 0x45 || bytes[2] !== 0x53 || bytes[3] !== 0x1a) {
    throw new Error("not a .nes file");
  }
  const flags6 = bytes[6];
  const flags7 = bytes[7];
  const nes2 = (flags7 & 0x0c) === 0x08;
  let prgBanks = bytes[4]; // how many 16KB chunks of code
  let chrBanks = bytes[5]; // how many 8KB chunks of graphics
  if (nes2) { prgBanks |= (bytes[9] & 0x0f) << 8; chrBanks |= (bytes[9] & 0xf0) << 4; }

  // the mapper is the chip on the cartridge that swaps memory around.
  // mapper 0 (NROM) = no swapping. SMB1, Donkey Kong, etc.
  // old dumps sometimes have junk (like "DiskDude!") in bytes 7-15; then only trust the low nibble
  const junk = !nes2 && (bytes[12] | bytes[13] | bytes[14] | bytes[15]) !== 0;
  let mapper = (junk ? 0 : flags7 & 0xf0) | (flags6 >> 4);
  let submapper = 0;
  if (nes2) { mapper |= (bytes[8] & 0x0f) << 8; submapper = bytes[8] >> 4; }

  // how the 2 background screens are arranged
  const mirroring = flags6 & 8 ? "four" : flags6 & 1 ? "vertical" : "horizontal";

  // RAM sizes (NES 2.0 only; 0 = none, -1 = header doesn't say)
  const shiftSize = (n) => (n ? 64 << n : 0);
  const prgRamSize = nes2 ? shiftSize(bytes[10] & 15) + shiftSize(bytes[10] >> 4) : -1;
  const chrRamSize = nes2 ? shiftSize(bytes[11] & 15) + shiftSize(bytes[11] >> 4) : -1;

  let offset = 16 + (flags6 & 4 ? 512 : 0); // skip the "trainer" if there is one
  const prg = bytes.slice(offset, offset + prgBanks * 16384);
  offset += prgBanks * 16384;
  const chr = chrBanks ? bytes.slice(offset, offset + chrBanks * 8192) : new Uint8Array(Math.max(8192, chrRamSize));

  const battery = !!(flags6 & 2); // has a save battery (Zelda, Final Fantasy...)
  // which TV system the game is for. NES 2.0 says it exactly (byte 12: NTSC, PAL, either, Dendy);
  // old headers have a PAL bit (byte 9) that's rarely set, so null = "the header doesn't really know"
  const region = nes2 ? ["ntsc", "pal", "ntsc", "dendy"][bytes[12] & 3] : !junk && bytes[9] & 1 ? "pal" : null;
  return { prg, chr, chrIsRAM: chrBanks === 0, mapper, submapper, nes2, mirroring, battery, prgRamSize, chrRamSize, region };
}
