/*
 * Value codec + hashing + byte helpers shared by the backup modules. Rows are stored with structured clone in
 * IndexedDB, so they may hold bigint, Date, ArrayBuffer, undefined: plain JSON would silently lose them. Tagged
 * values (`{"$t": ...}`) keep a round trip exact; anything that cannot be encoded throws (never silently dropped).
 */

export class BackupError extends Error {
  readonly code: string;
  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "BackupError";
    this.code = code;
  }
}

const TAG = "$t";

function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}
function fromBase64(text: string): Uint8Array {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const kindOf = (v: unknown) => Object.prototype.toString.call(v);

export function encodeValue(value: unknown, path = "$"): unknown {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (Number.isNaN(value)) return { [TAG]: "num", v: "NaN" };
    if (value === Infinity) return { [TAG]: "num", v: "Infinity" };
    if (value === -Infinity) return { [TAG]: "num", v: "-Infinity" };
    if (Object.is(value, -0)) return { [TAG]: "num", v: "-0" };
    return value;
  }
  if (typeof value === "bigint") return { [TAG]: "bigint", v: value.toString() };
  if (value === undefined) return { [TAG]: "undef" };
  if (Array.isArray(value)) return value.map((item, i) => encodeValue(item, `${path}[${i}]`));
  const kind = kindOf(value);
  if (kind === "[object Date]") return { [TAG]: "date", v: (value as Date).getTime() };
  if (kind === "[object Uint8Array]") return { [TAG]: "u8", v: toBase64(value as Uint8Array) };
  if (kind === "[object ArrayBuffer]") return { [TAG]: "ab", v: toBase64(new Uint8Array(value as ArrayBuffer)) };
  if (kind === "[object Object]") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue; // an absent key and an undefined value are the same for every reader
      out[k] = encodeValue(v, `${path}.${k}`);
    }
    return TAG in out ? { [TAG]: "obj", v: out } : out;
  }
  throw new BackupError("unserializable", `Value of type ${kind} at ${path} cannot be stored in a backup.`);
}

export function decodeValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(decodeValue);
  const obj = value as Record<string, unknown>;
  const tag = obj[TAG];
  if (typeof tag === "string") {
    switch (tag) {
      case "num":
        return obj.v === "NaN" ? Number.NaN : obj.v === "Infinity" ? Infinity : obj.v === "-Infinity" ? -Infinity : -0;
      case "bigint":
        return BigInt(obj.v as string);
      case "undef":
        return undefined;
      case "date":
        return new Date(obj.v as number);
      case "u8":
        return fromBase64(obj.v as string);
      case "ab": {
        const bytes = fromBase64(obj.v as string);
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      }
      case "obj":
        return Object.fromEntries(Object.entries(obj.v as Record<string, unknown>).map(([k, v]) => [k, decodeValue(v)]));
      default:
        throw new BackupError("bad-row", `Unknown value tag "${tag}".`);
    }
  }
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, decodeValue(v)]));
}

/** Canonical JSON (sorted keys) of an encoded value: equality and fingerprints never depend on key order. */
export function canonical(value: unknown): string {
  return JSON.stringify(sortKeys(encodeValue(value)));
}
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortKeys(o[k])]));
  }
  return v;
}
export const rowsEqual = (a: unknown, b: unknown): boolean => canonical(a) === canonical(b);

export function encodeRows(rows: readonly unknown[]): string {
  let out = "";
  for (const row of rows) out += `${JSON.stringify(encodeValue(row))}\n`;
  return out;
}
export function decodeRows(text: string): { rows: unknown[]; badLine?: number } {
  const rows: unknown[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line === "") continue;
    try {
      rows.push(decodeValue(JSON.parse(line)));
    } catch {
      return { rows, badLine: i + 1 };
    }
  }
  return { rows };
}

// CRC-32 (zip).
let crcTable: Uint32Array | undefined;
export function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export async function sha256Hex(bytes: Uint8Array | string): Promise<string> {
  const data = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Blob -> bytes (FileReader fallback for runtimes whose Blob has no arrayBuffer(), e.g. older jsdom). */
export function readBlob(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer().then((b) => new Uint8Array(b));
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

/** UUID-shaped id derived from text (sha256), used to give imported rows stable new ids. */
export async function derivedUuid(text: string): Promise<string> {
  const hex = await sha256Hex(`planexa:backup-import:${text}`);
  const variant = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
