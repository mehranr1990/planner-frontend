import { BASE, launch, startServer, stopServer, freshProfileRoot, waitShell, sleep } from "../p14p15-e2e/lib.mjs";
const root = freshProfileRoot("p16probe3", "chromium");
await startServer("p16B");
const { ctx } = await launch("chromium", root, "main", {});
const page = await ctx.newPage();
await page.goto(`${BASE}/local/personal/finance?sheet=expense`);
await waitShell(page); await sleep(2500);
console.log("BTN", JSON.stringify(await page.getByRole("dialog").getByRole("button").allInnerTexts()));
await ctx.close(); stopServer();
