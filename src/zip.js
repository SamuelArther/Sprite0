// Minimal .zip reader so ROMs don't need to be unzipped.
// Reads the "central directory" at the end of the file, then inflates the entry.
// Works in node (pass zlib's inflateRawSync) and the browser (DecompressionStream).

export function listZip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // find the End Of Central Directory record (signature 0x06054b50), searching backwards
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("broken zip directory");
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const size = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true), extraLen = dv.getUint16(p + 30, true), commentLen = dv.getUint16(p + 32, true);
    const local = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
    entries.push({ name, method, compSize, size, local });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function entryData(bytes, e) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(e.local, true) !== 0x04034b50) throw new Error("broken zip entry");
  const start = e.local + 30 + dv.getUint16(e.local + 26, true) + dv.getUint16(e.local + 28, true);
  return bytes.subarray(start, start + e.compSize);
}

// node: returns the first .nes inside the zip
export function readZipNode(bytes, inflateRawSync) {
  const e = listZip(bytes).find((x) => /\.(nes|fds)$/i.test(x.name));
  if (!e) throw new Error("no .nes or .fds file inside the zip");
  const data = entryData(bytes, e);
  if (e.method === 0) return { name: e.name, bytes: new Uint8Array(data) };
  if (e.method === 8) return { name: e.name, bytes: new Uint8Array(inflateRawSync(data)) };
  throw new Error(`zip compression method ${e.method} isn't supported`);
}

// node: every file in a zip -> { name: bytes }
export function readZipAll(bytes, inflateRawSync) {
  const out = {};
  for (const e of listZip(bytes)) {
    if (e.name.endsWith("/")) continue;
    const data = entryData(bytes, e);
    out[e.name] = e.method === 8 ? new Uint8Array(inflateRawSync(data)) : new Uint8Array(data);
  }
  return out;
}

// node: build a zip from { name: bytes }. pass zlib's deflateRawSync and crc32.
export function writeZip(files, deflateRawSync, crc32) {
  const enc = new TextEncoder();
  const locals = [], centrals = [];
  let offset = 0;
  for (const [name, raw] of Object.entries(files)) {
    const data = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    const packed = new Uint8Array(deflateRawSync(data, { level: 9 }));
    const useDeflate = packed.length < data.length;
    const body = useDeflate ? packed : data;
    const nm = enc.encode(name), crc = crc32(data) >>> 0;
    const head = (sig, central) => {
      const b = new DataView(new ArrayBuffer(central ? 46 : 30));
      let p = 0; const u32 = (v) => { b.setUint32(p, v, true); p += 4; }, u16 = (v) => { b.setUint16(p, v, true); p += 2; };
      u32(sig); if (central) u16(20); u16(20); u16(0x0800 /* utf-8 names */); u16(useDeflate ? 8 : 0); u16(0); u16(0x21);
      u32(crc); u32(body.length); u32(data.length); u16(nm.length); u16(0);
      if (central) { u16(0); u16(0); u16(0); u32(0); u32(offset); }
      return new Uint8Array(b.buffer);
    };
    const lh = head(0x04034b50, false);
    locals.push(lh, nm, body);
    centrals.push(head(0x02014b50, true), nm);
    offset += lh.length + nm.length + body.length;
  }
  const cdSize = centrals.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  const n = Object.keys(files).length;
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, n, true); end.setUint16(10, n, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const parts = [...locals, ...centrals, new Uint8Array(end.buffer)];
  const out = new Uint8Array(parts.reduce((a, b) => a + b.length, 0));
  let p = 0; for (const x of parts) { out.set(x, p); p += x.length; }
  return out;
}
