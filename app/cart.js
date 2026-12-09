// .sp0: Sprite0's "digital cartridge" (called .hvc back when Sprite0 was named HVC; those still load).
// One file that holds everything about a game, like a real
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
  if (!files["cart.json"]) throw new Error("not a Sprite0 cartridge (no cart.json inside)");
  const meta = JSON.parse(new TextDecoder().decode(files["cart.json"]));
  if (meta.format > FORMAT) throw new Error("this cartridge was made by a newer Sprite0, update Sprite0 to play it");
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

// public game-info lists (who made it, what year), downloaded once and kept in ~/.sprite0/cache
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

// Backup for anything the game list doesn't know: the game's Wikipedia infobox.
const clean = (v) => v
  .replace(/<ref[^>]*\/>|<ref[^>]*>[\s\S]*?<\/ref>|<!--[\s\S]*?-->/g, "")
  .replace(/\{\{(?:ubl|plainlist|unbulleted list|flatlist)\s*\|([\s\S]*?)\}\}/gi, (_, x) => x.split("|")[0])
  .replace(/\{\{[^{}]*\}\}/g, "")
  .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1")
  .replace(/<br\s*\/?>|\*/g, "\n").split("\n").map((x) => x.trim()).filter(Boolean)[0] || "";
export async function wikiInfo(title) {
  const api = "https://en.wikipedia.org/w/api.php?format=json&origin=*&";
  // Wikipedia asks programs to go slow, so: a pause before each request, and back off if told to
  const get = async (q) => {
    for (let tryNo = 0; tryNo < 4; tryNo++) {
      await new Promise((r) => setTimeout(r, 1000 * 2 ** tryNo));
      const r = await fetch(api + q, { headers: { "user-agent": "Sprite0/1.0 (NES emulator, looks up game release info)" } });
      if (r.ok) { try { return JSON.parse(await r.text()); } catch {} }
    }
    return {};
  };
  const norm = (s) => s.toLowerCase().replace(/^the /, "").replace(/[^a-z0-9]/g, "");
  const found = await get("action=query&list=search&srlimit=5&srsearch=" + encodeURIComponent(`${title} NES video game`));
  // a page named exactly like the game goes first ("Super Mario Bros." before "Mario Bros.")
  const hits = (found.query?.search || []).sort((a, b) => (norm(b.title) === norm(title)) - (norm(a.title) === norm(title)));
  for (const hit of hits) {
    const page = await get("action=parse&prop=wikitext&page=" + encodeURIComponent(hit.title));
    const text = page.parse?.wikitext?.["*"] || "";
    if (!/\{\{Infobox video game/i.test(text)) continue;
    if (norm(hit.title.replace(/\s*\(.*\)$/, "")) !== norm(title) && !/Nintendo Entertainment System|\bNES\b/.test(text.slice(0, 6000))) continue;
    // infobox lines look like "| publisher = [[Nintendo]]" (a value can run over several lines)
    const lines = text.split("\n");
    const field = (name) => {
      const i = lines.findIndex((l) => l.replace(/\s/g, "").toLowerCase().startsWith("|" + name + "="));
      if (i < 0) return "";
      let v = lines[i].split("=").slice(1).join("=");
      for (let j = i + 1; j < lines.length && !/^\s*(\||\}\})/.test(lines[j]); j++) v += "\n" + lines[j];
      return v;
    };
    // the North American release year if it's listed, else the earliest year
    const rel = field("released");
    const na = rel.match(/\|\s*NA\s*\|[^|}]*?\b(19[89]\d)\b/);
    const years = (rel.match(/\b(19[89]\d)\b/g) || []).map(Number);
    const ok = (v) => (v && !/[{}'|]/.test(v) ? v : undefined); // skip anything that didn't parse cleanly
    return { publisher: ok(clean(field("publisher"))), developer: ok(clean(field("developer"))), releaseyear: na ? Number(na[1]) : years.length ? Math.min(...years) : undefined };
  }
  return {};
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
  if (!info.publisher || !info.releaseyear || !info.developer) {
    try { const w = await wikiInfo(title); info = { ...w, ...Object.fromEntries(Object.entries(info).filter(([, v]) => v)) }; } catch {}
  }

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
    packedBy: "Sprite0",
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
