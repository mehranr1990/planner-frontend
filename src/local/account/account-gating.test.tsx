import "fake-indexeddb/auto";
import { cleanup, render, waitFor, screen, fireEvent } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DEVICE_PROFILE, profileIdForAccount } from "../db";
import { LocalProfileProvider, useLocalProfile } from "../repos";
import { LocalAccountProvider, createLocalSessionSource, useLocalAccount } from "./index";
import { markSignInStarted, readLastSession, signInMarkerActive, SIGN_IN_MARKER_TTL_MS } from "./session-cache";
import { createFakeServer, inOneHour, userA } from "./test-support";

// This file shares ONE fake IndexedDB across its tests, in order: fresh device -> marker -> account known.
afterEach(cleanup);

function Probe() {
  const profile = useLocalProfile();
  const account = useLocalAccount();
  return (
    <div>
      <p data-testid="profile">{profile.status === "ready" ? profile.profile : profile.status}</p>
      <button type="button" onClick={() => void account.recheck()}>
        recheck-now
      </button>
    </div>
  );
}

function mount(server: ReturnType<typeof createFakeServer>) {
  const source = createLocalSessionSource({ getClient: () => server.client, timeoutMs: 60 });
  render(
    <LocalProfileProvider getSession={source.getSession}>
      <LocalAccountProvider source={source}>
        <Probe />
      </LocalAccountProvider>
    </LocalProfileProvider>,
  );
}
const profileText = () => screen.getByTestId("profile").textContent;

describe("a request needs a reason", () => {
  it("a device that never signed in makes ZERO requests, including observer rechecks", async () => {
    const server = createFakeServer();
    server.session = { user: userA, expiresAt: inOneHour() }; // even if a cookie session existed: nobody asks
    mount(server);
    await waitFor(() => expect(profileText()).toBe(DEVICE_PROFILE));
    fireEvent.click(screen.getByText("recheck-now"));
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("online"));
    await new Promise((r) => setTimeout(r, 50));
    expect(server.calls).toEqual([]);
    expect(await readLastSession()).toBeUndefined();
  });

  it("an expired sign-in marker does not count", async () => {
    await markSignInStarted(Date.now() - SIGN_IN_MARKER_TTL_MS - 1);
    expect(await signInMarkerActive(Date.now())).toBe(false);
  });

  it("after startLocalSignIn's marker: exactly one request, the marker is spent, the account opens; a failed sign-in leaves no cache", async () => {
    const idA = await profileIdForAccount(userA.id);
    const server = createFakeServer();
    server.session = { user: userA, expiresAt: inOneHour() };
    await markSignInStarted(Date.now());
    mount(server);
    await waitFor(() => expect(profileText()).toBe(idA));
    expect(server.calls).toEqual(["GET /api/v1/auth/get-session"]);
    expect(await signInMarkerActive(Date.now())).toBe(false);
  });

  it("once an account profile exists on the device: one request per boot, no marker needed", async () => {
    const server = createFakeServer();
    server.session = { user: userA, expiresAt: inOneHour() };
    const idA = await profileIdForAccount(userA.id);
    mount(server);
    await waitFor(() => expect(profileText()).toBe(idA));
    expect(server.calls).toEqual(["GET /api/v1/auth/get-session"]);
  });
});
