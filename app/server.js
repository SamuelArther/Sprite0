// Starts a tiny local web server for one game and opens it in an Edge "app" window
// (no tabs, no address bar, just the game). The emulator runs in that window;
// this side only hands over the ROM and keeps the save file safe on disk.
import http from "http";
import { readFileSync, writeFileSync, existsSync, renameSync, mkdirSync } from "fs";
import { join, extname, resolve, sep, basename } from "path";
import { spawn } from "child_process";
import { inflateRawSync } from "zlib";
import { readZipNode } from "../src/zip.js";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json" };
const EDGE = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
];

export function loadRomFile(path) {
  const raw = new Uint8Array(readFileSync(path));
  if (/\.zip$/i.test(path)) return readZipNode(raw, inflateRawSync).bytes;
  return raw;
}

export function launch(game, home, root) {
  const rom = loadRomFile(game.path);
  const saveDir = join(home, "saves");
  mkdirSync(saveDir, { recursive: true });
  const saveFile = join(saveDir, game.title.replace(/[<>:"/\\|?*]/g, "_") + ".sav");

  return new Promise((resolvePromise, reject) => {
    let edge = null;
    const finish = () => { server.close(); if (edge && !edge.killed) edge.kill(); resolvePromise(); };

    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://x");
      const send = (code, body, type = "application/octet-stream") => { res.writeHead(code, { "content-type": type, "cache-control": "no-store" }); res.end(body); };
      try {
        if (url.pathname === "/") return send(200, readFileSync(join(root, "web", "index.html")), TYPES[".html"]);
        if (url.pathname === "/rom") return send(200, Buffer.from(rom));
        if (url.pathname === "/info") return send(200, JSON.stringify({ title: game.title }), TYPES[".json"]);
        if (url.pathname === "/save" && req.method === "GET") return existsSync(saveFile) ? send(200, readFileSync(saveFile)) : send(404, "");
        if (url.pathname === "/save" && req.method === "POST") {
          const chunks = [];
          req.on("data", (c) => chunks.push(c));
          req.on("end", () => {
            // write to a temp file then swap it in, so a crash mid-save can't wipe the old save
            writeFileSync(saveFile + ".tmp", Buffer.concat(chunks));
            renameSync(saveFile + ".tmp", saveFile);
            send(200, "ok", "text/plain");
          });
          return;
        }
        if (url.pathname === "/bye") { send(200, "bye", "text/plain"); setTimeout(finish, 100); return; }
        // static files, only from web/ and src/
        if (url.pathname.startsWith("/web/") || url.pathname.startsWith("/src/")) {
          const file = resolve(root, "." + decodeURIComponent(url.pathname));
          if (!file.startsWith(resolve(root) + sep)) return send(403, "no");
          if (existsSync(file)) return send(200, readFileSync(file), TYPES[extname(file)] || "application/octet-stream");
        }
        send(404, "not found", "text/plain");
      } catch (e) { send(500, String(e), "text/plain"); }
    });

    server.listen(0, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${server.address().port}/`;
      const exe = EDGE.find((p) => existsSync(p));
      if (!exe) { console.log(`Edge not found. open this in a browser: ${url}`); return; }
      edge = spawn(exe, [
        `--app=${url}`,
        `--user-data-dir=${join(home, "window")}`, // its own profile, so it's a separate window that closes cleanly
        "--window-size=816,800",
        "--no-first-run", "--no-default-browser-check",
        "--autoplay-policy=no-user-gesture-required", // sound starts without clicking first
        "--disable-features=Translate,msEdgeSidebarV2,msHubApps",
      ], { stdio: "ignore" });
      edge.on("exit", finish); // closing the window ends the command
      edge.on("error", reject);
    });
  });
}
