/** Small, uncompressed ZIP archives for the portable release handoff. No Node APIs. */
export interface ReleaseArchiveFile { path: string; content: string }

export function releaseCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function createReleaseZip(files: ReleaseArchiveFile[], generatedAt: string): Uint8Array<ArrayBuffer> {
  if (!files.length || files.length > 32) throw new Error('Invalid release archive file count.');
  const encoder = new TextEncoder();
  const names = new Set<string>();
  const entries = files.map(file => {
    if (!/^[a-zA-Z0-9_./-]+$/.test(file.path) || file.path.startsWith('/') || file.path.split('/').some(part => !part || part === '.' || part === '..') || names.has(file.path))
      throw new Error('Invalid or duplicate release archive path.');
    names.add(file.path);
    const name = encoder.encode(file.path), bytes = encoder.encode(file.content);
    if (name.length > 240 || bytes.length > 512_000) throw new Error('Release archive entry is too large.');
    return { name, bytes, crc: releaseCrc32(bytes) };
  });
  const bodySize = entries.reduce((sum, entry) => sum + 30 + entry.name.length + entry.bytes.length, 0);
  const directorySize = entries.reduce((sum, entry) => sum + 46 + entry.name.length, 0);
  if (bodySize + directorySize > 2_000_000) throw new Error('Release archive is too large.');
  const output = new Uint8Array(bodySize + directorySize + 22), view = new DataView(output.buffer);
  const stamp = new Date(generatedAt);
  if (!Number.isFinite(stamp.getTime())) throw new Error('Invalid release archive timestamp.');
  const year = Math.min(2107, Math.max(1980, stamp.getUTCFullYear()));
  const date = ((year - 1980) << 9) | ((stamp.getUTCMonth() + 1) << 5) | stamp.getUTCDate();
  const time = (stamp.getUTCHours() << 11) | (stamp.getUTCMinutes() << 5) | (stamp.getUTCSeconds() >> 1);
  let offset = 0, directoryOffset = bodySize;
  for (const entry of entries) {
    const localOffset = offset;
    view.setUint32(offset, 0x04034b50, true);
    view.setUint16(offset + 4, 20, true);
    view.setUint16(offset + 6, 0x0800, true); // UTF-8, stored, no data descriptor.
    view.setUint16(offset + 10, time, true); view.setUint16(offset + 12, date, true);
    view.setUint32(offset + 14, entry.crc, true);
    view.setUint32(offset + 18, entry.bytes.length, true); view.setUint32(offset + 22, entry.bytes.length, true);
    view.setUint16(offset + 26, entry.name.length, true);
    output.set(entry.name, offset + 30); output.set(entry.bytes, offset + 30 + entry.name.length);
    offset += 30 + entry.name.length + entry.bytes.length;

    view.setUint32(directoryOffset, 0x02014b50, true);
    view.setUint16(directoryOffset + 4, 20, true); view.setUint16(directoryOffset + 6, 20, true);
    view.setUint16(directoryOffset + 8, 0x0800, true);
    view.setUint16(directoryOffset + 12, time, true); view.setUint16(directoryOffset + 14, date, true);
    view.setUint32(directoryOffset + 16, entry.crc, true);
    view.setUint32(directoryOffset + 20, entry.bytes.length, true); view.setUint32(directoryOffset + 24, entry.bytes.length, true);
    view.setUint16(directoryOffset + 28, entry.name.length, true);
    view.setUint32(directoryOffset + 42, localOffset, true);
    output.set(entry.name, directoryOffset + 46);
    directoryOffset += 46 + entry.name.length;
  }
  view.setUint32(directoryOffset, 0x06054b50, true);
  view.setUint16(directoryOffset + 8, entries.length, true); view.setUint16(directoryOffset + 10, entries.length, true);
  view.setUint32(directoryOffset + 12, directorySize, true); view.setUint32(directoryOffset + 16, bodySize, true);
  return output;
}
