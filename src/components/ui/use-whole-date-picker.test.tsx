import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useWholeDatePicker } from "./use-whole-date-picker";

/* jsdom has no layout: the popover's room and height are given. */
function popover(room: () => number, height: number, picker: boolean) {
  const node = document.createElement("div");
  if (picker) node.innerHTML = '<div data-date-picker=""></div>';
  Object.defineProperties(node, { scrollHeight: { value: height }, offsetHeight: { value: height }, clientHeight: { value: height } });
  vi.spyOn(window, "getComputedStyle").mockReturnValue({ getPropertyValue: () => `${room()}px` } as unknown as CSSStyleDeclaration);
  return node;
}

afterEach(() => vi.restoreAllMocks());

describe("useWholeDatePicker", () => {
  it("slides over the trigger by what the picker is missing, and stops there", async () => {
    let room = 316;
    const node = popover(() => room, 493, true);
    const { result } = renderHook(() => useWholeDatePicker(node));
    await waitFor(() => expect(result.current).toBe(177));
    room = 493;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(result.current).toBe(177);
  });

  it("leaves a picker that fits, and any other popover, alone", async () => {
    for (const [room, picker] of [[600, true], [100, false]] as const) {
      const node = popover(() => room, 493, picker);
      const { result } = renderHook(() => useWholeDatePicker(node));
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(result.current).toBe(0);
    }
  });

  it("finds a picker a menu shows later, and lets go when it is taken away", async () => {
    const node = popover(() => 316, 493, false);
    const { result } = renderHook(() => useWholeDatePicker(node));
    await new Promise((resolve) => setTimeout(resolve, 60));
    node.innerHTML = '<div data-date-picker=""></div>';
    await waitFor(() => expect(result.current).toBe(177));
    node.innerHTML = "";
    await waitFor(() => expect(result.current).toBe(0));
  });
});
