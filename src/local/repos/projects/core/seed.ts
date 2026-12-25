import type { ProjectTemplate, ProjectWorkflow, WorkflowStatus } from "@/data/project-domain";
import type { PhaseSeed } from "../extras/phase-seed";

/*
 * What a new Project starts with. Statuses carry a `key` so the UI shows their translation; ids are stable strings
 * (like the shipped workflow), unique per Project. The mock ignores `template`; locally it picks the seed.
 */
const TODO: WorkflowStatus = { id: "todo", name: "To do", key: "todo", category: "todo" };
const PROGRESS: WorkflowStatus = { id: "in-progress", name: "In progress", key: "in-progress", category: "active" };
const REVIEW: WorkflowStatus = { id: "in-review", name: "In review", key: "in-review", category: "review" };
const DONE: WorkflowStatus = { id: "done", name: "Done", key: "done", category: "done" };
const BLOCKED: WorkflowStatus = { id: "blocked", name: "Blocked", key: "blocked", category: "blocked" };

type Seed = Pick<ProjectWorkflow, "statuses" | "transitions">;

const BLANK: Seed = {
  statuses: [TODO, PROGRESS, DONE],
  transitions: { todo: ["in-progress", "done"], "in-progress": ["todo", "done"], done: ["todo", "in-progress"] },
};

const SCRUM: Seed = {
  statuses: [TODO, PROGRESS, REVIEW, DONE],
  transitions: { todo: ["in-progress"], "in-progress": ["todo", "in-review"], "in-review": ["in-progress", "done"], done: ["in-review"] },
};

const FULL: Seed = {
  statuses: [TODO, PROGRESS, REVIEW, DONE, BLOCKED],
  transitions: {
    todo: ["in-progress", "blocked"],
    "in-progress": ["in-review", "blocked", "todo"],
    "in-review": ["done", "in-progress"],
    done: ["in-review"],
    blocked: ["in-progress", "todo"],
  },
};

const SEEDS: Record<ProjectTemplate, Seed> = {
  blank: BLANK,
  kanban: FULL,
  scrum: SCRUM,
  "product-launch": FULL,
  website: FULL,
  event: FULL,
};

/** The first workflow version (1) of a new Project. `publishedAt` is the creation instant. */
export function seedWorkflow(template: ProjectTemplate, publishedAt: string): ProjectWorkflow {
  const seed = SEEDS[template] ?? BLANK;
  return { version: 1, statuses: structuredClone(seed.statuses), transitions: structuredClone(seed.transitions), publishedAt };
}

/** At least one phase always exists: a task is created in a phase (NewProjectTaskInput.phaseId). No dates are invented. */
const PHASES: Record<ProjectTemplate, readonly string[]> = {
  blank: ["Backlog"],
  kanban: ["Backlog"],
  scrum: ["Sprint 1"],
  "product-launch": ["Planning", "Build", "Launch"],
  website: ["Planning", "Design", "Build", "QA", "Launch"],
  event: ["Planning", "Preparation", "Event", "Wrap-up"],
};

export function seedPhases(template: ProjectTemplate): PhaseSeed[] {
  return (PHASES[template] ?? PHASES.blank).map((name) => ({ name, start: null, end: null }));
}
