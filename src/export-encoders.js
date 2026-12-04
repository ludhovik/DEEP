// Binary encoders for PNG/PDF, stored ZIP, and WebCodecs VP8 WebM exports.

function concatUint8Arrays(chunks) {
  const total = chunks.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of chunks) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function asciiBytes(str) {
  return new TextEncoder().encode(str);
}

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const arr = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) arr[i] = binary.charCodeAt(i);
  return arr;
}

export function dataUrlToBlob(dataUrl) {
  const [header, data] = dataUrl.split(",");
  const mime = header.match(/data:(.*?);base64/)[1];
  return new Blob([base64ToUint8Array(data)], { type: mime });
}

function makeCrc32Table() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[n] = c >>> 0;
  }
  return table;
}
const CRC32_TABLE = makeCrc32Table();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { dosTime, dosDate };
}

export function makeStoredZip(files) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  const stamp = dosDateTime();

  function viewBuffer(size) {
    const buffer = new ArrayBuffer(size);
    return { bytes: new Uint8Array(buffer), view: new DataView(buffer) };
  }

  for (const file of files) {
    const nameBytes = encoder.encode(file.name);
    const data = file.bytes;
    const checksum = crc32(data);
    const local = viewBuffer(30 + nameBytes.length);
    let o = 0;
    local.view.setUint32(o, 0x04034b50, true); o += 4;
    local.view.setUint16(o, 20, true); o += 2;
    local.view.setUint16(o, 0, true); o += 2;
    local.view.setUint16(o, 0, true); o += 2;
    local.view.setUint16(o, stamp.dosTime, true); o += 2;
    local.view.setUint16(o, stamp.dosDate, true); o += 2;
    local.view.setUint32(o, checksum, true); o += 4;
    local.view.setUint32(o, data.length, true); o += 4;
    local.view.setUint32(o, data.length, true); o += 4;
    local.view.setUint16(o, nameBytes.length, true); o += 2;
    local.view.setUint16(o, 0, true); o += 2;
    local.bytes.set(nameBytes, o);
    localParts.push(local.bytes, data);

    const central = viewBuffer(46 + nameBytes.length);
    o = 0;
    central.view.setUint32(o, 0x02014b50, true); o += 4;
    central.view.setUint16(o, 20, true); o += 2;
    central.view.setUint16(o, 20, true); o += 2;
    central.view.setUint16(o, 0, true); o += 2;
    central.view.setUint16(o, 0, true); o += 2;
    central.view.setUint16(o, stamp.dosTime, true); o += 2;
    central.view.setUint16(o, stamp.dosDate, true); o += 2;
    central.view.setUint32(o, checksum, true); o += 4;
    central.view.setUint32(o, data.length, true); o += 4;
    central.view.setUint32(o, data.length, true); o += 4;
    central.view.setUint16(o, nameBytes.length, true); o += 2;
    central.view.setUint16(o, 0, true); o += 2;
    central.view.setUint16(o, 0, true); o += 2;
    central.view.setUint16(o, 0, true); o += 2;
    central.view.setUint16(o, 0, true); o += 2;
    central.view.setUint32(o, 0, true); o += 4;
    central.view.setUint32(o, localOffset, true); o += 4;
    central.bytes.set(nameBytes, o);
    centralParts.push(central.bytes);
    localOffset += local.bytes.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = viewBuffer(22);
  let o = 0;
  end.view.setUint32(o, 0x06054b50, true); o += 4;
  end.view.setUint16(o, 0, true); o += 2;
  end.view.setUint16(o, 0, true); o += 2;
  end.view.setUint16(o, files.length, true); o += 2;
  end.view.setUint16(o, files.length, true); o += 2;
  end.view.setUint32(o, centralSize, true); o += 4;
  end.view.setUint32(o, localOffset, true); o += 4;
  end.view.setUint16(o, 0, true);
  return new Blob([...localParts, ...centralParts, end.bytes], { type: "application/zip" });
}

export function makeSimplePdfFromJpegDataUrl(dataUrl, widthPx, heightPx) {
  const safeWidth = Math.max(1, Math.round(Number(widthPx) || 0));
  const safeHeight = Math.max(1, Math.round(Number(heightPx) || 0));
  const base64 = String(dataUrl || "").split(",")[1];
  if (!base64) throw new Error("JPEG data URL is empty.");
  const jpegBytes = base64ToUint8Array(base64);
  const pageWidth = Math.max(100, Math.round(safeWidth * 0.75));
  const pageHeight = Math.max(100, Math.round(safeHeight * 0.75));
  const content = `q\n${pageWidth} 0 0 ${pageHeight} 0 0 cm\n/Im0 Do\nQ\n`;

  const objects = [
    asciiBytes("<< /Type /Catalog /Pages 2 0 R >>"),
    asciiBytes("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    asciiBytes(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /ProcSet [/PDF /ImageC] /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`),
    concatUint8Arrays([
      asciiBytes(`<< /Type /XObject /Subtype /Image /Width ${safeWidth} /Height ${safeHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`),
      jpegBytes,
      asciiBytes("\nendstream")
    ]),
    asciiBytes(`<< /Length ${content.length} >>\nstream\n${content}endstream`)
  ];

  const chunks = [asciiBytes("%PDF-1.4\n%\xFF\xFF\xFF\xFF\n")];
  const offsets = [0];
  let currentOffset = chunks[0].length;

  for (let i = 0; i < objects.length; i++) {
    offsets.push(currentOffset);
    const header = asciiBytes(`${i + 1} 0 obj\n`);
    const footer = asciiBytes("\nendobj\n");
    chunks.push(header, objects[i], footer);
    currentOffset += header.length + objects[i].length + footer.length;
  }

  const xrefOffset = currentOffset;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }

  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  chunks.push(asciiBytes(xref), asciiBytes(trailer));
  return new Blob(chunks, { type: "application/pdf" });
}

function encodeEbmlSize(value) {
  const length = BigInt(value);
  for (let width = 1; width <= 8; width++) {
    const maxValue = (1n << BigInt(7 * width)) - 2n;
    if (length <= maxValue) {
      let encoded = length | (1n << BigInt(7 * width));
      const bytes = new Uint8Array(width);
      for (let i = width - 1; i >= 0; i--) {
        bytes[i] = Number(encoded & 0xffn);
        encoded >>= 8n;
      }
      return bytes;
    }
  }
  throw new Error("WebM element is too large for an EBML size field.");
}

function encodeEbmlUnsigned(value, minimumBytes = 1) {
  let number = BigInt(Math.max(0, Math.round(Number(value) || 0)));
  let width = Math.max(1, minimumBytes);
  while (number >= (1n << BigInt(8 * width))) width++;
  const bytes = new Uint8Array(width);
  for (let i = width - 1; i >= 0; i--) {
    bytes[i] = Number(number & 0xffn);
    number >>= 8n;
  }
  return bytes;
}

function encodeEbmlFloat64(value) {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, Number(value), false);
  return bytes;
}

function makeEbmlElement(idBytes, payload) {
  const data = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  return concatUint8Arrays([new Uint8Array(idBytes), encodeEbmlSize(data.length), data]);
}

function makeWebMSimpleBlock(chunk, clusterTimecodeMs) {
  const absoluteTimecodeMs = Math.round((Number(chunk.timestamp) || 0) / 1000);
  const relativeTimecode = absoluteTimecodeMs - clusterTimecodeMs;
  if (relativeTimecode < -32768 || relativeTimecode > 32767) {
    throw new Error("WebM cluster timecode exceeded the SimpleBlock range.");
  }

  const header = new Uint8Array(4);
  header[0] = 0x81; // Track number 1 as an EBML variable-length integer.
  new DataView(header.buffer).setInt16(1, relativeTimecode, false);
  header[3] = chunk.type === "key" ? 0x80 : 0x00;
  return makeEbmlElement([0xa3], concatUint8Arrays([header, chunk.data]));
}

export function makeWebMVideoBlob(encodedChunks, width, height, fps) {
  const chunks = [...encodedChunks].sort((a, b) => a.timestamp - b.timestamp);
  if (chunks.length === 0) throw new Error("No VP8 chunks are available for WebM muxing.");

  const frameDurationUs = Math.max(1, Math.round(1_000_000 / fps));
  const durationMs = (
    (Number(chunks[chunks.length - 1].timestamp) || 0)
    + (Number(chunks[chunks.length - 1].duration) || frameDurationUs)
  ) / 1000;

  const ebmlHeader = makeEbmlElement([0x1a, 0x45, 0xdf, 0xa3], concatUint8Arrays([
    makeEbmlElement([0x42, 0x86], encodeEbmlUnsigned(1)),
    makeEbmlElement([0x42, 0xf7], encodeEbmlUnsigned(1)),
    makeEbmlElement([0x42, 0xf2], encodeEbmlUnsigned(4)),
    makeEbmlElement([0x42, 0xf3], encodeEbmlUnsigned(8)),
    makeEbmlElement([0x42, 0x82], asciiBytes("webm")),
    makeEbmlElement([0x42, 0x87], encodeEbmlUnsigned(4)),
    makeEbmlElement([0x42, 0x85], encodeEbmlUnsigned(2)),
  ]));

  const info = makeEbmlElement([0x15, 0x49, 0xa9, 0x66], concatUint8Arrays([
    makeEbmlElement([0x2a, 0xd7, 0xb1], encodeEbmlUnsigned(1_000_000)),
    makeEbmlElement([0x44, 0x89], encodeEbmlFloat64(durationMs)),
    makeEbmlElement([0x4d, 0x80], asciiBytes("DEEPscope")),
    makeEbmlElement([0x57, 0x41], asciiBytes("DEEPscope")),
  ]));

  const video = makeEbmlElement([0xe0], concatUint8Arrays([
    makeEbmlElement([0xb0], encodeEbmlUnsigned(width)),
    makeEbmlElement([0xba], encodeEbmlUnsigned(height)),
  ]));

  const trackEntry = makeEbmlElement([0xae], concatUint8Arrays([
    makeEbmlElement([0xd7], encodeEbmlUnsigned(1)),
    makeEbmlElement([0x73, 0xc5], encodeEbmlUnsigned(1)),
    makeEbmlElement([0x83], encodeEbmlUnsigned(1)),
    makeEbmlElement([0x9c], encodeEbmlUnsigned(0)),
    makeEbmlElement([0x86], asciiBytes("V_VP8")),
    makeEbmlElement([0x23, 0xe3, 0x83], encodeEbmlUnsigned(Math.round(1_000_000_000 / fps))),
    video,
  ]));
  const tracks = makeEbmlElement([0x16, 0x54, 0xae, 0x6b], trackEntry);

  const clusters = [];
  let clusterStartMs = null;
  let clusterBlocks = [];

  const flushCluster = () => {
    if (clusterStartMs === null || clusterBlocks.length === 0) return;
    clusters.push(makeEbmlElement([0x1f, 0x43, 0xb6, 0x75], concatUint8Arrays([
      makeEbmlElement([0xe7], encodeEbmlUnsigned(clusterStartMs)),
      ...clusterBlocks,
    ])));
    clusterBlocks = [];
  };

  for (const chunk of chunks) {
    const timecodeMs = Math.round((Number(chunk.timestamp) || 0) / 1000);
    const shouldStartCluster = clusterStartMs === null
      || timecodeMs - clusterStartMs > 30_000
      || (chunk.type === "key" && clusterBlocks.length > 0);

    if (shouldStartCluster) {
      flushCluster();
      clusterStartMs = timecodeMs;
    }
    clusterBlocks.push(makeWebMSimpleBlock(chunk, clusterStartMs));
  }
  flushCluster();

  const segmentPayload = concatUint8Arrays([info, tracks, ...clusters]);
  const segment = makeEbmlElement([0x18, 0x53, 0x80, 0x67], segmentPayload);
  return new Blob([ebmlHeader, segment], { type: "video/webm" });
}
