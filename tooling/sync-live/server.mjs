/*
 * Starts the REAL built Backend (unmodified) against a local *_test database for the live sync tests, plus a small
 * loopback-only admin port for the two things a test cannot do over the public API (verify an e-mail address, seed a
 * synthetic retention policy). Required env: SYNC_LIVE_BACKEND_DIR, SYNC_LIVE_PORT, SYNC_LIVE_ADMIN_PORT,
 * SYNC_LIVE_DATA_DIR. The database URL is read from the Backend's .env.test.local and is never printed.
 */
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const need = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name}`);
  return value;
};
const backend = path.resolve(need("SYNC_LIVE_BACKEND_DIR"));
const port = need("SYNC_LIVE_PORT");
const data = path.resolve(need("SYNC_LIVE_DATA_DIR"));
const line = fs.readFileSync(path.join(backend, ".env.test.local"), "utf8").match(/^TEST_DATABASE_URL=(.*)$/m);
const databaseUrl = line[1].trim().replace(/^["']|["']$/g, "");
const url = new URL(databaseUrl);
if (!url.pathname.endsWith("_test") || !["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("Refusing a non-test database");
fs.mkdirSync(data, { recursive: true });
const keep = (file, make) => {
  const at = path.join(data, file);
  if (!fs.existsSync(at)) fs.writeFileSync(at, make());
  return fs.readFileSync(at, "utf8");
};
Object.assign(process.env, {
  NODE_ENV: "test",
  HOST: "127.0.0.1",
  PORT: port,
  DATABASE_URL: databaseUrl,
  LOG_LEVEL: "silent",
  BETTER_AUTH_SECRET: keep("auth-secret", () => randomBytes(48).toString("base64url")),
  BETTER_AUTH_URL: `http://localhost:${port}`,
  STORAGE_ROOT: path.join(data, "files"),
  SHARED_CONTROL_ROOT: path.join(data, "control"),
  SHARED_CONTROL_KEYS: keep("shared-keys", () => JSON.stringify({ k1: randomBytes(48).toString("base64url") })),
  SHARED_CONTROL_ACTIVE_KEY_ID: "k1",
  SHARED_SECURITY_ACCEPTANCE_REFERENCE: "SYNTHETIC-P18-ONLY",
  // SYNC_LIVE_SCANNER=clamav (a real clamd on 127.0.0.1:3310) is needed by scanner.live.ts only.
  MALWARE_SCANNER: process.env.SYNC_LIVE_SCANNER ?? "disabled",
});

const load = (file) => import(pathToFileURL(path.join(backend, "apps/api/dist", file)).href);
const require = createRequire(path.join(backend, "apps/api/package.json"));
await import(pathToFileURL(require.resolve("reflect-metadata")).href);
const { NestFactory } = await import(pathToFileURL(require.resolve("@nestjs/core")).href);
const { parseEnvironment } = await load("bootstrap/environment.js");
const { configureApp } = await load("bootstrap/configure-app.js");
const { AppModule } = await load("app.module.js");
const { DatabaseService } = await load("platform/database/database.service.js");
const { ErasureControl } = await load("platform/storage/public/index.js");
const { SharedControl } = await load("platform/storage/shared-control.js");

const config = parseEnvironment(process.env);
const app = await NestFactory.create(AppModule.register(config), { logger: false, bodyParser: false, abortOnError: false });
if (!fs.existsSync(path.join(config.ERASURE_CONTROL_ROOT, "00000000-0000-4000-8000-000000000012.blob"))) await app.get(ErasureControl).initialize();
await configureApp(app);
if (!fs.existsSync(path.join(data, "control"))) await app.get(SharedControl).initialize();
await app.listen(config.PORT, config.HOST);
const db = app.get(DatabaseService).client;
const { ProjectCleanupService } = await load("modules/projects/application/project-cleanup.service.js");

/** Ends the recovery window of a deleted Project and runs the real purge worker (this process runs no worker). */
async function purgeProject(id) {
  const project = await db.project.findUniqueOrThrow({ where: { id } });
  const job = await db.sharedLifecycleJob.findFirstOrThrow({ where: { spaceId: project.spaceId }, orderBy: { generation: "desc" } });
  const past = Date.now() - 31 * 86400000;
  await db.sharedLifecycleJob.update({ where: { id: job.id }, data: { effectiveDepartureAt: new Date(past), recoveryDeadline: new Date(past + 2592000000) } });
  for (let n = 0; n < 200; n++) {
    await db.sharedLifecycleJob.updateMany({ where: { id: job.id, state: { not: "DELETED" } }, data: { nextAt: new Date(Date.now() - 1000) } });
    if ((await db.sharedLifecycleJob.findUniqueOrThrow({ where: { id: job.id } })).state === "DELETED") return;
    await app.get(ProjectCleanupService, { strict: false }).consume();
  }
  throw new Error("the purge did not finish");
}

const VERSION = "synthetic-p18-project";
async function seedPolicy() {
  if (await db.sharedRetentionPolicy.findFirst({ where: { version: VERSION } })) return;
  const rule = { retainAfterClosureSeconds: 0, audience: ["OWNER", "ADMIN"], exportAuthority: ["OWNER"], disposalAction: "PURGE" };
  await db.sharedRetentionPolicy.create({
    data: {
      version: VERSION,
      approvalReference: "SYNTHETIC-ONLY",
      configuration: {
        policyVersion: VERSION,
        approvalReference: "SYNTHETIC-ONLY",
        accountableOperator: "synthetic operator",
        applicableContexts: ["PROJECT"],
        marketScope: "isolated fixture",
        sharedRecoverySeconds: 2592000,
        classRules: { workContent: rule, commentsHistory: rule, filesDerivatives: rule, exports: rule, accessAuditLifecycle: rule },
        obligations: [],
        holds: [],
        backupPolicyReference: "synthetic current independent control",
      },
    },
  });
}
await seedPolicy();

const { NotificationsPort } = await load("modules/notifications/application/notifications.port.js");
/** One pass of the notification worker (no queue here): reconcile, outbox, then every delivery that is due. */
async function work() {
  const port = app.get(NotificationsPort);
  await port.sweep();
  while (await port.consumeOutbox());
  for (const row of await port.pending()) if (row.at.getTime() <= Date.now()) await port.dispatch(row.id);
}

const admin = createServer(async (request, response) => {
  const target = new URL(request.url, "http://localhost");
  try {
    if (request.method === "POST" && target.pathname === "/verify") {
      const email = target.searchParams.get("email");
      if (!email?.endsWith("@example.test")) throw new Error("synthetic users only");
      await db.user.update({ where: { email }, data: { emailVerified: true } });
    } else if (request.method === "POST" && target.pathname === "/work") {
      await work();
    } else if (request.method === "POST" && target.pathname === "/new-epoch") {
      // Simulates a server restore: the user's personal feed gets a new epoch (receipts stay).
      const user = await db.user.findUniqueOrThrow({ where: { email: target.searchParams.get("email") } });
      await db.space.updateMany({ where: { ownerUserId: user.id, kind: "PERSONAL" }, data: { syncEpoch: crypto.randomUUID() } });
    } else if (request.method === "POST" && target.pathname === "/purge-project") {
      await purgeProject(target.searchParams.get("id"));
    } else if (request.method === "POST" && target.pathname === "/records") {
      const user = await db.user.findUniqueOrThrow({ where: { email: target.searchParams.get("email") } });
      const rows = await db.syncClientRecord.findMany({ where: { createdByUserId: user.id }, select: { kind: true, key: true, slot: true, revision: true, value: true }, orderBy: [{ kind: "asc" }, { key: "asc" }, { slot: "asc" }] });
      return void response.writeHead(200).end(JSON.stringify(rows));
    } else if (target.pathname !== "/ready") return void response.writeHead(404).end();
    response.writeHead(200).end(VERSION);
  } catch (error) {
    response.writeHead(500).end(String(error?.message ?? error).slice(0, 200));
  }
});
admin.listen(Number(need("SYNC_LIVE_ADMIN_PORT")), "127.0.0.1", () => console.log("sync-live backend ready"));
