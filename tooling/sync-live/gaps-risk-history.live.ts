/* Coverage gap: the change history of a risk (PROJECT_RISK_HISTORY, pull only). */
import { describe, expect, it } from "vitest";
import { createAccount, createDevice, type Device } from "./device"; // first: it installs IndexedDB

const history = async (device: Device) =>
  ((await device.db.table("projectRiskHistory").toArray()) as Record<string, unknown>[])
    .map((row) => ({ riskId: row.riskId, projectId: row.projectId, field: row.field, from: row.from ?? null, to: row.to ?? null }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
const settle = async (...devices: Device[]) => {
  for (let round = 0; round < 3; round++) for (const device of devices) await device.run();
};

describe("risk history", () => {
  it("changes made on one device read on the other, once each", async () => {
    const account = await createAccount();
    const a = await createDevice(account);
    await a.turnOn();
    await a.run();
    const project = await a.repos.projectCreate.create({ name: "P", key: "RSK", template: "kanban", startDate: "2026-12-01", endDate: "2027-03-01" });
    const pid = project.id;
    const risk = await a.repos.projectWork.createRegisterItem(pid, { kind: "RISK", title: "Late", description: "", severity: "HIGH", mitigation: "", probability: 60 });
    await settle(a);
    const stored = async () => (await a.db.table("projectRisks").get(risk)) as { rev: number };
    await a.repos.risks.update(pid, risk, { severity: "critical", status: "mitigating" }, (await stored()).rev);
    await settle(a);

    const b = await createDevice(account);
    await b.turnOn();
    await settle(b, a);
    const seen = await history(b);
    expect(seen).toEqual(expect.arrayContaining([
      { riskId: risk, projectId: pid, field: "created", from: null, to: null },
      { riskId: risk, projectId: pid, field: "severity", from: "high", to: "critical" },
      { riskId: risk, projectId: pid, field: "status", from: "open", to: "mitigating" },
    ]));
    expect(seen).toHaveLength(3);
    expect(await history(a)).toEqual(seen);
    expect((await a.engine.status()).waiting).toEqual([]);
  });
});
