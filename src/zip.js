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
  const e = listZip(bytes).find((x) => /\.nes$/i.test(x.name));
  if (!e) throw new Error("no .nes file inside the zip");
  const data = entryData(bytes, e);
  if (e.method === 0) return { name: e.name, bytes: new Uint8Array(data) };
  if (e.method === 8) return { name: e.name, bytes: new Uint8Array(inflateRawSync(data)) };
  throw new Error(`zip compression method ${e.method} isn't supported`);
}
