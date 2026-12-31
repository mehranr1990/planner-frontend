"use client";

// Minimal local shell frame. The real ShellFrame is not reused: its layout feeds it sample workspaces/profile
// fixtures, its profile menu signs out, and its schedule island branches on the live API: all fabricated or
// server-bound in a local-only tree. This one shows only what is true on this device.
import { DeviceNotices } from "../routes/screens/device-section";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { startLocalSignIn } from "../account";
import { DEVICE_FLAG_KEYS, useDeviceFlag, useProfileName } from "../device";
import { ReloadRequiredNotice, UpdateBanner, useLocalProfile } from "./adapters";
import { bootMessages as m, bt, type BootLang } from "./messages";
import { LocalShell } from "./local-shell";
import { useBootLang } from "./use-lang";


/** First run without an account: the sign-in choice comes first, and it can be skipped; skipping asks for a name. */
function LoginGate({ lang, onDone }: { lang: BootLang; onDone: (name: string) => void }) {
  const [offline, setOffline] = useState(false);
  const [step, setStep] = useState<"login" | "name">("login");
  const [name, setName] = useState("");
  return (
    <main
      id="main-content"
      data-local-login-gate
      className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-5 p-6 text-center outline-none"
    >
      {step === "login" ? (
        <>
          <h1 className="text-2xl font-bold">{bt(m.loginTitle, lang)}</h1>
          <p className="text-fg-secondary">{bt(m.loginBody, lang)}</p>
          {offline ? (
            <p role="alert" className="text-sm text-danger-text">
              {bt(m.loginOffline, lang)}
            </p>
          ) : null}
          <div className="flex flex-col gap-2">
            <Button
              data-local-ignore
              onClick={() => {
                if (!navigator.onLine) return setOffline(true);
                void startLocalSignIn();
              }}
            >
              {bt(m.loginSignIn, lang)}
            </Button>
            <Button data-local-ignore variant="ghost" onClick={() => setStep("name")}>
              {bt(m.loginSkip, lang)}
            </Button>
          </div>
        </>
      ) : (
        <form
          method="post"
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            onDone(name);
          }}
        >
          <h1 className="text-2xl font-bold">{bt(m.nameTitle, lang)}</h1>
          <p className="text-fg-secondary">{bt(m.nameBody, lang)}</p>
          <input
            data-local-ignore
            autoFocus
            value={name}
            maxLength={60}
            onChange={(event) => setName(event.target.value)}
            placeholder={bt(m.namePlaceholder, lang)}
            aria-label={bt(m.nameTitle, lang)}
            className="min-h-12 rounded-field bg-subtle px-4 text-center text-body outline-none focus-visible:focus-ring"
          />
          <Button data-local-ignore type="submit">
            {bt(m.nameContinue, lang)}
          </Button>
        </form>
      )}
    </main>
  );
}

export function LocalFrame({ children }: { children: ReactNode }) {
  const lang = useBootLang();
  const { db, mode } = useLocalProfile();
  const skipped = useDeviceFlag(db, DEVICE_FLAG_KEYS.loginGateSkipped);
  const profileName = useProfileName(db);
  if (mode === "no-account" && !skipped.loading && !skipped.isSet) {
    return (
      <div data-local-frame className="min-h-dvh bg-canvas text-fg">
        <LoginGate
          lang={lang}
          onDone={(name) => {
            profileName.save(name);
            skipped.set();
          }}
        />
      </div>
    );
  }
  return (
    <div data-local-frame className="flex min-h-dvh flex-col bg-canvas text-fg">
      <LocalShell>
        <div className="flex flex-col gap-2 empty:hidden">
          <ReloadRequiredNotice locale={lang} />
          <UpdateBanner locale={lang} />
        </div>
        <DeviceNotices />
        {children}
      </LocalShell>
    </div>
  );
}
