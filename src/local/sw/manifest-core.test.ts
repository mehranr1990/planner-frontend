import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildManifest, closeOverReferences, computeIdentity, isLocalRouteManifest, staticPathsIn, toStaticUrl } from "./manifest-core.mjs";
import { recordOwnAssets, retainPrevious } from "./retain-core.mjs";

function write(file: string, content: string | Buffer) {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, content);
}

/** A tiny fake dist: a local route group, an online route group, a lazy chunk and a font reached only by scanning. */
function fixture(opts: { lazyBody?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "p13-dist-"));
  const dist = join(root, ".next");
  const pub = join(root, "public");
  const S = join(dist, "static");
  write(join(S, "chunks", "entry.js"), "boot();");
  write(join(S, "chunks", "page.js"), opts.lazyBody ?? 'load("lazy1.js")');
  write(join(S, "chunks", "lazy1.js"), "lazy();");
  write(join(S, "chunks", "style.css"), "@font-face{src:url(../media/f.woff2)}");
  write(join(S, "media", "f.woff2"), "FONT");
  write(join(S, "chunks", "online-only.js"), "online();");
  write(join(S, "chunks", "root-main.js"), "main();");
  write(join(dist, "build-manifest.json"), JSON.stringify({ polyfillFiles: [], rootMainFiles: ["static/chunks/root-main.js"], lowPriorityFiles: [] }));
  const refs = (files: string[]) => `globalThis.__RSC_MANIFEST={"x":{"entryJSFiles":{"l":${JSON.stringify(files)}},"clientModules":{"m":{"chunks":["/_next/${files[0]}"]}}}};`;
  write(join(dist, "server", "app", "(local)", "local-entry", "page_client-reference-manifest.js"), refs(["static/chunks/entry.js", "static/chunks/page.js", "static/chunks/style.css"]));
  write(join(dist, "server", "app", "(online)", "personal", "page_client-reference-manifest.js"), refs(["static/chunks/online-only.js"]));
  write(join(dist, "server", "app", "manifest.webmanifest.body"), JSON.stringify({ icons: [{ src: "/icons/i.png" }] }));
  write(join(pub, "icons", "i.png"), "PNG");
  write(join(pub, "favicon.ico"), "ICO");
  return { root, dist, pub };
}

const routes = { shellUrls: [{ prefix: "/local", shell: "/local-entry" }], routeGroups: ["(local)"], extraAssets: [] as string[] };

describe("asset selection", () => {
  it("takes only the local entry's chunks plus scan-reachable lazy chunk and font, plus public files", () => {
    const f = fixture();
    const m = buildManifest({ distDir: f.dist, publicDir: f.pub, version: "1.0.0", routes });
    expect(m.assets).toEqual([
      "/_next/static/chunks/entry.js",
      "/_next/static/chunks/lazy1.js",
      "/_next/static/chunks/page.js",
      "/_next/static/chunks/root-main.js",
      "/_next/static/chunks/style.css",
      "/_next/static/media/f.woff2",
      "/favicon.ico",
      "/icons/i.png",
      "/manifest.webmanifest",
    ]);
    expect(m.assets).not.toContain("/_next/static/chunks/online-only.js");
    expect(m.stats.scanAddedCount).toBe(2); // lazy1.js + f.woff2
    expect(m.stats.staticDirFiles).toBe(7);
    expect(m.stats.expectedCacheEntries).toBe(m.assets.length + 1);
  });

  it("refuses when the local route group was not built", () => {
    const f = fixture();
    expect(() => buildManifest({ distDir: f.dist, publicDir: f.pub, version: "1", routes: { ...routes, routeGroups: ["(nope)"] } })).toThrow(/no page_client-reference-manifest/);
  });

  it("route-group filter matches only the group's own manifests", () => {
    expect(isLocalRouteManifest("(local)/a/page_client-reference-manifest.js", ["(local)"])).toBe(true);
    expect(isLocalRouteManifest("(online)/a/page_client-reference-manifest.js", ["(local)"])).toBe(false);
    expect(isLocalRouteManifest("(local)/a/page.js", ["(local)"])).toBe(false);
  });

  it("staticPathsIn / closeOverReferences are exact about names", () => {
    expect([...staticPathsIn('x"/_next/static/chunks/a.js" "static/media/b.woff2" "static/other/c.js"')].sort()).toEqual(["static/chunks/a.js", "static/media/b.woff2"]);
    const known = ["static/chunks/a.js", "static/chunks/b.js", "static/chunks/c.js"];
    const text: Record<string, string> = { "static/chunks/a.js": "import('b.js')", "static/chunks/b.js": "x", "static/chunks/c.js": "never" };
    const r = closeOverReferences(["static/chunks/a.js"], known, (rel: string) => text[rel]);
    expect([...r.all].sort()).toEqual(["static/chunks/a.js", "static/chunks/b.js"]);
  });
});

describe("identity", () => {
  it("is deterministic and independent of input order", () => {
    const a = [{ url: "/x", hash: "1" }, { url: "/y", hash: "2" }];
    const one = computeIdentity({ version: "1.0.0", assets: a });
    const two = computeIdentity({ version: "1.0.0", assets: [...a].reverse() });
    expect(one).toEqual(two);
    expect(one.cacheId).toBe(`1.0.0-${one.contentHash.slice(0, 12)}`);
  });
  it("changes with content, shell mapping or deployment id, not with BUILD_ID", () => {
    const base = computeIdentity({ version: "1", assets: [{ url: "/x", hash: "1" }] });
    expect(computeIdentity({ version: "1", assets: [{ url: "/x", hash: "2" }] }).contentHash).not.toBe(base.contentHash);
    expect(computeIdentity({ version: "1", assets: [{ url: "/x", hash: "1" }], shellUrls: [{ prefix: "/a", shell: "/b" } as never] }).contentHash).not.toBe(base.contentHash);
    expect(computeIdentity({ version: "1", assets: [{ url: "/x", hash: "1" }], deploymentId: "d" }).contentHash).not.toBe(base.contentHash);
  });
  it("same dist produces identical manifests; a changed chunk changes the identity", () => {
    const f = fixture();
    const a = buildManifest({ distDir: f.dist, publicDir: f.pub, version: "1.0.0", routes });
    const b = buildManifest({ distDir: f.dist, publicDir: f.pub, version: "1.0.0", routes });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    write(join(f.dist, "static", "chunks", "entry.js"), "boot2();");
    expect(buildManifest({ distDir: f.dist, publicDir: f.pub, version: "1.0.0", routes }).cacheId).not.toBe(a.cacheId);
  });
  it("prerendered shell html joins the identity", () => {
    const f = fixture();
    write(join(f.dist, "server", "app", "local-entry.html"), "<html>one</html>");
    const a = buildManifest({ distDir: f.dist, publicDir: f.pub, version: "1", routes });
    write(join(f.dist, "server", "app", "local-entry.html"), "<html>two</html>");
    const b = buildManifest({ distDir: f.dist, publicDir: f.pub, version: "1", routes });
    expect(a.stats.shellHtmlInIdentity).toBe(1);
    expect(a.cacheId).not.toBe(b.cacheId);
  });
  it("encodes static urls", () => {
    expect(toStaticUrl("static/chunks/a b.js")).toBe("/_next/static/chunks/a%20b.js");
  });
});

describe("release retention", () => {
  it("keeps exactly one previous generation and never overwrites", () => {
    const root = mkdtempSync(join(tmpdir(), "p13-ret-"));
    const rel = (n: string) => join(root, n);
    // release 1
    write(join(rel("r1"), "static", "chunks", "a1.js"), "a1");
    recordOwnAssets(rel("r1"));
    // release 2 retains r1
    write(join(rel("r2"), "static", "chunks", "a2.js"), "a2");
    expect(retainPrevious(rel("r2"), rel("r1")).copied).toBe(1);
    expect(existsSync(join(rel("r2"), "static", "chunks", "a1.js"))).toBe(true);
    // release 3 retains only r2's own files, so a1 is gone
    write(join(rel("r3"), "static", "chunks", "a3.js"), "a3");
    retainPrevious(rel("r3"), rel("r2"));
    expect(existsSync(join(rel("r3"), "static", "chunks", "a2.js"))).toBe(true);
    expect(existsSync(join(rel("r3"), "static", "chunks", "a1.js"))).toBe(false);
    expect(readFileSync(join(rel("r3"), "static", "chunks", "a3.js"), "utf8")).toBe("a3");
  });
});
