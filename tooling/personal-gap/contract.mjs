import fs from "node:fs";
import crypto from "node:crypto";
const latestPath = "D:/New folder/planner-backend/docs/frontend-handoff/openapi.json";
const latest = JSON.parse(fs.readFileSync(latestPath, "utf8"));
const previous = JSON.parse(fs.readFileSync("frontend-handoff/openapi.json", "utf8"));
const verbs = ["get", "post", "put", "patch", "delete", "head", "options"];
const operations = contract => Object.entries(contract.paths).flatMap(([path, item]) => verbs.filter(method => item[method]).map(method => ({ key: `${method.toUpperCase()} ${path}`, path, method, operation: item[method] })));
const old = new Map(operations(previous).map(o => [o.key, o.operation]));
if (process.argv[2] === "show") {
  const pattern = new RegExp(process.argv[3]);
  const resolve = value => value?.$ref ? resolve(latest.components.schemas[value.$ref.split("/").at(-1)]) : value;
  const concise = value => { const s = resolve(value); if (!s) return s; return { type: s.type, enum: s.enum, const: s.const, required: s.required, properties: s.properties && Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, { type: v.type, enum: v.enum, required: v.required, properties: v.properties && Object.keys(v.properties), items: v.items && { type: v.items.type, properties: v.items.properties && Object.keys(v.items.properties) }, anyOf: v.anyOf?.map(a => ({ type: a.type, required: a.required, properties: a.properties && Object.keys(a.properties) })) }])) }; };
  for (const o of operations(latest).filter(o => !o.path.includes('/admin/') && pattern.test(o.path))) console.log(JSON.stringify({ key: o.key, parameters: o.operation.parameters?.map(p => ({ in: p.in, name: p.name, required: p.required })), body: concise(o.operation.requestBody?.content?.["application/json"]?.schema), response: concise((o.operation.responses[200] ?? o.operation.responses[201])?.content?.["application/json"]?.schema) }));
} else {
  if (fs.existsSync("docs/personal-gap-evidence/contract-delta.json")) throw new Error("Initial contract comparison already exists; preserve it. Use show for inspection.");
  const delta = operations(latest).map(o => ({ key: o.key, state: !old.has(o.key) ? "ADDED" : JSON.stringify(old.get(o.key)) !== JSON.stringify(o.operation) ? "CHANGED" : "UNCHANGED" }));
  fs.mkdirSync("docs/personal-gap-evidence", { recursive: true });
  const report = { approvedPath: latestPath, sha256: crypto.createHash("sha256").update(fs.readFileSync(latestPath)).digest("hex"), previousOperations: old.size, latestOperations: delta.length, delta };
  fs.writeFileSync("docs/personal-gap-evidence/contract-delta.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, delta: undefined, added: delta.filter(o => o.state === "ADDED").length, changed: delta.filter(o => o.state === "CHANGED").length }));
}
