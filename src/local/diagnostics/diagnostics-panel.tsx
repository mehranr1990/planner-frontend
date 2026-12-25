"use client";

// Settings panel: prepares the diagnostics JSON, previews it, and saves it as a local file. No network call is made.
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { downloadBlob, cardClass, mutedClass } from "../device/ui";
import { getStorageStatus } from "../db/storage";
import type { LocalDb, ProfileMode } from "../db/types";
import { useUpdateEnv } from "../update/env";
import { buildDiagnostics, defaultDiagnosticsEnv, diagnosticsFilename, type DiagnosticsEnv } from "./build-diagnostics";

const INCLUDED = ["build", "schema", "browser", "storage", "tables", "outbox", "restore", "worker"] as const;
const EXCLUDED = ["content", "ids", "account", "nothing"] as const;

/** The worker snapshot when an update env exists (provider or registered default); undefined otherwise. */
function useSwSnapshot(): DiagnosticsEnv["serviceWorker"] {
  let env: ReturnType<typeof useUpdateEnv> | null = null;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks -- throws only after its useContext call, so hook order stays stable
    env = useUpdateEnv();
  } catch {
    env = null;
  }
  return env?.swStore.getSnapshot();
}

export function DiagnosticsPanel({ db, mode, env }: { db: LocalDb; mode: ProfileMode; env?: Partial<DiagnosticsEnv> }) {
  const t = useTranslations("LocalDiagnostics");
  const sw = useSwSnapshot();
  const [state, setState] = useState<{ s: "idle" } | { s: "busy" } | { s: "error" } | { s: "ready"; json: string; filename: string }>({ s: "idle" });

  const prepare = async () => {
    setState({ s: "busy" });
    try {
      const full: DiagnosticsEnv = { ...defaultDiagnosticsEnv(), storage: getStorageStatus, serviceWorker: sw, ...env };
      const d = await buildDiagnostics(db, { mode }, full);
      setState({ s: "ready", json: JSON.stringify(d, null, 2), filename: diagnosticsFilename(d) });
    } catch {
      setState({ s: "error" });
    }
  };

  return (
    <section aria-labelledby="local-diagnostics-title" className={cardClass}>
      <h2 id="local-diagnostics-title" className="font-semibold">
        {t("title")}
      </h2>
      <p className={mutedClass}>{t("intro")}</p>
      <div className="flex flex-col gap-1">
        <h3 className="font-medium">{t("included.title")}</h3>
        <ul className="list-disc ps-5">
          {INCLUDED.map((k) => (
            <li key={k}>{t(`included.${k}`)}</li>
          ))}
        </ul>
      </div>
      <div className="flex flex-col gap-1">
        <h3 className="font-medium">{t("excluded.title")}</h3>
        <ul className="list-disc ps-5">
          {EXCLUDED.map((k) => (
            <li key={k}>{t(`excluded.${k}`)}</li>
          ))}
        </ul>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={prepare} disabled={state.s === "busy"}>
          {state.s === "busy" ? t("preparing") : t("prepare")}
        </Button>
        {state.s === "ready" ? (
          <Button type="button" size="sm" onClick={() => downloadBlob(new Blob([state.json], { type: "application/json" }), state.filename)}>
            {t("download")}
          </Button>
        ) : null}
      </div>
      {state.s === "error" ? (
        <p role="alert" className="rounded-md border border-outline bg-danger-soft p-3 text-danger-text">
          {t("failed")}
        </p>
      ) : null}
      {state.s === "ready" ? (
        <div className="flex flex-col gap-1">
          <p role="status">{t("ready")}</p>
          <h3 className="font-medium">{t("previewTitle")}</h3>
          <p className={mutedClass}>{t("previewHint")}</p>
          {/* JSON is technical and always left-to-right; max-h + overflow keep a 390px screen from scrolling sideways. */}
          <pre dir="ltr" tabIndex={0} className="max-h-64 overflow-auto rounded-md border border-outline p-3 text-xs">
            {state.json}
          </pre>
        </div>
      ) : null}
    </section>
  );
}
