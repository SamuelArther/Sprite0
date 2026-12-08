// PNG reader (for box art). Handles normal 8-bit PNGs: grey, RGB, palette, with/without alpha.
// Returns { width, height, rgba: Uint8Array }.
import { inflateSync } from "zlib";

export function decodePNG(buf) {
  const b = Buffer.from(buf);
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let p = 8, w = 0, h = 0, depth = 0, type = 0, interlace = 0, plte = null, trns = null;
  const idat = [];
  while (p < b.length) {
    const len = b.readUInt32BE(p), kind = b.toString("ascii", p + 4, p + 8), data = b.subarray(p + 8, p + 8 + len);
    if (kind === "IHDR") { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; type = data[9]; interlace = data[12]; }
    else if (kind === "PLTE") plte = data;
    else if (kind === "tRNS") trns = data;
    else if (kind === "IDAT") idat.push(data);
    else if (kind === "IEND") break;
    p += 12 + len;
  }
  if (depth !== 8 || interlace) throw new Error("unsupported PNG");
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  const raw = inflateSync(Buffer.concat(idat));
  const stride = w * ch, rgba = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= ch ? cur[i - ch] : 0, up = prev[i], c = i >= ch ? prev[i - ch] : 0;
      let v = line[i];
      if (f === 1) v += a; else if (f === 2) v += up; else if (f === 3) v += (a + up) >> 1;
      else if (f === 4) { const pa = Math.abs(up - c), pb = Math.abs(a - c), pc = Math.abs(a + up - 2 * c); v += pa <= pb && pa <= pc ? a : pb <= pc ? up : c; }
      cur[i] = v;
    }
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4, s = x * ch;
      if (type === 0) rgba.set([cur[s], cur[s], cur[s], 255], o);
      else if (type === 4) rgba.set([cur[s], cur[s], cur[s], cur[s + 1]], o);
      else if (type === 2) rgba.set([cur[s], cur[s + 1], cur[s + 2], 255], o);
      else if (type === 6) rgba.set(cur.subarray(s, s + 4), o);
      else { const i = cur[s]; rgba.set([plte[i * 3], plte[i * 3 + 1], plte[i * 3 + 2], trns && i < trns.length ? trns[i] : 255], o); }
    }
    [prev, cur] = [cur, prev];
  }
  return { width: w, height: h, rgba };
}

// shrink a picture to fit in size x size (box filter, keeps its shape, transparent around it)
// returns Windows-order pixels (B,G,R,A bytes)
export function iconPixels(img, size) {
  const s = Math.min(size / img.width, size / img.height);
  const dw = Math.max(1, Math.round(img.width * s)), dh = Math.max(1, Math.round(img.height * s));
  const ox = (size - dw) >> 1, oy = (size - dh) >> 1;
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
    const x0 = Math.floor(x / s), x1 = Math.max(x0 + 1, Math.floor((x + 1) / s)), y0 = Math.floor(y / s), y1 = Math.max(y0 + 1, Math.floor((y + 1) / s));
    let r = 0, g = 0, b = 0, a = 0, n = 0;
    for (let yy = y0; yy < y1 && yy < img.height; yy++) for (let xx = x0; xx < x1 && xx < img.width; xx++) {
      const i = (yy * img.width + xx) * 4; r += img.rgba[i]; g += img.rgba[i + 1]; b += img.rgba[i + 2]; a += img.rgba[i + 3]; n++;
    }
    const o = ((oy + y) * size + ox + x) * 4;
    out[o] = b / n; out[o + 1] = g / n; out[o + 2] = r / n; out[o + 3] = a / n;
  }
  return out;
}
