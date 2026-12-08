// .hvc: HVC's "digital cartridge". One file that holds everything about a game, like a real
// cart with its label and save battery:
//
//   cart.json   name, year, publisher, developer, region, system, ROM checksums, settings
//   game.nes    the ROM itself (untouched)
//   cover.png   box art (optional)
//   save.sav    the game's battery save (written as you play)
//   quick.state your F5 save state
//
// Under the hood it's a normal zip, so any zip tool can open it and nothing is locked away.
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from "fs";
import { join, basename, extname } from "path";
import { inflateRawSync, deflateRawSync, crc32 } from "zlib";
import { createHash } from "crypto";
import { readZipAll, writeZip } from "../src/zip.js";
import { loadRomFile } from "./rom.js";

export const FORMAT = 1;

export function readCart(path) {
  const files = readZipAll(new Uint8Array(readFileSync(path)), inflateRawSync);
  if (!files["cart.json"]) throw new Error("not an HVC cartridge (no cart.json inside)");
  const meta = JSON.parse(new TextDecoder().decode(files["cart.json"]));
  if (meta.format > FORMAT) throw new Error("this cartridge was made by a newer HVC, update HVC to play it");
  return { meta, files };
}

// rewrite the cart with some files changed. temp file + swap, so a crash can't corrupt it
export function updateCart(path, changes) {
  const { files } = readCart(path);
  for (const [name, data] of Object.entries(changes)) {
    if (data === null) delete files[name]; else files[name] = data;
  }
  writeFileSync(path + ".tmp", writeZip(files, deflateRawSync, crc32));
  renameSync(path + ".tmp", path);
}

// ---------- making a cart from a .nes / .zip ----------
const DB = "https://raw.githubusercontent.com/libretro/libretro-database/master/metadat";
const COVERS = "https://raw.githubusercontent.com/libretro-thumbnails/Nintendo_-_Nintendo_Entertainment_System/master/Named_Boxarts";
const SYS = "Nintendo - Nintendo Entertainment System.dat";

// public game-info lists (who made it, what year), downloaded once and kept in ~/.hvc/cache
async function gameInfoDb(home) {
  const cache = join(home, "cache");
  mkdirSync(cache, { recursive: true });
  const db = {};
  for (const field of ["publisher", "developer", "releaseyear"]) {
    const file = join(cache, `${field}.dat`);
    if (!existsSync(file)) {
      const r = await fetch(`${DB}/${field}/${encodeURIComponent(SYS)}`);
      if (!r.ok) continue;
      writeFileSync(file, await r.text());
    }
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/game \(\s*comment "([^"]*)"\s*(\w+) "?([^"\n]*)"?\s*rom \( crc (\w+) \)/g)) {
      const [, name, key, value, crc] = m;
      for (const k of [crc.toUpperCase(), "name:" + name]) (db[k] ??= { name })[key] = value;
      // also by plain title, preferring USA/World releases (for ROMs that aren't exact dumps)
      const t = "title:" + splitName(name).title.toLowerCase();
      if (!/\((Beta|Proto|Demo|Sample|Unl)|\[b\]/.test(name) && /\((USA|World)/.test(name) && (!db[t] || db[t].name === name)) (db[t] ??= { name })[key] = value;
    }
  }
  return db;
}

// "Super Mario Bros. 3 (USA)" -> title "Super Mario Bros. 3", region "USA"
function splitName(name) {
  const region = (name.match(/\((USA|Europe|Japan|World|USA, Europe|Japan, USA)[^)]*\)/) || [])[1] || "";
  let title = name.replace(/\s*[\(\[].*?[\)\]]/g, "").trim();
  title = title.replace(/^(.*?), (The|A|An)\b/, "$2 $1"); // "Simpsons, The - Bart..." -> "The Simpsons - Bart..."
  return { title, region };
}

export async function makeCart(srcPath, outPath, home, log = () => {}) {
  const rom = loadRomFile(srcPath);
  if (rom[0] !== 0x4e || rom[1] !== 0x45 || rom[2] !== 0x53) throw new Error("not an NES ROM");
  const body = rom.subarray(16); // the info lists use the checksum of the ROM without its 16-byte header
  const crc = (crc32(body) >>> 0).toString(16).toUpperCase().padStart(8, "0");
  const fileName = basename(srcPath, extname(srcPath));

  let info = {};
  try {
    const db = await gameInfoDb(home);
    info = db[crc] || db["name:" + fileName] || db["title:" + splitName(fileName).title.toLowerCase()] || {};
  } catch { log("  (offline: no game info)"); }
  const fullName = info.name || fileName;
  const { title, region } = splitName(fullName);

  const meta = {
    format: FORMAT,
    system: "nes",
    title,
    fullName,
    region: region || undefined,
    year: info.releaseyear ? Number(info.releaseyear) : undefined,
    publisher: info.publisher,
    developer: info.developer,
    rom: { file: "game.nes", crc32: crc, sha1: createHash("sha1").update(body).digest("hex") },
    settings: {},
    packedBy: "HVC",
  };

  const files = { "cart.json": new TextEncoder().encode(JSON.stringify(meta, null, 2)), "game.nes": rom };
  try {
    // box art site file names swap these characters for _
    const r = await fetch(`${COVERS}/${encodeURIComponent(fullName.replace(/[&*/:`<>?\\|"]/g, "_"))}.png`);
    if (r.ok) files["cover.png"] = new Uint8Array(await r.arrayBuffer());
  } catch {}
  writeFileSync(outPath + ".tmp", writeZip(files, deflateRawSync, crc32));
  renameSync(outPath + ".tmp", outPath);
  return { meta, cover: !!files["cover.png"] };
}
