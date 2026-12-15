import fs from "node:fs";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import ts from "typescript";

const backend = "D:/New folder/planner-backend";
const contractBytes = fs.readFileSync(`${backend}/docs/api/openapi.json`);
const contract = JSON.parse(contractBytes);
const verbs = new Set(["get", "post", "put", "patch", "delete", "head", "options"]);
const all = d => Object.entries(d.paths).flatMap(([path, item]) => Object.entries(item).filter(([method]) => verbs.has(method)).map(([method, operation]) => ({ path, method: method.toUpperCase(), operationId: operation.operationId, tags: operation.tags ?? [] })));
const baseline = JSON.parse(execFileSync("git", ["-c", `safe.directory=${backend}`, "-C", backend, "show", "0f9ff0a:docs/api/openapi.json"], { maxBuffer: 30_000_000 }));
const baselineKeys = new Set(all(baseline).map(o => `${o.method} ${o.path}`));
const tags = new Set(["tasks", "labels", "planning", "calendar", "habits", "personal-completion", "goals", "focus", "writing", "finance", "notifications", "insights", "rewards", "sync", "personal-lifecycle", "account", "auth", "files", "support-and-moderation", "platform-configuration", "product-analytics", "invitations"]);
// Whole Personal domains plus the shared operations required by the existing Personal shell/calendar.
// No standalone Project/Team/Company, messaging, meeting-minutes or Social audit.
const shared = new Set([
  "GET /api/v1/retention-policies", "GET /api/v1/spaces/{spaceId}/retention", "PUT /api/v1/spaces/{spaceId}/retention",
  "GET /api/v1/meetings", "POST /api/v1/meetings", "GET /api/v1/meetings/{id}", "GET /api/v1/meetings/{id}/access/me", "GET /api/v1/meetings/{id}/members", "GET /api/v1/meetings/{id}/versions",
  "GET /api/v1/social-activities/calendar",
]);
const applicable = o => tags.has(o.tags[0]) || shared.has(`${o.method} ${o.path}`) || /^\/api\/v1\/(brain-dump\/|me\/calendar\/|me\/work\/|insights\/patterns$|tasks\/\{id\}\/category$)/.test(o.path);

function files(dir) { return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`]); }
const calls = new Map();
const literal = n => n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? [n.text] : n && ts.isConditionalExpression(n) ? [...literal(n.whenTrue), ...literal(n.whenFalse)] : [];
for (const file of files("src").filter(f => /\.tsx?$/.test(f) && !/\.(test|d)\.tsx?$/.test(f) && !f.includes("/test-utils"))) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "request") {
      for (const method of literal(node.arguments[0])) for (const path of literal(node.arguments[1])) {
        const key = `${method.toUpperCase()} ${path}`;
        const where = `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
        calls.set(key, [...new Set([...(calls.get(key) ?? []), where])]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}
const routeByTag = {
  tasks: "/personal/tasks; /personal/tasks/[id]; /personal/tasks/create", labels: "/personal/tasks", planning: "/personal/my-day; /personal/review; /personal/shutdown", calendar: "/personal/calendar; /personal/my-day", habits: "/personal/habits/[[...id]]", goals: "/personal/goals/[[...id]]", focus: "/personal/focus", writing: "/personal/journal/[[...date]]; /personal/inbox; task detail; quick-note", finance: "/personal/finance", notifications: "shell bell; /personal/settings; task detail", insights: "/personal/insights", rewards: "no approved Personal surface", sync: "offline sync deferred", "personal-lifecycle": "/personal/settings; /cancel-deletion", account: "/personal/settings; authenticated shell", auth: "/sign-in; /sign-up; /verify-email; /forgot-password; /reset-password", files: "task detail attachments", "support-and-moderation": "MISSING Client support/moderation surface", "platform-configuration": "MISSING shared Client configuration/maintenance binding", "product-analytics": "MISSING shared navigation binding", invitations: "shell invitation inbox", "personal-completion": "/personal/habits; /personal/settings; /personal/my-day; /personal/focus",
};
const operations = all(contract).filter(applicable).map(o => {
  let featureModule = o.tags[0];
  let routes = routeByTag[featureModule] ?? "Personal shared workflow";
  if (o.path.startsWith("/api/v1/brain-dump/")) { featureModule = "brain-dump"; routes = "/personal/brain-dump"; }
  if (o.path === "/api/v1/insights/patterns") { featureModule = "insights"; routes = "/personal/insights"; }
  if (o.path.includes("/category")) { featureModule = "tasks"; routes = "/personal/tasks/[id]"; }
  if (o.path.startsWith("/api/v1/me/work")) routes = "Personal shell shared work feed";
  if (o.path.startsWith("/api/v1/meetings")) routes = "/personal/calendar (Personal source only)";
  if (o.path === "/api/v1/social-activities/calendar") routes = "/personal/calendar (read-only overlay)";
  const key = `${o.method} ${o.path}`;
  const adapters = (calls.get(key) ?? []).filter(f => !f.includes("live-support"));
  return { ...o, module: featureModule, routes, adapters, addedSinceClientBaseline: !baselineKeys.has(key), classification: ["sync", "rewards"].includes(featureModule) ? "INTENTIONALLY UNSUPPORTED" : "BLOCKED", blocker: adapters.length ? "Production authenticated QA session required; not yet exercised" : "Missing frontend integration / no mapped adapter", actualStatuses: [], requestIds: [], requestCompatibility: "not exercised", responseCompatibility: "not exercised", workflowResult: "not exercised", persistence: "not exercised", correction: "none" };
});
const metadata = {
  date: "2026-12-01", timezone: "Asia/Tehran", backendRevision: execFileSync("git", ["-c", `safe.directory=${backend}`, "-C", backend, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  contractSha256: crypto.createHash("sha256").update(contractBytes).digest("hex"), mirrorIdentical: contractBytes.equals(fs.readFileSync(`${backend}/docs/frontend-handoff/openapi.json`)), mirrorSemanticEqual: JSON.stringify(contract) === JSON.stringify(JSON.parse(fs.readFileSync(`${backend}/docs/frontend-handoff/openapi.json`))), contractOperations: all(contract).length,
  clientBaselineRevision: "0f9ff0a", clientBaselineOperations: all(baseline).length,
  applicableOperations: operations.length, mappedOperations: operations.filter(o => o.adapters.length).length, addedSinceClientBaseline: operations.filter(o => o.addedSinceClientBaseline).length,
  localFrontendRevision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  personalRoutes: files("src/app").filter(f => f.endsWith("/page.tsx") && f.includes("/personal/")).map(f => ({ file: f, kind: f.includes("/@drawer/(.)") ? "intercepted task drawer" : f.includes("/@drawer/") ? "parallel slot" : "route", route: "/" + f.replace(/^src\/app\//, "").replace(/\/page.tsx$/, "").split("/").filter(segment => !/^\([^)]*\)$/.test(segment) && !segment.startsWith("@")).map(segment => segment.replace(/^\(\.\)/, "")).join("/") })),
};
fs.mkdirSync("docs/personal-live-evidence", { recursive: true });
fs.writeFileSync("docs/personal-live-evidence/inventory.json", JSON.stringify({ metadata, operations }, null, 2));
console.log(JSON.stringify({ ...metadata, personalRoutes: metadata.personalRoutes.length, modules: Object.fromEntries([...new Set(operations.map(o => o.module))].map(m => [m, operations.filter(o => o.module === m).length])), missing: operations.filter(o => !o.adapters.length).length }, null, 2));
