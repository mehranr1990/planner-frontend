// Push regression (Chromium only: CDP ServiceWorker.deliverPushMessage). The extended sw.js must still show the
// generic localized notification and keep the allow-listed click destination.
import fs from "node:fs";
import path from "node:path";
import { BASE, PROFILES, launch, startServer, stopServer, waitShell, controlled, record, save, sleep } from "./lib.mjs";

fs.rmSync(path.join(PROFILES, "chromium-push"), { recursive: true, force: true });
await startServer("A");
const { ctx } = await launch("chromium", "push");
const page = await ctx.newPage();
await page.goto(`${BASE}/local/personal/tasks`);
await waitShell(page);
await page.reload();
await waitShell(page);
await controlled(page);
const cdp = await ctx.newCDPSession(page);
const regs = [];
cdp.on("ServiceWorker.workerRegistrationUpdated", (e) => regs.push(...e.registrations));
cdp.on("ServiceWorker.workerErrorReported", (e) => console.log("SW error", JSON.stringify(e.errorMessage).slice(0, 300)));
await cdp.send("ServiceWorker.enable");
await sleep(500);
const reg = regs.find((r) => r.scopeURL.startsWith(BASE));
const id = "123e4567-e89b-12d3-a456-426614174000";
await cdp.send("ServiceWorker.deliverPushMessage", {
  origin: BASE,
  registrationId: reg.registrationId,
  data: JSON.stringify({ notificationId: id, tag: id }),
});
await sleep(800);
// Headless Chromium denies the Notification permission, so showNotification itself is recorded (the push EVENT
// and the real handler run unchanged; only the OS notification call at the end is observed instead of shown).
const worker = ctx.serviceWorkers().find((w) => w.url().includes("/sw.js"));
await worker.evaluate(() => {
  self.__calls = [];
  self.registration.showNotification = (title, opts) => {
    self.__calls.push({ title, body: opts.body, tag: opts.tag, lang: opts.lang, dir: opts.dir, data: opts.data });
    return Promise.resolve();
  };
});
const send = async (payload) => {
  await cdp.send("ServiceWorker.deliverPushMessage", { origin: BASE, registrationId: reg.registrationId, data: JSON.stringify(payload) });
  await sleep(600);
  return worker.evaluate(() => self.__calls.splice(0));
};
const calls = await send({ notificationId: id, tag: id });
record("PUSH1", "push event handled by the extended sw.js: generic localized text, tag = id, click target is the allow-listed /personal?push=<id>", calls.length === 1 && calls[0].tag === id && calls[0].data?.url === `/personal?push=${id}` && calls[0].lang === "en" && /reminder/i.test(calls[0].body), calls);
const hostile = await send({ notificationId: "https://evil.example/x", tag: "x", url: "https://evil.example" });
record("PUSH2", "payload cannot redirect: an invalid id falls back to /personal and the tag is dropped", hostile.length === 1 && hostile[0].data?.url === "/personal" && hostile[0].tag === undefined, hostile);
const messaging = await send({ type: "MESSAGING" });
record("PUSH3", "messaging push keeps its destination /messages", messaging.length === 1 && messaging[0].data?.url === "/messages", messaging);
await ctx.close();
stopServer();
save("push-chromium.json");
process.exit(0);
