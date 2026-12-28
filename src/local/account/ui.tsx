"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DEVICE_PROFILE, type ProfileMode } from "../db";
import { useBootLang } from "../boot/use-lang";
import { useLocalProfile } from "../repos/provider";
import type { BootLang } from "../boot/messages";
import { at } from "./messages";
import { useLocalAccount } from "./provider";
import { startLocalSignIn } from "./sign-in";

const card = "flex flex-col gap-2 rounded-lg border border-outline bg-raised p-4 text-sm text-fg";
const muted = "text-fg-secondary";

function Notice({ title, children, testId }: { title: string; children: ReactNode; testId: string }) {
  return (
    <section role="status" aria-label={title} data-local-account={testId} className={card}>
      <h2 className="font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/**
 * Non-blocking notices above the routed screen. Nothing here switches the profile by itself and nothing blocks:
 * (1) first time an account's own profile opened next to older data: "kept separate", (2) a different account is
 * signed in than the open data's, offering to switch, (3) the account profile is open but the session ended.
 */
export function AccountNotices({ lang }: { lang: BootLang }) {
  const account = useLocalAccount();
  const [signedOutHidden, setSignedOutHidden] = useState(false);
  const showSignedOut = account.session === "signed-out" && account.openAccountRef !== undefined && !signedOutHidden;
  return (
    <>
      {account.transition ? (
        <Notice testId="transition" title={at(account.transition.from === DEVICE_PROFILE ? "transitionTitle" : "transitionTitleAccount", lang)}>
          <p>{at(account.transition.from === DEVICE_PROFILE ? "transitionBody" : "transitionBodyAccount", lang)}</p>
          <div className="flex flex-wrap gap-2">
            {account.transition.from === DEVICE_PROFILE ? (
              <Button size="sm" variant="outline" onClick={() => void account.switchToDevice()}>
                {at("useDeviceData", lang)}
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={() => void account.dismissTransition()}>
              {at("dismiss", lang)}
            </Button>
          </div>
        </Notice>
      ) : null}
      {account.mismatch && !account.mismatchKept ? (
        <Notice testId="mismatch" title={at("mismatchTitle", lang)}>
          <p>{at("mismatchBody", lang)}</p>
          {account.label ? (
            <p dir="auto" className={muted}>
              {account.label}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => void account.switchToAccount()}>
              {at("openAccountData", lang)}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void account.keepCurrent()}>
              {at("keepCurrent", lang)}
            </Button>
          </div>
        </Notice>
      ) : null}
      {showSignedOut ? (
        <Notice testId="signed-out" title={at("signedOutTitle", lang)}>
          <p>{at("signedOutBody", lang)}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => void startLocalSignIn()}>
              {at("signIn", lang)}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setSignedOutHidden(true)}>
              {at("dismiss", lang)}
            </Button>
          </div>
        </Notice>
      ) : null}
    </>
  );
}

export function ConnectedAccountNotices() {
  return <AccountNotices lang={useBootLang()} />;
}

function modeText(mode: ProfileMode, lang: BootLang): string {
  if (mode === "no-account") return at("modeNoAccount", lang);
  return mode === "account-sync-on" ? at("modeSyncOn", lang) : at("modeSyncOff", lang);
}

/** Settings status: who is signed in, which data is open, what mode. Honest about "could not check". */
export function AccountStatusCard({ lang, mode }: { lang: BootLang; mode: ProfileMode }) {
  const account = useLocalAccount();
  const [signOutFailed, setSignOutFailed] = useState(false);
  const accountText =
    account.session === "checking"
      ? at("accountChecking", lang)
      : account.session === "signed-in"
        ? at("accountSignedIn", lang)
        : account.session === "signed-out"
          ? account.expiredByClock
            ? at("expiredByClock", lang)
            : at("accountSignedOut", lang)
          : at("accountUnknown", lang);
  return (
    <section role="region" aria-label={at("statusTitle", lang)} data-local-account="status" className={card}>
      <h2 className="font-semibold">{at("statusTitle", lang)}</h2>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt className={muted}>{at("account", lang)}</dt>
        <dd data-account-session={account.session}>
          {accountText}
          {account.session === "signed-in" && account.label ? (
            <span dir="auto" className={muted}>
              {" "}
              ({account.label})
            </span>
          ) : null}
        </dd>
        <dt className={muted}>{at("dataShown", lang)}</dt>
        <dd>{account.openAccountRef !== undefined ? at("dataAccount", lang) : at("dataDevice", lang)}</dd>
        <dt className={muted}>{at("mode", lang)}</dt>
        <dd>{modeText(mode, lang)}</dd>
      </dl>
      {account.session === "signed-in" ? <p className={muted}>{at("signedInNoUpload", lang)}</p> : null}
      <p className={muted}>{at("separateNote", lang)}</p>
      {signOutFailed ? (
        <p role="alert" className="text-danger-text">
          {at("signOutFailed", lang)}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {account.session !== "signed-in" ? (
          <Button size="sm" variant="outline" onClick={() => void startLocalSignIn()}>
            {at("signIn", lang)}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setSignOutFailed(false);
              void account.signOut().then((result) => setSignOutFailed(result === "failed"));
            }}
          >
            {at("signOut", lang)}
          </Button>
        )}
        {account.mismatch ? (
          <Button size="sm" onClick={() => void account.switchToAccount()}>
            {at("openAccountData", lang)}
          </Button>
        ) : null}
        {account.openAccountRef !== undefined ? (
          <Button size="sm" variant="ghost" onClick={() => void account.switchToDevice()}>
            {at("useDeviceData", lang)}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" onClick={() => void account.recheck()}>
          {at("recheck", lang)}
        </Button>
      </div>
    </section>
  );
}

export function ConnectedAccountStatusCard({ mode }: { mode?: ProfileMode }) {
  const lang = useBootLang();
  const profile = useLocalProfile();
  return <AccountStatusCard lang={lang} mode={mode ?? profile.mode} />;
}
