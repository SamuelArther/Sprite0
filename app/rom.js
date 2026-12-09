// load a ROM from disk: plain .nes / .fds, or the first .nes / .fds inside a .zip
import { readFileSync, existsSync } from "fs";
import { join } from "path";
import { inflateRawSync } from "zlib";
import { readZipNode } from "../src/zip.js";
import { isFdsImage } from "../src/fds.js";
import { sprite0FdsBios } from "../src/fdsbios.js";

export function loadRomFile(path) {
  const raw = new Uint8Array(readFileSync(path));
  if (/\.zip$/i.test(path)) return readZipNode(raw, inflateRawSync).bytes;
  return raw;
}

// Famicom Disk System games need the disk system's BIOS ROM. Nintendo's isn't included: if you
// own a Disk System, dump it and put it at ~/.sprite0/bios/disksys.rom and Sprite0 uses it.
// Without it, Sprite0 uses its own built-in BIOS and says so (note() gets the message).
export const biosPath = (home) => join(home, "bios", "disksys.rom");
export function loadBios(home, rom, note = (m) => console.log(m)) {
  if (!isFdsImage(rom)) return undefined;
  const p = biosPath(home);
  if (!existsSync(p)) {
    note(`this is a Famicom Disk System game: using Sprite0's built-in disk BIOS.\n` +
      `  Nintendo's BIOS isn't included. If you have your own dump of it, put it here to use it instead:\n    ${p}`);
    return sprite0FdsBios();
  }
  return new Uint8Array(readFileSync(p));
}
