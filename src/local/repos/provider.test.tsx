import "fake-indexeddb/auto";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEVICE_PROFILE, dbNameFor, profileIdForAccount } from "../db";
import { LocalProfileProvider, useLocalProfile, useLocalRepositories } from "./index";

let fetchSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network"));
});
afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  fetchSpy.mockRestore();
});

function Probe() {
  const state = useLocalProfile();
  const repos = useLocalRepositories();
  return (
    <div>
      <span data-testid="profile">{state.profile}</span>
      <span data-testid="mode">{state.mode}</span>
      <span data-testid="status">{state.status}</span>
      <span data-testid="repos">{repos ? "yes" : "no"}</span>
      <button onClick={state.reopen}>reopen</button>
      <button onClick={state.refreshSession}>refresh</button>
    </div>
  );
}

describe("LocalProfileProvider", () => {
  it("opens the device profile without any session source", async () => {
    render(
      <LocalProfileProvider>
        <Probe />
      </LocalProfileProvider>,
    );
    expect(screen.getByTestId("status").textContent).toBe("opening");
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("ready"));
    expect(screen.getByTestId("profile").textContent).toBe(DEVICE_PROFILE);
    expect(screen.getByTestId("mode").textContent).toBe("no-account");
    expect(screen.getByTestId("repos").textContent).toBe("yes");
  });

  it("opens the account profile for an injected session and falls back to the last active profile when the session is unknown", async () => {
    let session: { userId: string } | null | "unknown" = { userId: "prov-a" };
    const getSession = vi.fn(async () => {
      if (session === "unknown") throw new Error("offline");
      return session;
    });
    render(
      <LocalProfileProvider getSession={getSession}>
        <Probe />
      </LocalProfileProvider>,
    );
    const accountProfile = await profileIdForAccount("prov-a");
    await waitFor(() => expect(screen.getByTestId("profile").textContent).toBe(accountProfile));
    expect(screen.getByTestId("mode").textContent).toBe("account-sync-off");

    session = "unknown"; // offline: keep the last active profile, never the device by accident
    act(() => screen.getByText("refresh").click());
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("ready"));
    expect(screen.getByTestId("profile").textContent).toBe(accountProfile);

    session = null; // signed out: device profile, account data stays untouched
    act(() => screen.getByText("refresh").click());
    await waitFor(() => expect(screen.getByTestId("profile").textContent).toBe(DEVICE_PROFILE));
  });

  it("goes to 'closed' when the connection closes and does not reopen by itself", async () => {
    render(
      <LocalProfileProvider>
        <Probe />
      </LocalProfileProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("ready"));
    // Another tab (newer build) upgrades the schema: our connection receives versionchange and closes.
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(dbNameFor(DEVICE_PROFILE), 9999);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
    await waitFor(() => expect(screen.getByTestId("status").textContent).toBe("closed"));
    expect(screen.getByTestId("repos").textContent).toBe("no");
    // Not reopened silently (the tab may hold unsaved drafts).
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByTestId("status").textContent).toBe("closed");
  });
});
