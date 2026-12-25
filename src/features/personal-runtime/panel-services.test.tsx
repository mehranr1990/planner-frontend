import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DataProvider } from "@/data/provider";
import type { Repositories } from "@/data/repositories";
import { PanelServicesProvider, SharedTaskLinkNoticeProvider, useSharedTaskLinkNotice, usePanelServices, type PanelServices } from "./panel-services";

const gap = { labels: "gap-labels", recurrence: "gap-recurrence", occurrences: "gap-occurrences", taskRecords: "gap-records" } as unknown as PanelServices;
const seam = { recurrence: "seam-recurrence", occurrences: "seam-occurrences" } as unknown as Partial<PanelServices>;

function Probe() {
  const services = usePanelServices() as unknown as Record<string, string> | undefined;
  return <span data-testid="out">{services ? [services.labels, services.recurrence, services.occurrences, services.taskRecords].join("|") : "none"}</span>;
}

const repositories = (personalGap?: PanelServices) => ({ personalGap }) as unknown as Repositories;

describe("usePanelServices", () => {
  it("is exactly personalGap when nothing provides an override (online)", () => {
    render(<DataProvider repositories={repositories(gap)}><Probe /></DataProvider>);
    expect(screen.getByTestId("out").textContent).toBe("gap-labels|gap-recurrence|gap-occurrences|gap-records");
  });

  it("is undefined without personalGap and without an override (the panels render nothing)", () => {
    render(<DataProvider repositories={repositories()}><Probe /></DataProvider>);
    expect(screen.getByTestId("out").textContent).toBe("none");
  });

  it("an override works without any personalGap (task detail) and falls back per namespace when there is one (calendar)", () => {
    const { unmount } = render(<DataProvider repositories={repositories()}><PanelServicesProvider value={{ ...seam, labels: "seam-labels", taskRecords: "seam-records" } as never}><Probe /></PanelServicesProvider></DataProvider>);
    expect(screen.getByTestId("out").textContent).toBe("seam-labels|seam-recurrence|seam-occurrences|seam-records");
    unmount();
    render(<DataProvider repositories={repositories(gap)}><PanelServicesProvider value={seam}><Probe /></PanelServicesProvider></DataProvider>);
    expect(screen.getByTestId("out").textContent).toBe("gap-labels|seam-recurrence|seam-occurrences|gap-records");
  });
});

describe("useSharedTaskLinkNotice", () => {
  function Notice() {
    return <>{useSharedTaskLinkNotice() ?? "live"}</>;
  }
  it("is null online and the provided notice offline", () => {
    const { container, unmount } = render(<Notice />);
    expect(container.textContent).toBe("live");
    unmount();
    const offline = render(<SharedTaskLinkNoticeProvider value={<b>not offline</b>}><Notice /></SharedTaskLinkNoticeProvider>);
    expect(offline.container.textContent).toBe("not offline");
  });
});
