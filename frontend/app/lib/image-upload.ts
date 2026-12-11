type ImageDimensions = { mimeType: string; width: number; height: number };
const MEBIBYTE = 1024 * 1024;
const MAX_SIDE = 8192;
const MAX_PIXELS = 32_000_000;

function label(bytes: Uint8Array, start: number, size: number): string {
  return String.fromCharCode(...bytes.subarray(start, start + size));
}

function jpegDimensions(view: DataView): ImageDimensions | undefined {
  let offset = 2;
  while (offset + 2 < view.byteLength) {
    if (view.getUint8(offset++) !== 0xff) return;
    while (offset < view.byteLength && view.getUint8(offset) === 0xff) offset++;
    if (offset + 2 >= view.byteLength) return;
    const marker = view.getUint8(offset++);
    if (marker === 0xda || marker === 0xd9) return;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = view.getUint16(offset);
    if (length < 2 || offset + length > view.byteLength) return;
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && length >= 8) {
      return { mimeType: "image/jpeg", height: view.getUint16(offset + 3), width: view.getUint16(offset + 5) };
    }
    offset += length;
  }
}

async function dimensions(file: Blob): Promise<ImageDimensions | undefined> {
  const bytes = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const view = new DataView(bytes.buffer);
  if (bytes.length >= 24 && view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a
      && view.getUint32(8) === 13 && label(bytes, 12, 4) === "IHDR") {
    return { mimeType: "image/png", width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (bytes.length >= 2 && view.getUint16(0) === 0xffd8) {
    return jpegDimensions(new DataView(await file.arrayBuffer()));
  }
  if (bytes.length >= 10 && ["GIF87a", "GIF89a"].includes(label(bytes, 0, 6))) {
    return { mimeType: "image/gif", width: view.getUint16(6, true), height: view.getUint16(8, true) };
  }
  if (bytes.length < 25 || label(bytes, 0, 4) !== "RIFF" || label(bytes, 8, 4) !== "WEBP") return;
  const chunk = label(bytes, 12, 4);
  const mimeType = "image/webp";
  if (chunk === "VP8X" && bytes.length >= 30) {
    return { mimeType, width: (view.getUint32(24, true) & 0xffffff) + 1, height: (view.getUint32(26, true) >>> 8) + 1 };
  }
  if (chunk === "VP8L" && bytes[20] === 0x2f) {
    const size = view.getUint32(21, true);
    return { mimeType, width: (size & 0x3fff) + 1, height: ((size >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8 " && bytes.length >= 30 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return { mimeType, width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
}

/** Check encoded file and canvas dimensions before loading the image into a WebView. */
export async function checkImageUpload(file: Blob, { maxMb = 16, allowGif = false } = {}): Promise<ImageDimensions> {
  if (file.size > maxMb * MEBIBYTE) throw new Error(`每张图片不能超过 ${maxMb} MB`);
  const image = await dimensions(file);
  if (!image || (!allowGif && image.mimeType === "image/gif") || (file.type && file.type !== image.mimeType)) {
    throw new Error("图片格式不受支持，或文件头已损坏");
  }
  const { width, height } = image;
  if (width < 1 || height < 1) throw new Error("图片尺寸无效");
  if (width > MAX_SIDE || height > MAX_SIDE || width * height > MAX_PIXELS) {
    throw new Error("图片最大边长为 8192 像素，且总像素不能超过 3200 万");
  }
  return image;
}
