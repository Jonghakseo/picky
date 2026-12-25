/** The plan limits of the Statistics page on client-core's answers. What the section draws from them is checked in web/ui. */
import { ok, same, type HubCheck } from "../hub-check-kit";
import type { Page } from "../checks";

const HOST = { status: "connected", sessions: "complete", everLoaded: true, host: { lifetime: "app" } };
const account = (accountId: string, active: boolean): object => ({ provider: "anthropic", accountId, label: `${accountId}@example.com`, name: null, active, plan: "Max 5x", checkedAt: null, errorMessage: null, needsLogin: false, session: { usedPercent: 25, resetsAt: null }, weekly: null });
const LIMITS = {
  checkedAt: "2026-12-01T00:00:00.000Z",
  providers: [{ provider: "anthropic", plan: "Max 5x", checkedAt: "2026-12-01T00:00:00.000Z", errorMessage: null, session: { usedPercent: 25, resetsAt: null }, weekly: null, resets: null }],
  accounts: [account("me", true), account("work", false)],
};
const SECTION = "#hub-statistics-limits .pl-card";
const press = (page: Page, text: string): Promise<unknown> => page.evaluate(`[...document.querySelectorAll("#hub-statistics-limits button")].find((node) => node.textContent === ${JSON.stringify(text)}).click()`);
const reads = (page: Page): Promise<unknown[]> => page.evaluate(`__hub.source.sent.filter(({ name }) => name === "usage.limits").map(({ args }) => args)`);

export const checks: HubCheck[] = [
  // parity: P11-312
  ["limits: a link shows them although the statistics failed, and they are read only while in view", async (page, hub) => {
    await hub.open();
    await hub.settings();
    await page.evaluate(`__hub.source.answer = (name) => name === "usage.limits" ? { ok: true, value: ${JSON.stringify(LIMITS)} } : name === "statistics.read" ? { ok: false, error: { code: "statisticsFailed", message: "cannot be read", uncertain: false } } : undefined`);
    await hub.set("connection", HOST);
    await page.evaluate(`__hub.host.navigator.send({ type: "show", page: "statistics" })`);
    await page.until("the statistics failed", `document.querySelector("#hub-page-statistics .st-panel")?.textContent.includes("cannot be read")`);
    same(await reads(page), []);
    await page.evaluate(`__hub.host.navigator.send({ type: "showStatistics", anchor: "planLimits" })`);
    await page.until("the limits", `document.querySelector("${SECTION}")?.textContent.includes("75% left")`);
    ok(await page.evaluate(`document.querySelector("#hub-page-statistics").textContent.includes("cannot be read")`), "the failure stays under them");
    same(await reads(page), [{}]);
    await press(page, "Refresh");
    await page.until("a fresh check", `__hub.source.sent.filter(({ name }) => name === "usage.limits").length === 2`);
    same((await reads(page))[1], { force: true });
  }],
  ["limits: the view outlasts the window, and an account is switched and signed in again, or it says why not", async (page, hub) => {
    const open = async (): Promise<void> => {
      await hub.open();
      await hub.settings();
      await page.evaluate(`__hub.source.answer = (name) => name === "usage.limits" ? { ok: true, value: ${JSON.stringify(LIMITS)} } : name === "accounts.switch" ? globalThis.__switch ?? { ok: false, error: { code: "timedOut", message: "timedOut", uncertain: false } } : { ok: false, error: { code: "cancelled", message: "cancelled", uncertain: false } }`);
      await hub.set("connection", HOST);
      await page.evaluate(`__hub.host.navigator.send({ type: "showStatistics", anchor: "planLimits" })`);
      await page.until("the limits", `document.querySelector("${SECTION}")`);
    };
    await open();
    await press(page, "Used");
    same(await page.evaluate(`__hub.source.sent.filter(({ name }) => name === "display.set").map(({ args }) => args)`), [{ display: "usageLimits", key: "mode", value: "used" }]);
    await open();
    await hub.set("display/usageLimits", { values: { mode: "used" } });
    await page.until("as it was left", `document.querySelector("${SECTION}").textContent.includes("used")`);
    ok(await page.evaluate(`document.querySelector("${SECTION}").textContent.includes("25% used")`), "still as used");
    await press(page, "Remaining");
    await press(page, "Switch");
    await page.until("why not", `document.querySelector("${SECTION} [role=alert]")?.textContent === "Sign-in timed out. Try signing in again."`);
    same(await page.evaluate(`__hub.source.sent.filter(({ name }) => name === "accounts.switch").map(({ args }) => args)`), [{ provider: "anthropic", accountId: "work" }]);
    await page.evaluate("globalThis.__switch = { ok: true, value: null }");
    await press(page, "Switch");
    await page.until("the failure is gone", `!document.querySelector("${SECTION} [role=alert]")`);
    same((await reads(page)).at(-1), { force: true });
    same(await page.evaluate(`document.querySelector("#hub-statistics-limits .pl-pin")`), null);
  }],
];
