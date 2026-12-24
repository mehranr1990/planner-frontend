import { act, render, renderHook } from "@testing-library/react";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addLeaveHook, getBootId, getLocationSnapshot, installClickDelegation, localNavigate, runLeaveHooks, setUrlModeForTests } from "./navigation";
import { LocalNavigationScope } from "./router-context";

// The global test setup mocks next/navigation; this file needs the real hooks to prove the context seam.
vi.mock("next/navigation", async () => await vi.importActual("next/navigation"));

beforeEach(() => {
  setUrlModeForTests("prefix");
  window.history.replaceState(null, "", "/local/personal/tasks?view=list");
});
afterEach(() => setUrlModeForTests(undefined));

describe("localNavigate", () => {
  it("pushes the served URL without a document load and reports the logical path", () => {
    const before = window.history.length;
    localNavigate("/personal/tasks/42");
    expect(window.location.pathname).toBe("/local/personal/tasks/42");
    expect(window.history.length).toBe(before + 1);
    expect(getLocationSnapshot()).toMatchObject({ pathname: "/personal/tasks/42", drawer: true, from: "/personal/tasks?view=list" });
  });
  it("uses the page form for create, for detail -> detail and for replace", () => {
    localNavigate("/personal/tasks/create");
    expect(getLocationSnapshot().drawer).toBe(false);
    localNavigate("/personal/tasks");
    localNavigate("/personal/tasks/1", { replace: true });
    expect(getLocationSnapshot()).toMatchObject({ pathname: "/personal/tasks/1", drawer: false });
  });
  it("a state marker from another document is ignored", () => {
    window.history.replaceState({ planexaLocal: { boot: "old-document", drawer: true, from: "/personal/tasks" } }, "", "/local/personal/tasks/9");
    expect(getBootId()).not.toBe("old-document");
    expect(getLocationSnapshot().drawer).toBe(false);
  });
  it("keeps the drawer marker on a same-page replace (query-string filters)", () => {
    localNavigate("/personal/tasks/5");
    localNavigate("/personal/tasks/5?x=1", { replace: true });
    expect(getLocationSnapshot().drawer).toBe(true);
  });
  it("leave hooks never throw into the caller", () => {
    const off = addLeaveHook(() => {
      throw new Error("x");
    });
    expect(() => runLeaveHooks()).not.toThrow();
    off();
  });
});

describe("click delegation", () => {
  it("turns an anchor click into pushState and marks it defaultPrevented", () => {
    const off = installClickDelegation();
    const link = document.createElement("a");
    link.setAttribute("href", "/personal/tasks/77");
    document.body.append(link);
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    link.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(window.location.pathname).toBe("/local/personal/tasks/77");
    const modified = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ctrlKey: true });
    link.dispatchEvent(modified);
    expect(modified.defaultPrevented).toBe(false);
    off();
    link.remove();
  });
  it("runs the leave hooks before a link to an online page, without taking the click", () => {
    const off = installClickDelegation();
    const hook = vi.fn();
    const offHook = addLeaveHook(hook);
    const link = document.createElement("a");
    link.setAttribute("href", "/notifications");
    link.addEventListener("click", (e) => e.preventDefault()); // keep jsdom from "navigating"
    document.body.append(link);
    link.click();
    expect(hook).toHaveBeenCalledOnce();
    expect(window.location.pathname).toBe("/local/personal/tasks");
    offHook();
    off();
    link.remove();
  });
});

describe("real screens' next/navigation hooks inside the local scope", () => {
  function Probe({ out }: { out: Record<string, unknown> }) {
    out.router = useRouter();
    out.pathname = usePathname();
    out.search = useSearchParams()?.get("view");
    out.params = useParams();
    return null;
  }
  it("see the logical path, the query and a router that stays local", () => {
    const out: Record<string, unknown> = {};
    render(
      <LocalNavigationScope location={{ pathname: "/personal/tasks", search: "?view=board" }} params={{ id: "1" }}>
        <Probe out={out} />
      </LocalNavigationScope>,
    );
    expect(out.pathname).toBe("/personal/tasks");
    expect(out.search).toBe("board");
    expect(out.params).toEqual({ id: "1" });
    act(() => (out.router as { push(h: string): void }).push("/personal/tasks/create"));
    expect(window.location.pathname).toBe("/local/personal/tasks/create");
    act(() => (out.router as { replace(h: string): void }).replace("/personal/tasks?view=x"));
    expect(window.location.pathname + window.location.search).toBe("/local/personal/tasks?view=x");
    expect(() => (out.router as { refresh(): void }).refresh()).not.toThrow();
  });
  it("keeps one router instance across rerenders", () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <LocalNavigationScope location={{ pathname: "/personal/tasks", search: "" }}>{children}</LocalNavigationScope>
    );
    const { result, rerender } = renderHook(() => useRouter().push, { wrapper });
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });
});
