/*
 * Minimal STORE-only ZIP: deterministic writer and a lazy reader with CRC-32 verification. No compression, no ZIP64,
 * no encryption: those are rejected on read with a precise error instead of being half supported.
 */
import { BackupError, crc32, readBlob } from "./codec";

export interface ZipInput {
  name: string;
  data: Uint8Array;
}
export interface ZipEntry {
  name: string;
  size: number;
  crc: number;
  offset: number;
}

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01: keeps the archive deterministic
export const MAX_ZIP_ENTRIES = 200_000;
const MAX_ENTRY_BYTES = 0x7fffffff;

export function isSafeEntryName(name: string): boolean {
  if (!name || name.length > 512 || name.startsWith("/") || name.includes("\\") || /^[A-Za-z]:/.test(name)) return false;
  return !name.split("/").some((part) => part === ".." || part === "." || part === "");
}

export function buildZip(inputs: readonly ZipInput[]): Blob {
  const encoder = new TextEncoder();
  const parts: BlobPart[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const seen = new Set<string>();
  for (const input of inputs) {
    if (!isSafeEntryName(input.name)) throw new BackupError("zip-name", `Unsafe zip entry name "${input.name}".`);
    if (seen.has(input.name)) throw new BackupError("zip-name", `Duplicate zip entry "${input.name}".`);
    seen.add(input.name);
    const name = encoder.encode(input.name);
    const crc = crc32(input.data);
    const size = input.data.length;
    if (size > MAX_ENTRY_BYTES || offset > MAX_ENTRY_BYTES) throw new BackupError("zip-too-large", "Backups above 2 GiB are not supported (no ZIP64).");
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, SIG_LOCAL, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, DOS_TIME, true);
    local.setUint16(12, DOS_DATE, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    parts.push(local.buffer, name as BlobPart, input.data as BlobPart);
    const c = new Uint8Array(46 + name.length);
    const cv = new DataView(c.buffer);
    cv.setUint32(0, SIG_CENTRAL, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, DOS_TIME, true);
    cv.setUint16(14, DOS_DATE, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    c.set(name, 46);
    central.push(c);
    offset += 30 + name.length + size;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, SIG_EOCD, true);
  eocd.setUint16(8, inputs.length, true);
  eocd.setUint16(10, inputs.length, true);
  eocd.setUint32(12, centralSize, true);
  eocd.setUint32(16, offset, true);
  parts.push(...(central as BlobPart[]), eocd.buffer);
  return new Blob(parts, { type: "application/zip" });
}

export class ZipReader {
  readonly entries: ZipEntry[];
  private readonly byName: Map<string, ZipEntry>;
  constructor(private readonly blob: Blob, entries: ZipEntry[]) {
    this.entries = entries;
    this.byName = new Map(entries.map((e) => [e.name, e]));
  }
  has(name: string): boolean {
    return this.byName.has(name);
  }
  entry(name: string): ZipEntry | undefined {
    return this.byName.get(name);
  }
  /** Reads one entry (only that slice of the file) and verifies its CRC-32. */
  async read(name: string): Promise<Uint8Array> {
    const entry = this.byName.get(name);
    if (!entry) throw new BackupError("zip-missing", `Entry "${name}" is not in the archive.`);
    const head = await readBlob(this.blob.slice(entry.offset, entry.offset + 30));
    if (head.length < 30) throw new BackupError("zip-truncated", `Entry "${name}" is truncated.`);
    const hv = new DataView(head.buffer, head.byteOffset, head.byteLength);
    if (hv.getUint32(0, true) !== SIG_LOCAL) throw new BackupError("zip-corrupt", `Entry "${name}" has a bad local header.`);
    const start = entry.offset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true);
    if (start + entry.size > this.blob.size) throw new BackupError("zip-truncated", `Entry "${name}" is truncated.`);
    const data = await readBlob(this.blob.slice(start, start + entry.size));
    if (data.length !== entry.size) throw new BackupError("zip-truncated", `Entry "${name}" is truncated.`);
    if (crc32(data) !== entry.crc) throw new BackupError("zip-crc", `Entry "${name}" failed its CRC-32 check.`);
    return data;
  }
}

export async function openZip(blob: Blob): Promise<ZipReader> {
  if (blob.size < 22) throw new BackupError("zip-corrupt", "The file is too small to be a backup.");
  const tailLen = Math.min(blob.size, 22 + 0xffff);
  const tail = await readBlob(blob.slice(blob.size - tailLen));
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new BackupError("zip-corrupt", "Not a backup archive (end record missing: the file may be truncated).");
  const total = tv.getUint16(eocd + 10, true);
  const cdSize = tv.getUint32(eocd + 12, true);
  const cdOffset = tv.getUint32(eocd + 16, true);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new BackupError("zip-unsupported", "ZIP64 archives are not supported.");
  if (total > MAX_ZIP_ENTRIES) throw new BackupError("zip-too-large", "The archive has too many entries.");
  if (cdOffset + cdSize > blob.size) throw new BackupError("zip-truncated", "The archive directory lies outside the file (truncated).");
  const cd = await readBlob(blob.slice(cdOffset, cdOffset + cdSize));
  const dv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const entries: ZipEntry[] = [];
  const names = new Set<string>();
  let p = 0;
  for (let i = 0; i < total; i++) {
    if (p + 46 > cd.length || dv.getUint32(p, true) !== SIG_CENTRAL) throw new BackupError("zip-corrupt", "The archive directory is damaged.");
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nlen = dv.getUint16(p + 28, true);
    const xlen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    if (p + 46 + nlen > cd.length) throw new BackupError("zip-corrupt", "The archive directory is damaged.");
    let name: string;
    try {
      name = decoder.decode(cd.subarray(p + 46, p + 46 + nlen));
    } catch {
      throw new BackupError("zip-name", "An entry name is not valid UTF-8.");
    }
    p += 46 + nlen + xlen + clen;
    if (flags & 1) throw new BackupError("zip-unsupported", `Entry "${name}" is encrypted.`);
    if (method !== 0) throw new BackupError("zip-unsupported", `Entry "${name}" is compressed (method ${method}); only stored entries are supported.`);
    if (csize !== usize) throw new BackupError("zip-corrupt", `Entry "${name}" has inconsistent sizes.`);
    if (!isSafeEntryName(name)) throw new BackupError("zip-name", `Unsafe entry name "${name}".`);
    if (names.has(name)) throw new BackupError("zip-name", `Duplicate entry "${name}".`);
    if (offset + 30 + nlen + usize > blob.size) throw new BackupError("zip-truncated", `Entry "${name}" lies outside the file (truncated).`);
    names.add(name);
    entries.push({ name, size: usize, crc, offset });
  }
  return new ZipReader(blob, entries);
}
