import { describe, expect, it } from "vitest";
import en from "@/messages/en/companyReimbursementFlow.json";
import fa from "@/messages/fa/companyReimbursementFlow.json";
import { RepositoryError } from "@/data/repositories";
import { addDecimal, compareDecimal, isPositiveDecimal, subtractDecimal } from "./decimal-math";
import { FLOW_REASONS, flowErrorKey } from "./flow-support";

const keysOf = (value: unknown, prefix = ""): string[] =>
  value && typeof value === "object" ? Object.entries(value).flatMap(([key, child]) => keysOf(child, `${prefix}${prefix ? "." : ""}${key}`)) : [prefix];

describe("P06-B · CO-3 support", () => {
  it("English and Persian messages have exactly the same keys, and every refusal reason has a message", () => {
    expect(keysOf(fa).sort()).toEqual(keysOf(en).sort());
    for (const reason of [...FLOW_REASONS, "forbidden", "conflict", "invalid", "unsupported", "notFound", "rateLimited", "failed"]) {
      expect((en.errors as Record<string, string>)[reason]).toBeTruthy();
      expect((fa.errors as Record<string, string>)[reason]).toBeTruthy();
    }
  });

  it("decimal maths is exact (no floating point) and keeps the longer scale", () => {
    expect(addDecimal("0.1", "0.2")).toBe("0.3");
    expect(subtractDecimal("120.50", "5.5")).toBe("115.00");
    expect(subtractDecimal("1", "2")).toBe("0");
    expect(subtractDecimal("123456789012345678.1234", "0.0001")).toBe("123456789012345678.1233");
    expect(compareDecimal("859.6234", "859.62340")).toBe(0);
    expect(compareDecimal("859.6235", "859.6234")).toBe(1);
    expect(compareDecimal("9", "10")).toBe(-1);
    expect(isPositiveDecimal("0.0000")).toBe(false);
    expect(isPositiveDecimal("0.0001")).toBe(true);
  });

  it("maps a refused call to the key of its explanation", () => {
    expect(flowErrorKey(new RepositoryError("conflict", "no-policy"))).toBe("no-policy");
    expect(flowErrorKey(new RepositoryError("forbidden", "Not allowed"))).toBe("forbidden");
    expect(flowErrorKey(new RepositoryError("conflict", "conflict"))).toBe("conflict");
    expect(flowErrorKey(new Error("x"))).toBe("failed");
  });
});
