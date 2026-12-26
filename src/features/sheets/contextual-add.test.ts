import { describe, expect, it } from "vitest";
import { contextualTarget } from "./contextual-add";

describe("contextualTarget", () => {
  it("adds what the current page is about", () => {
    expect(contextualTarget("/personal/finance")).toEqual({ sheet: "expense" });
    expect(contextualTarget("/personal/notes/abc")).toEqual({ sheet: "note" });
    expect(contextualTarget("/personal/habits")).toEqual({ sheet: "habit" });
    expect(contextualTarget("/personal/goals/x")).toEqual({ sheet: "goal" });
    expect(contextualTarget("/personal/journal")).toEqual({ sheet: "mood" });
    expect(contextualTarget("/personal/calendar")).toEqual({ event: true });
  });

  it("falls back to Quick Add elsewhere", () => {
    expect(contextualTarget("/personal")).toEqual({ sheet: "quick-add" });
    expect(contextualTarget("/personal/tasks")).toEqual({ sheet: "quick-add" });
    expect(contextualTarget("/personal/financeX")).toEqual({ sheet: "quick-add" });
  });
});
