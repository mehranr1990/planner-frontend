import "fake-indexeddb/auto";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEVICE_PROFILE, profileIdForAccount } from "../db";
import { activateProfileForSession, LocalProfileProvider, useLocalProfile } from "../repos";
import { AccountNotices, AccountStatusCard, LocalAccountProvider, createLocalSessionSource, useLocalAccount } from "./index";
import { deleteMeta } from "./registry-meta";
import { markSignInStarted } from "./session-cache";
import { createFakeServer, inOneHour, userA, userB } from "./test-support";

afterEach(cleanup);
beforeEach(async () => {
  for (const key of ["account.lastSession", "account.declinedUserId", "account.transition"]) await deleteMeta(key);
  await activateProfileForSession(null, { syncEnabled: false });
  await markSignInStarted(Date.now());
});

function Probe() {
  const profile = useLocalProfile();
  const account = useLocalAccount();
  return (
    <div>
      <p data-testid="profile">{profile.status === "ready" ? profile.profile : profile.status}</p>
      <p data-testid="mode">{profile.mode}</p>
      <p data-testid="session">{account.session}</p>
      <button type="button" onClick={() => void account.recheck()}>
        recheck-now
      </button>
      <AccountNotices lang="en" />
      <AccountStatusCard lang="en" mode={profile.mode} />
    </div>
  );
}

function mount() {
  const server = createFakeServer();
  const source = createLocalSessionSource({ getClient: () => server.client, timeoutMs: 60 });
  render(
    <LocalProfileProvider getSession={source.getSession}>
      <LocalAccountProvider source={source}>
        <Probe />
      </LocalAccountProvider>
    </LocalProfileProvider>,
  );
  return { server, source };
}

const profileText = () => screen.getByTestId("profile").textContent;

describe("local tab with the real profile provider", () => {
  it("a different signed-in account never hot-swaps the open profile; switching is explicit and reopens that account's own profile", async () => {
    const idA = await profileIdForAccount(userA.id);
    const idB = await profileIdForAccount(userB.id);
    const server = createFakeServer();
    server.session = { user: userA, expiresAt: inOneHour() };
    const source = createLocalSessionSource({ getClient: () => server.client, timeoutMs: 60 });
    render(
      <LocalProfileProvider getSession={source.getSession}>
        <LocalAccountProvider source={source}>
          <Probe />
        </LocalAccountProvider>
      </LocalProfileProvider>,
    );
    await waitFor(() => expect(profileText()).toBe(idA));
    expect(screen.getByTestId("mode").textContent).toBe("account-sync-off");
    await waitFor(() => expect(screen.getByTestId("session").textContent).toBe("signed-in"));
    expect(screen.queryByText("A different account is signed in")).toBeNull();
    // Boot = exactly ONE session read (profile provider and account observer share it), and nothing else.
    expect(server.calls).toEqual(["GET /api/v1/auth/get-session"]);

    // B signs in elsewhere (same cookie jar) while this tab is open.
    server.session = { user: userB, expiresAt: inOneHour() };
    fireEvent.click(screen.getByText("recheck-now"));
    await screen.findByText("A different account is signed in");
    expect(profileText()).toBe(idA); // still A's data: no silent switch
    expect(server.calls.every((c) => c === "GET /api/v1/auth/get-session")).toBe(true);

    // "Keep what is open" hides the notice and stays on A.
    fireEvent.click(screen.getByText("Keep what is open"));
    await waitFor(() => expect(screen.queryByText("A different account is signed in")).toBeNull());
    expect(profileText()).toBe(idA);

    // Explicit switch from Settings: B's own profile opens.
    fireEvent.click(screen.getByText("Open this account's data"));
    await waitFor(() => expect(profileText()).toBe(idB));
    expect(screen.getByTestId("mode").textContent).toBe("account-sync-off");
  });

  it("booted signed out: a later sign-in elsewhere only shows the notice (no swap); offline reads as unknown, not signed out", async () => {
    const { server } = mount();
    await waitFor(() => expect(profileText()).toBe(DEVICE_PROFILE));
    await waitFor(() => expect(server.calls.length).toBe(1)); // the boot read (signed out)
    server.session = { user: userA, expiresAt: inOneHour() };
    fireEvent.click(screen.getByText("recheck-now"));
    await waitFor(() => expect(screen.getByTestId("session").textContent).toBe("signed-in"));
    // Boot ran while signed out: device stays open; the account is only observed (notice, no swap).
    await screen.findByText("A different account is signed in");
    expect(profileText()).toBe(DEVICE_PROFILE);

    server.mode = "offline";
    fireEvent.click(screen.getByText("recheck-now"));
    await waitFor(() => expect(screen.getByTestId("session").textContent).toBe("unknown"));
    expect(profileText()).toBe(DEVICE_PROFILE);
    expect(screen.getByText(/could not be checked/)).toBeTruthy();
  });

  it("signed out while an account profile is open: banner, data stays, 'Use device data' is an explicit switch", async () => {
    const idA = await profileIdForAccount(userA.id);
    const server = createFakeServer();
    server.session = { user: userA, expiresAt: inOneHour() };
    const source = createLocalSessionSource({ getClient: () => server.client, timeoutMs: 60 });
    render(
      <LocalProfileProvider getSession={source.getSession}>
        <LocalAccountProvider source={source}>
          <Probe />
        </LocalAccountProvider>
      </LocalProfileProvider>,
    );
    await waitFor(() => expect(profileText()).toBe(idA));

    server.session = null;
    fireEvent.click(screen.getByText("recheck-now"));
    await screen.findByText("You are signed out");
    expect(profileText()).toBe(idA);
    expect(screen.getByText("Your data on this device is unchanged and the app keeps working.")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getAllByText("Use device data")[0]!);
    });
    await waitFor(() => expect(profileText()).toBe(DEVICE_PROFILE));
  });

  it("first sign-in with older device data shows the non-blocking 'kept separate' notice, once", async () => {
    const idA = await profileIdForAccount(userA.id);
    const server = createFakeServer();
    server.session = { user: userA, expiresAt: inOneHour() };
    const source = createLocalSessionSource({ getClient: () => server.client, timeoutMs: 60 });
    render(
      <LocalProfileProvider getSession={source.getSession}>
        <LocalAccountProvider source={source}>
          <Probe />
        </LocalAccountProvider>
      </LocalProfileProvider>,
    );
    await waitFor(() => expect(profileText()).toBe(idA));
    await screen.findByText("Your account opened; this device's data stayed separate");
    expect(screen.getByText(/Nothing was copied, merged or uploaded/)).toBeTruthy();
    fireEvent.click(screen.getByText("Got it"));
    await waitFor(() => expect(screen.queryByText("Your account opened; this device's data stayed separate")).toBeNull());
  });
});
