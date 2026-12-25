import { describe, expect, it } from "vitest";
import { canonical, crc32, decodeRows, decodeValue, encodeRows, encodeValue, readBlob, sha256Hex } from "./codec";
import { buildZip, openZip } from "./zip";

const bytes = (s: string) => new TextEncoder().encode(s);

describe("codec", () => {
  it("round-trips bigint, Date, buffers, undefined in arrays, NaN, -0 and a key named $t", () => {
    const row = {
      id: "a",
      big: 123456789012345678901234567890n,
      when: new Date(1234),
      u8: new Uint8Array([1, 2, 3]),
      ab: new Uint8Array([9, 8]).buffer,
      arr: [1, undefined, "x"],
      nan: Number.NaN,
      negZero: -0,
      inf: -Infinity,
      weird: { $t: "date", v: 1 },
      nested: { a: [{ b: null }] },
    };
    const back = decodeValue(JSON.parse(JSON.stringify(encodeValue(row)))) as typeof row;
    expect(back).toEqual(row);
    expect(Object.is(back.negZero, -0)).toBe(true);
    expect(back.weird).toEqual({ $t: "date", v: 1 });
  });

  it("drops undefined object keys, refuses unserializable values", () => {
    expect(encodeValue({ a: undefined, b: 1 })).toEqual({ b: 1 });
    expect(() => encodeValue({ f: () => 1 })).toThrow(/cannot be stored/);
  });

  it("canonical form ignores key order", () => {
    expect(canonical({ a: 1, b: [1, { y: 1, x: 2 }] })).toBe(canonical({ b: [1, { x: 2, y: 1 }], a: 1 }));
  });

  it("ndjson reports the bad line", () => {
    expect(decodeRows(`${encodeRows([{ a: 1 }, { a: 2 }])}`).rows).toEqual([{ a: 1 }, { a: 2 }]);
    expect(decodeRows('{"a":1}\n{oops\n').badLine).toBe(2);
  });

  it("crc32 and sha256 match known vectors", async () => {
    expect(crc32(bytes("123456789"))).toBe(0xcbf43926);
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("zip", () => {
  const entries = [
    { name: "manifest.json", data: bytes('{"x":1}') },
    { name: "data/a.ndjson", data: bytes("line\n") },
    { name: "blobs/id-1", data: new Uint8Array([0, 1, 2, 255]) as Uint8Array },
  ];

  it("writes deterministically and reads every entry back with CRC verification", async () => {
    const a = buildZip(entries);
    const b = buildZip(entries);
    expect(Array.from(await readBlob(a))).toEqual(Array.from(await readBlob(b)));
    const zip = await openZip(a);
    expect(zip.entries.map((e) => e.name)).toEqual(entries.map((e) => e.name));
    for (const e of entries) expect(Array.from(await zip.read(e.name))).toEqual(Array.from(e.data));
  });

  it("an empty archive is valid", async () => {
    expect((await openZip(buildZip([]))).entries).toEqual([]);
  });

  it("rejects truncation, garbage, flipped bytes and unsafe names", async () => {
    const full = await readBlob(buildZip(entries));
    await expect(openZip(new Blob([full.subarray(0, full.length - 10) as BlobPart]))).rejects.toMatchObject({ code: "zip-corrupt" });
    await expect(openZip(new Blob([bytes("not a zip at all, definitely not") as BlobPart]))).rejects.toMatchObject({ code: "zip-corrupt" });
    // flip one data byte: central directory is fine, CRC fails on read
    const flipped = full.slice();
    const at = new TextDecoder().decode(full).indexOf("line");
    flipped[at] = flipped[at]! ^ 0xff;
    const zip = await openZip(new Blob([flipped as BlobPart]));
    await expect(zip.read("data/a.ndjson")).rejects.toMatchObject({ code: "zip-crc" });
    expect(() => buildZip([{ name: "../x", data: bytes("") }])).toThrow(/Unsafe/);
    expect(() => buildZip([{ name: "a", data: bytes("") }, { name: "a", data: bytes("") }])).toThrow(/Duplicate/);
  });

  it("rejects an archive whose central directory points past the file (cut in the middle of data)", async () => {
    const full = await readBlob(buildZip(entries));
    // Keep the tail (directory) but remove bytes from the middle: offsets now exceed the file.
    const cut = new Uint8Array(full.length - 20);
    cut.set(full.subarray(0, 40));
    cut.set(full.subarray(60), 40);
    await expect(async () => {
      const zip = await openZip(new Blob([cut as BlobPart]));
      for (const e of zip.entries) await zip.read(e.name);
    }).rejects.toBeDefined();
  });
});
