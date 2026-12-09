// load a ROM from disk: plain .nes / .fds, or the first .nes / .fds inside a .zip
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { inflateRawSync } from "zlib";
import { readZipNode } from "../src/zip.js";
import { isFdsImage } from "../src/fds.js";

export function loadRomFile(path) {
  const raw = new Uint8Array(readFileSync(path));
  if (/\.zip$/i.test(path)) return readZipNode(raw, inflateRawSync).bytes;
  return raw;
}

// Famicom Disk System games need the disk system's BIOS ROM, which is Nintendo's and isn't
// included. If you own a Disk System, dump it and put it at ~/.sprite0/bios/disksys.rom
export const biosPath = (home) => join(home, "bios", "disksys.rom");
export function loadBios(home, rom) {
  if (!isFdsImage(rom)) return undefined;
  const p = biosPath(home);
  if (!existsSync(p)) {
    throw new Error(`this is a Famicom Disk System game, and those need the Disk System's BIOS ROM.\n` +
      `  Sprite0 doesn't include it (it's Nintendo's). Put your own dump of it here:\n    ${p}`);
  }
  return new Uint8Array(readFileSync(p));
}
