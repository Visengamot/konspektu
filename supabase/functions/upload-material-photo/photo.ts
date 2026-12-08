export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const MAX_REQUEST_BYTES = MAX_PHOTO_BYTES + 16 * 1024;

const text = (bytes: Uint8Array, start: number, width: number) =>
  String.fromCharCode(...bytes.subarray(start, start + width));
const allowedDimensions = (width: number, height: number) =>
  width > 0 && height > 0 && width <= 10000 && height <= 10000 && width * height <= 36000000;

/** Validate container structure and image dimensions; select MIME from bytes, not user metadata. */
export function sniffPhotoMime(bytes: Uint8Array): string | null {
  const n = bytes.length;
  if (n < 12 || n > MAX_PHOTO_BYTES) return null;
  const d = new DataView(bytes.buffer, bytes.byteOffset, n);

  if (d.getUint32(0) === 0x89504e47 && d.getUint32(4) === 0x0d0a1a0a) {
    let p = 8;
    let imageData = false;
    while (p + 12 <= n) {
      const length = d.getUint32(p);
      const type = text(bytes, p + 4, 4);
      if (p + 12 + length > n) return null;
      if (p === 8 && (type !== 'IHDR' || length !== 13 || !allowedDimensions(d.getUint32(p + 8), d.getUint32(p + 12)))) return null;
      if (type === 'IDAT' && length > 0) imageData = true;
      if (type === 'IEND') return length === 0 && imageData && p + 12 === n ? 'image/png' : null;
      p += 12 + length;
    }
    return null;
  }

  if (d.getUint16(0) === 0xffd8 && d.getUint16(n - 2) === 0xffd9) {
    let p = 2;
    let frame = false;
    while (p + 4 <= n - 2 && bytes[p++] === 0xff) {
      while (p < n - 2 && bytes[p] === 0xff) p++;
      const marker = bytes[p++];
      if (p + 2 > n - 2) return null;
      const length = d.getUint16(p);
      if (length < 2 || p + length > n - 2) return null;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        if (length < 8 || !allowedDimensions(d.getUint16(p + 5), d.getUint16(p + 3))) return null;
        frame = true;
      }
      if (marker === 0xda) return frame && length >= 6 && p + length < n - 2 ? 'image/jpeg' : null;
      p += length;
    }
    return null;
  }

  if (n >= 20 && text(bytes, 0, 4) === 'RIFF' && text(bytes, 8, 4) === 'WEBP' && d.getUint32(4, true) === n - 8) {
    let p = 12;
    let image = false;
    const u24 = (offset: number) => bytes[offset] + 256 * bytes[offset + 1] + 65536 * bytes[offset + 2];
    while (p + 8 <= n) {
      const type = text(bytes, p, 4);
      const length = d.getUint32(p + 4, true);
      const start = p + 8;
      if (start + length + (length % 2) > n) return null;
      if (type === 'VP8X') {
        if (p !== 12 || length !== 10 || !allowedDimensions(u24(start + 4) + 1, u24(start + 7) + 1)) return null;
      } else if (type === 'VP8 ') {
        if (length < 10 || bytes[start + 3] !== 0x9d || bytes[start + 4] !== 0x01 || bytes[start + 5] !== 0x2a ||
          !allowedDimensions(d.getUint16(start + 6, true) & 0x3fff, d.getUint16(start + 8, true) & 0x3fff)) return null;
        image = true;
      } else if (type === 'VP8L') {
        if (length < 5 || bytes[start] !== 0x2f) return null;
        const bits = d.getUint32(start + 1, true);
        if (!allowedDimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)) return null;
        image = true;
      }
      p = start + length + (length % 2);
    }
    return p === n && image ? 'image/webp' : null;
  }
  return null;
}

/** Fixed canonical UUID key; no user-provided names, folders or extensions. */
export function parseMaterialId(value: unknown): string | null {
  return typeof value === 'string' && value.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value) ? value : null;
}

export async function readBoundedBody(stream: ReadableStream<Uint8Array> | null): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_REQUEST_BYTES) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return body;
}
