#!/usr/bin/env node
// sprite0: the command you type.
//   sprite0                 game picker (arrows + enter, type to search)
//   sprite0 smb3            launch the best match straight away
//   sprite0 romdir <path>   set your ROM folder (sprite0 romdir = show it)
//   sprite0 list            print every game
//   sprite0 pack <game|all> turn .nes/.zip into .sp0 cartridges (name, year, box art, saves inside)
//   sprite0 test            run the whole test gauntlet
//   --aspect 4:3 | native   picture shape: TV-shaped (default) or square pixels. F3 flips it in-game
//   --region ntsc|pal|dendy force a TV system (normally the ROM header or the game's name decides)
//   --zapper-flashes hide|show  light gun games' black "hit check" frames: hidden (default) or shown
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, renameSync } from "fs";
import { join, basename, extname, dirname } from "path";
import { homedir } from "os";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";
import readline from "readline";
import { launch, ASPECTS } from "../app/native.js";
import { readCart, makeCart } from "../app/cart.js";

const HOME = join(homedir(), ".sprite0");
// Sprite0 used to be called HVC: move the old ~/.hvc folder (settings, saves, states) over once
const OLD_HOME = join(homedir(), ".hvc");
if (!existsSync(HOME) && existsSync(OLD_HOME)) { try { renameSync(OLD_HOME, HOME); } catch {} }
const CONFIG = join(HOME, "config.json");
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
mkdirSync(HOME, { recursive: true });

const config = existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, "utf8")) : {};
const saveConfig = () => writeFileSync(CONFIG, JSON.stringify(config, null, 2));

// ---------- the game library ----------
function scan(dir) {
  const out = [];
  const walk = (d) => {
    let names = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      if (n.startsWith(".")) continue; // .originals etc.
      const p = join(d, n);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p);
      else if (/\.(sp0|hvc)$/i.test(n)) { // .hvc = cartridges from before the rename
        try { const { meta } = readCart(p); out.push({ path: p, title: meta.title, meta, cart: true }); }
        catch { out.push({ path: p, title: cleanTitle(n), broken: true }); }
      } else if (/\.(nes|fds|zip)$/i.test(n)) out.push({ path: p, title: cleanTitle(n) });
    }
  };
  walk(dir);
  // if a game is there as both a .sp0 and a plain ROM, just show the .sp0
  const carts = new Set(out.filter((g) => g.cart).map((g) => g.title.toLowerCase()));
  return out.filter((g) => g.cart || !carts.has(g.title.toLowerCase())).sort((a, b) => a.title.localeCompare(b.title));
}
// "Super Mario Bros. 3 (USA) (Rev 1).nes" -> "Super Mario Bros. 3"
function cleanTitle(file) {
  return basename(file, extname(file)).replace(/\s*[\(\[].*?[\)\]]/g, "").replace(/\s+/g, " ").trim();
}
function words(title) { return title.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean); }
// how well does what you typed match a title? 0 = not at all
function score(query, title) {
  const q = query.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!q) return 1;
  const w = words(title);
  const flat = w.join("");
  // initials: "smb3" -> Super Mario Bros 3 (numbers count as a whole word)
  const initials = w.map((x) => (/^\d+$/.test(x) ? x : x[0])).join("");
  if (initials === q) return 100;
  if (flat === q) return 95;
  if (initials.startsWith(q)) return 80;
  if (flat.startsWith(q)) return 70;
  if (w.some((x) => x.startsWith(q))) return 60;
  if (flat.includes(q)) return 40;
  // letters in order ("zld" -> zelda)
  let i = 0; for (const c of flat) if (c === q[i]) i++;
  return i === q.length ? 10 : 0;
}
function search(games, q) {
  return games.map((g) => ({ g, s: score(q, g.title) })).filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.g.title.localeCompare(b.g.title)).map((x) => x.g);
}

// ---------- the terminal picker ----------
function picker(games, startQuery = "") {
  return new Promise((resolve) => {
    let q = startQuery, sel = 0, top = 0;
    const out = process.stdout;
    const rows = () => Math.max(5, (out.rows || 24) - 6);
    const draw = () => {
      const list = search(games, q);
      sel = Math.min(sel, Math.max(0, list.length - 1));
      const h = rows();
      if (sel < top) top = sel;
      if (sel >= top + h) top = sel - h + 1;
      let s = "\x1b[2J\x1b[H\x1b[?25l";
      s += "\x1b[1;31m Sprite0\x1b[0m \x1b[2m— " + games.length + " games\x1b[0m\n";
      s += " search: " + q + "\x1b[7m \x1b[0m\n\n";
      if (!list.length) s += "\x1b[2m   nothing matches\x1b[0m\n";
      for (let i = top; i < Math.min(list.length, top + h); i++) {
        s += i === sel ? `\x1b[1;36m > ${list[i].title}\x1b[0m\n` : `   ${list[i].title}\n`;
      }
      s += "\n\x1b[2m ↑↓ move · enter play · type to search · esc quit\x1b[0m";
      out.write(s);
      return list;
    };
    let list = draw();
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    const done = (game) => {
      process.stdin.setRawMode(false); process.stdin.pause();
      process.stdin.removeListener("keypress", onKey);
      out.write("\x1b[2J\x1b[H\x1b[?25h");
      resolve(game);
    };
    const onKey = (str, key = {}) => {
      if (key.ctrl && key.name === "c") return done(null);
      if (key.name === "escape") return done(null);
      if (key.name === "return") return done(list[sel] || null);
      if (key.name === "up") sel = Math.max(0, sel - 1);
      else if (key.name === "down") sel = Math.min(list.length - 1, sel + 1);
      else if (key.name === "pageup") sel = Math.max(0, sel - rows());
      else if (key.name === "pagedown") sel = Math.min(list.length - 1, sel + rows());
      else if (key.name === "backspace") { q = q.slice(0, -1); sel = 0; top = 0; }
      else if (str && str.length === 1 && str >= " ") { q += str; sel = 0; top = 0; }
      list = draw();
    };
    process.stdin.on("keypress", onKey);
  });
}

// ---------- commands ----------
const args = process.argv.slice(2);
// --aspect 4:3 / --aspect native: picture shape. the last choice (also from F3 in the game) is remembered
let aspect = config.aspect;
const ai = args.findIndex((a) => a === "--aspect" || a.startsWith("--aspect="));
if (ai >= 0) {
  const v = args[ai].includes("=") ? args[ai].split("=")[1] : args[ai + 1];
  args.splice(ai, args[ai].includes("=") ? 1 : 2);
  if (!ASPECTS.includes(v)) { console.log(`--aspect can be: ${ASPECTS.join(" or ")}`); process.exit(1); }
  aspect = config.aspect = v; saveConfig();
}
// --region pal: run this game as a European (or Dendy) console, just for this launch
let region;
const ri = args.findIndex((a) => a === "--region" || a.startsWith("--region="));
if (ri >= 0) {
  region = (args[ri].includes("=") ? args[ri].split("=")[1] : args[ri + 1] || "").toLowerCase();
  args.splice(ri, args[ri].includes("=") ? 1 : 2);
  if (!["ntsc", "pal", "dendy"].includes(region)) { console.log("--region can be: ntsc, pal or dendy"); process.exit(1); }
}
// --zapper-flashes show / hide: remembered like --aspect
const zi = args.findIndex((a) => a === "--zapper-flashes" || a.startsWith("--zapper-flashes="));
if (zi >= 0) {
  const v = args[zi].includes("=") ? args[zi].split("=")[1] : args[zi + 1];
  args.splice(zi, args[zi].includes("=") ? 1 : 2);
  if (v !== "show" && v !== "hide") { console.log("--zapper-flashes can be: hide or show"); process.exit(1); }
  config.zapperFlashes = v; saveConfig();
}
const [cmd, ...rest] = args;

function needRomdir() {
  if (config.romdir && existsSync(config.romdir)) return config.romdir;
  console.log("no ROM folder set yet. run:\n  sprite0 romdir \"C:\\path\\to\\your\\nes\\games\"");
  process.exit(1);
}

async function play(game) {
  if (!game) return;
  console.log(`starting ${game.title}...`);
  const onAspect = (a) => { config.aspect = a; try { saveConfig(); } catch {} };
  try { await launch(game, HOME, ROOT, { aspect, onAspect, region, zapperFlashes: config.zapperFlashes }); }
  catch (e) { console.log(`couldn't start it: ${e.message}`); process.exit(1); }
}

if (cmd === "romdir") {
  if (!rest.length) console.log(config.romdir ? config.romdir : "not set");
  else {
    const dir = rest.join(" ");
    if (!existsSync(dir)) { console.log(`that folder doesn't exist: ${dir}`); process.exit(1); }
    config.romdir = dir; saveConfig();
    console.log(`ROM folder set: ${dir} (${scan(dir).length} games)`);
  }
} else if (cmd === "list") {
  for (const g of scan(needRomdir())) console.log(g.title);
} else if (cmd === "pack") {
  const dir = needRomdir();
  const q = rest.join(" ");
  const plain = scan(dir).filter((g) => !g.cart && !/\.fds$/i.test(g.path)); // (disk games stay plain .fds files)
  const todo = !q || q === "all" ? plain : search(plain, q).slice(0, 1);
  if (!todo.length) { console.log(q ? `no plain ROM matches "${q}"` : "everything's already a .sp0"); process.exit(0); }
  const originals = join(dir, ".originals");
  mkdirSync(originals, { recursive: true });
  for (const g of todo) {
    const out = join(dirname(g.path), basename(g.path, extname(g.path)) + ".sp0");
    try {
      const { meta, cover } = await makeCart(g.path, out, HOME);
      renameSync(g.path, join(originals, basename(g.path))); // keep the original, out of the list
      const info = [meta.year, meta.publisher].filter(Boolean).join(", ");
      console.log(`packed ${meta.title}${info ? ` (${info})` : ""}${cover ? " + box art" : ""}`);
    } catch (e) { console.log(`couldn't pack ${g.title}: ${e.message}`); }
  }
  console.log(`originals kept in ${originals}`);
} else if (cmd === "test") {
  const r = spawnSync(process.execPath, [join(ROOT, "test", "suite.js"), ...rest], { stdio: "inherit" });
  process.exit(r.status ?? 1);
} else if (cmd === "help" || cmd === "--help" || cmd === "-h") {
  console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 11).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
} else {
  const games = scan(needRomdir());
  if (!games.length) { console.log(`no .nes, .fds or .zip files in ${config.romdir}`); process.exit(1); }
  if (!cmd) await play(await picker(games));
  else {
    const q = [cmd, ...rest].join(" ");
    const hits = search(games, q);
    if (!hits.length) console.log(`no game matches "${q}". try just: sprite0`);
    else if (hits.length === 1 || score(q, hits[0].title) > score(q, hits[1].title)) await play(hits[0]);
    else await play(await picker(games, q)); // tie: let them pick
  }
}
