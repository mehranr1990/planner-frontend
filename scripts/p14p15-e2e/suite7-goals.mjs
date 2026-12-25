// P14/P15 round 2, suite 7 section "goals": the real Goals screen (src/features/goals/*) on the local Dexie repositories, offline.
// Every check drives the UI, then reads the RAW IndexedDB: the row(s) + the EXACT outbox tuples written since the previous mark.
// Tables: captureGoals, captureGoalLog, captureLifeAreas (v5), tasks, outbox.
import { open, readDb, opsOf, createViaUi, taskByTitle, step } from "./lib.mjs";

const T = {
  goal: "GL goal alpha",
  area: "Glarea alpha",
  areaRenamed: "Glarea beta",
  areaNew: "Glarea gamma",
  target: "Read 100 pages",
  milestone: "GL milestone one",
  metric: "GL pages read",
  review: "GL reflection text",
  task: "gl-link-task",
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const pending = (o) => o.every((x) => x[4] === "pending");
/** Every outbox row after `seq` shares one createdAt: writeAtomic stamps ONE Date.now() per transaction, so this is the "one transaction" proof. */
const oneTx = (db, seq) => {
  const rows = db.outbox.filter((x) => (x.seq ?? 0) > seq);
  return rows.length > 0 && new Set(rows.map((x) => x.createdAt)).size === 1;
};

export default async function run(env) {
  const { page } = env;
  let goalId = null;
  let taskId = null;
  let metricId = null;
  const goalOf = (db) => db.captureGoals.find((r) => r.id === goalId);

  /** Opens the "Goal records and associations" panel and picks a component kind (Milestones | Metrics | Tasks | Habits). */
  const openManagement = async (kind) => {
    await page.getByRole("button", { name: "Goal records and associations" }).click();
    await page.getByRole("combobox", { name: "Goal component" }).click();
    await page.getByRole("option", { name: kind, exact: true }).click();
  };
  /** The metric form is the only form holding a "Unit" field (scopes Title/Weight away from the review form and the life-areas panel). */
  const metricForm = () => page.locator("form").filter({ has: page.getByLabel("Unit", { exact: true }) });

  await step("GL1", "create a goal with a Life area + target (sheet): goal row rev 1, area row, TARGET log, exactly [goal:create, lifeArea:create, goalLog:create] in ONE transaction", async () => {
    await open(page, "/goals");
    const pre = await readDb(page);
    await env.mark();
    const s0 = env.seq;
    await page.getByRole("button", { name: "New goal", exact: true }).click();
    const form = page.locator('form[data-goal-sheet="new"]');
    await form.waitFor({ timeout: 10000 });
    await form.getByPlaceholder("What do you want to achieve?").fill(T.goal);
    await form.getByPlaceholder("e.g. Health, side project").fill(T.area);
    await form.getByPlaceholder("What does done look like?").fill(T.target);
    await form.getByRole("button", { name: "Create goal" }).click();
    const { db, o } = await env.delta((d) => d.captureGoals.some((r) => r.title === T.goal));
    const g = db.captureGoals.find((r) => r.title === T.goal);
    goalId = g?.id ?? null;
    const a = db.captureLifeAreas.find((r) => r.title === T.area);
    const l = db.captureGoalLog.find((r) => r.goalId === goalId);
    // ensureLifeArea: position 0 for the first area, else last position + 1.
    const wantPos = pre.captureLifeAreas.length ? Math.max(...pre.captureLifeAreas.map((r) => r.position)) + 1 : 0;
    const pass =
      !!g && g.rev === 1 && g.area === T.area && g.target === T.target && g.lifecycle === "active" && g.progress === 0 && g.dueDay === undefined && g.milestones === undefined &&
      !!a && a.status === "ACTIVE" && a.rev === 1 && a.position === wantPos &&
      !!l && l.kind === "TARGET" && l.targetText === T.target && l.goalRevision === 1 &&
      same(opsOf(o), ["goal:create", "lifeArea:create", "goalLog:create"]) && same(o.map((x) => x[2]), [g.id, a.id, l.id]) && pending(o) && oneTx(db, s0);
    return [pass, { goal: g && { rev: g.rev, area: g.area, target: g.target, progress: g.progress }, area: a, log: l && { kind: l.kind, targetText: l.targetText }, wantPos, outbox: o }];
  });

  await step("GL2", "add a milestone from the Journey path: goal rev 2, milestone stored, nextStep follows it, exactly [goal:update@1]", async () => {
    await open(page, `/goals/${goalId}`);
    await env.mark();
    const s0 = env.seq;
    // A goal without milestones/measure shows the empty path with its own "Add milestone" button.
    await page.getByRole("button", { name: "Add milestone", exact: true }).first().click();
    const form = page.locator("form[data-add-milestone]");
    await form.getByLabel("New milestone").fill(T.milestone);
    await form.getByRole("button", { name: "Add", exact: true }).click();
    const { db, o } = await env.delta((d) => (goalOf(d)?.milestones?.length ?? 0) === 1);
    const g = goalOf(db);
    const m = g?.milestones?.[0];
    const pass =
      g?.rev === 2 && m?.title === T.milestone && m.dueDay === null && m.doneDay === null && typeof m.id === "string" && g.nextStep === T.milestone && g.nextStepDay === null && g.progress === 0 &&
      same(opsOf(o), ["goal:update@1"]) && o[0][2] === goalId && pending(o) && oneTx(db, s0);
    return [pass, { rev: g?.rev, milestones: g?.milestones, nextStep: g?.nextStep, outbox: o }];
  });

  await step("GL3", "add a metric (Goal records > Metrics, 20 of 100 pages): metric stored, goal becomes managed, measure + weighted progress 0.1, exactly [goal:update@2]", async () => {
    await open(page, `/goals/${goalId}`);
    await openManagement("Metrics");
    const form = metricForm();
    await form.getByLabel("Title", { exact: true }).fill(T.metric);
    await form.getByLabel("Unit", { exact: true }).fill("pages");
    await form.getByLabel("Numeric target", { exact: true }).fill("100");
    await form.getByLabel("Current value", { exact: true }).fill("20");
    await form.getByRole("switch", { name: "Contributes to progress" }).click();
    await env.mark();
    const s0 = env.seq;
    await form.getByRole("button", { name: "Save", exact: true }).click();
    const { db, o } = await env.delta((d) => (goalOf(d)?.metrics?.length ?? 0) === 1);
    const g = goalOf(db);
    const m = g?.metrics?.[0];
    metricId = m?.id ?? null;
    // progress = weighted share of contributing sources: the (open) milestone 0 and the metric 20/100 = 0.2, equal weights => 0.1
    const pass =
      g?.rev === 3 && g.managed === true && g.milestones?.length === 1 &&
      !!m && m.title === T.metric && m.unit === "pages" && m.baseline === "0" && m.target === "100" && m.current === "20" && m.contributes === true && m.weight === "1" &&
      same(g.measure, { current: 20, target: 100, unit: "pages" }) && g.progress === 0.1 &&
      same(opsOf(o), ["goal:update@2"]) && o[0][2] === goalId && pending(o) && oneTx(db, s0);
    return [pass, { rev: g?.rev, managed: g?.managed, metric: m, measure: g?.measure, progress: g?.progress, outbox: o }];
  });

  await step("GL4", "update the metric's progress (current 20 -> 60): same metric id, goal rev 4, progress 0.3, exactly [goal:update@3]", async () => {
    await open(page, `/goals/${goalId}`);
    await openManagement("Metrics");
    await page.getByRole("button", { name: T.metric, exact: true }).click(); // select the stored metric into the form
    const form = metricForm();
    await form.getByLabel("Current value", { exact: true }).fill("60");
    const before = goalOf(await readDb(page));
    await env.mark();
    const s0 = env.seq;
    await form.getByRole("button", { name: "Save", exact: true }).click();
    const { db, o } = await env.delta((d) => goalOf(d)?.metrics?.[0]?.current === "60");
    const g = goalOf(db);
    const m = g?.metrics?.[0];
    const pass =
      g?.rev === 4 && g.metrics.length === 1 && m.id === metricId && m.current === "60" && m.target === "100" && m.title === T.metric && m.updatedAt !== before.metrics[0].updatedAt &&
      same(g.measure, { current: 60, target: 100, unit: "pages" }) && g.progress === 0.3 &&
      same(opsOf(o), ["goal:update@3"]) && o[0][2] === goalId && pending(o) && oneTx(db, s0);
    return [pass, { rev: g?.rev, metric: m, progress: g?.progress, outbox: o }];
  });

  await step("GL5", "record a progress snapshot: goalLog SNAPSHOT 30.00 at goal rev 4 with the 2 sources, goal row untouched, exactly [goalLog:create]", async () => {
    await open(page, `/goals/${goalId}`);
    await page.getByRole("button", { name: "Goal records and associations" }).click();
    const goalBefore = goalOf(await readDb(page));
    await env.mark();
    const s0 = env.seq;
    await page.getByRole("button", { name: "Record current progress snapshot" }).click();
    const { db, o } = await env.delta((d) => d.captureGoalLog.some((r) => r.goalId === goalId && r.kind === "SNAPSHOT"));
    const l = db.captureGoalLog.find((r) => r.goalId === goalId && r.kind === "SNAPSHOT");
    const pass =
      !!l && l.percentage === "30.00" && l.goalRevision === 4 && l.reflection === null && same((l.sources ?? []).map((s) => s.kind).sort(), ["METRIC", "MILESTONE"]) &&
      same(goalOf(db), goalBefore) && same(opsOf(o), ["goalLog:create"]) && o[0][2] === l.id && pending(o) && oneTx(db, s0);
    return [pass, { log: l && { kind: l.kind, percentage: l.percentage, goalRevision: l.goalRevision, sources: l.sources?.length }, outbox: o }];
  });

  await step("GL6", "save a goal review (reflection): goalLog REVIEW row with the text, goal row untouched, exactly [goalLog:create]", async () => {
    const goalBefore = goalOf(await readDb(page));
    await page.getByLabel("Goal reflection", { exact: true }).fill(T.review);
    await env.mark();
    const s0 = env.seq;
    await page.getByRole("button", { name: "Save review" }).click();
    const { db, o } = await env.delta((d) => d.captureGoalLog.some((r) => r.goalId === goalId && r.kind === "REVIEW"));
    const l = db.captureGoalLog.find((r) => r.goalId === goalId && r.kind === "REVIEW");
    const pass = !!l && l.reflection === T.review && l.goalRevision === 4 && same(goalOf(db), goalBefore) && same(opsOf(o), ["goalLog:create"]) && o[0][2] === l.id && pending(o) && oneTx(db, s0);
    return [pass, { log: l && { kind: l.kind, reflection: l.reflection, goalRevision: l.goalRevision }, outbox: o }];
  });

  await step("GL7", "Life areas panel: create an area -> captureLifeAreas row (rev 1, ACTIVE, position 0), exactly [lifeArea:create]", async () => {
    await open(page, `/goals/${goalId}`);
    await page.getByRole("button", { name: "Manage Life Areas" }).click();
    const form = page.locator("form").filter({ has: page.getByLabel("Display order", { exact: true }) });
    await form.getByLabel("Title", { exact: true }).fill(T.areaNew);
    await env.mark();
    const s0 = env.seq;
    await form.getByRole("button", { name: "Save", exact: true }).click();
    const { db, o } = await env.delta((d) => d.captureLifeAreas.some((r) => r.title === T.areaNew));
    const a = db.captureLifeAreas.find((r) => r.title === T.areaNew);
    const pass = !!a && a.rev === 1 && a.status === "ACTIVE" && a.position === 0 && same(opsOf(o), ["lifeArea:create"]) && o[0][2] === a.id && pending(o) && oneTx(db, s0);
    return [pass, { area: a, outbox: o }];
  });

  await step("GL8", "rename the goal's Life area: area rev 2 + the goal's area label follows in the SAME transaction, exactly [lifeArea:update@1, goal:update@<goal rev>]", async () => {
    const pre = await readDb(page);
    const gBefore = goalOf(pre);
    const aBefore = pre.captureLifeAreas.find((r) => r.title === T.area);
    const form = page.locator("form").filter({ has: page.getByLabel("Display order", { exact: true }) });
    await page.getByRole("combobox", { name: "Life Area" }).click();
    await page.getByRole("option", { name: `${T.area} · Active`, exact: true }).click();
    await form.getByLabel("Title", { exact: true }).fill(T.areaRenamed);
    await env.mark();
    const s0 = env.seq;
    await form.getByRole("button", { name: "Save", exact: true }).click(); // disabled until the area detail has loaded: Playwright waits
    const { db, o } = await env.delta((d) => d.captureLifeAreas.some((r) => r.id === aBefore.id && r.title === T.areaRenamed));
    const a = db.captureLifeAreas.find((r) => r.id === aBefore.id);
    const g = goalOf(db);
    const pass =
      a?.rev === 2 && a.status === "ACTIVE" && g?.area === T.areaRenamed && g.rev === gBefore.rev + 1 && g.title === T.goal &&
      same(opsOf(o), ["lifeArea:update@1", `goal:update@${gBefore.rev}`]) && same(o.map((x) => x[2]), [aBefore.id, goalId]) && pending(o) && oneTx(db, s0);
    return [pass, { area: a && { title: a.title, rev: a.rev }, goal: g && { area: g.area, rev: g.rev }, outbox: o }];
  });

  await step("GL9", "link a task from the goal's Linked tab: task row gets goalId + goalTitle (rev 2), goal row untouched, exactly [task:update@1]", async () => {
    await createViaUi(page, T.task);
    const created = await readDb(page);
    taskId = taskByTitle(created, T.task)?.id ?? null;
    await open(page, `/goals/${goalId}?tab=linked`);
    const goalBefore = goalOf(await readDb(page));
    await env.mark();
    const s0 = env.seq;
    await page.getByRole("button", { name: "Link a task" }).click();
    await page.getByRole("menuitem", { name: T.task }).click();
    const { db, o } = await env.delta((d) => d.tasks.find((r) => r.id === taskId)?.goalId === goalId);
    const t = db.tasks.find((r) => r.id === taskId);
    const pass = t?.rev === 2 && t.goalId === goalId && t.goalTitle === T.goal && same(goalOf(db), goalBefore) && same(opsOf(o), ["task:update@1"]) && o[0][2] === taskId && pending(o) && oneTx(db, s0);
    return [pass, { task: t && { rev: t.rev, goalId: t.goalId, goalTitle: t.goalTitle }, outbox: o }];
  });

  await step("GL10", "unlink that task: goalId/goalTitle removed (rev 3), exactly [task:update@2]", async () => {
    await env.mark();
    const s0 = env.seq;
    await page.getByRole("button", { name: `Unlink ${T.task}` }).click(); // hover-only icon button, still clickable
    const { db, o } = await env.delta((d) => d.tasks.find((r) => r.id === taskId)?.goalId === undefined);
    const t = db.tasks.find((r) => r.id === taskId);
    const pass = t?.rev === 3 && t.goalId === undefined && t.goalTitle === undefined && same(opsOf(o), ["task:update@2"]) && o[0][2] === taskId && pending(o) && oneTx(db, s0);
    return [pass, { task: t && { rev: t.rev, goalId: t.goalId }, outbox: o }];
  });

  await step("GL11", "link the task through Goal records > Tasks: task goalId (rev 4) + goal.taskLinks meta in ONE transaction, exactly [task:update@3, goal:update@<goal rev>]", async () => {
    await open(page, `/goals/${goalId}`);
    await openManagement("Tasks");
    await page.getByRole("combobox", { name: "Linked item" }).click();
    await page.getByRole("option", { name: T.task, exact: true }).click();
    const gBefore = goalOf(await readDb(page));
    await env.mark();
    const s0 = env.seq;
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const { db, o } = await env.delta((d) => d.tasks.find((r) => r.id === taskId)?.goalId === goalId);
    const t = db.tasks.find((r) => r.id === taskId);
    const g = goalOf(db);
    const link = g?.taskLinks?.[taskId];
    const pass =
      t?.rev === 4 && t.goalId === goalId && t.goalTitle === T.goal && g?.rev === gBefore.rev + 1 && g.managed === true &&
      !!link && link.weight === "1" && link.contributes === false && link.sourceRevision === 3 &&
      same(opsOf(o), ["task:update@3", `goal:update@${gBefore.rev}`]) && same(o.map((x) => x[2]), [taskId, goalId]) && pending(o) && oneTx(db, s0);
    return [pass, { task: t && { rev: t.rev, goalId: t.goalId }, goal: g && { rev: g.rev, taskLinks: g.taskLinks }, outbox: o }];
  });
}
