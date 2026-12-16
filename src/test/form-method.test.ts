import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * SEC-9 (A08 §8.4): every form is a client-handled form that, if submitted
 * natively before hydration, can only POST to its own page — never a GET that
 * puts field values into the URL (history, logs, Referer), and never an
 * `action` to another URL. Static scan of every non-test component.
 */

const SRC = join(__dirname, "..");

function components(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return components(path);
    return entry.name.endsWith(".tsx") && !entry.name.endsWith(".test.tsx") ? [path] : [];
  });
}

const forms = components(SRC).flatMap((file) => {
  const source = readFileSync(file, "utf8");
  return [...source.matchAll(/<form\b([^>]*?)>/gs)].map((match) => ({
    at: `${relative(SRC, file)}:${source.slice(0, match.index).split("\n").length}`,
    attributes: match[1] ?? "",
  }));
});

describe("SEC-9 native form hardening", () => {
  it("finds the application's forms", () => {
    expect(forms.length).toBeGreaterThan(100);
  });

  it("every form declares method=\"post\"", () => {
    expect(forms.filter((form) => !/\bmethod="post"/.test(form.attributes)).map((form) => form.at)).toEqual([]);
  });

  it("no form submits to another URL or with GET", () => {
    expect(forms.filter((form) => /\baction=|method="get"/i.test(form.attributes)).map((form) => form.at)).toEqual([]);
  });
});
