// load a ROM from disk: plain .nes, or the first .nes inside a .zip
import { readFileSync } from "fs";
import { inflateRawSync } from "zlib";
import { readZipNode } from "../src/zip.js";

export function loadRomFile(path) {
  const raw = new Uint8Array(readFileSync(path));
  if (/\.zip$/i.test(path)) return readZipNode(raw, inflateRawSync).bytes;
  return raw;
}
