#!/usr/bin/env tsx
/** What the HUD shows of the Vault, on recorded states: an agent's question about an item, and a use that waits. `pnpm --dir web/desktop exec tsx tools/vault-check.ts [name part ...]`. */
import { serveRecordings } from "./browser.mjs";
import { ok, runChecks, same, type Page } from "./checks";

const site = await serveRecordings();
const AT = "2026-12-20T02:59:50.000Z";
const params = { item: "my_token", requesterKind: "pickle", requesterLabel: "Release", target: "GET sentry.io/api/", scopes: ["once", "session", "always"] };
const approval = (more: object = {}, createdAt = AT): object => ({
  id: "ask", sessionId: "one", method: "askUserQuestion", title: "raw title", description: "raw text", createdAt, presentation: { code: "vaultUseApproval", params: { ...params, ...more } },
  questions: [{ id: "scope", type: "radio", prompt: "raw", required: true, options: [{ value: "once", label: "Allow once" }] }],
});
const sent = (page: Page, name: string): Promise<unknown[]> => page.evaluate(`__picky.source.sent.filter((command) => command.name === ${JSON.stringify(name)}).map((command) => command.args)`);
const change = (page: Page, source: string): Promise<void> => page.evaluate(`(() => { let state; __picky.source.subscribe("session/one", (next) => { state = next; })(); const { session } = state; __picky.source.set("session/one", { ...state, session: { ...session, ...(${source}) } }); })()`);

async function openCard(page: Page, question: object): Promise<void> {
  await page.size(1400, 860);
  await page.open(`${site.origin}/?lang=en&theme=light&recording=panels`);
  await page.click('[data-row="one"]');
  await page.until("the card is open", "document.querySelector('[data-card=one]:not(.is-opening) .cx-line')");
  await change(page, `{ question: ${JSON.stringify(question)}, messages: { older: 0, items: [...session.messages.items, { id: "asked", kind: "agent_question", createdAt: "${AT}", question: ${JSON.stringify(question)} }] } }`);
  await page.until("the question", "document.querySelector('.q-bubble[data-question-id=ask]')");
}
const bubble = "document.querySelector('.q-bubble[data-question-id=ask]')";
const button = (title: string): string => `[...${bubble}.querySelectorAll('.q-foot button')].find((node) => node.innerText.trim() === ${JSON.stringify(title)})`;

try {
  await runChecks("Vault", [
    ["an agent's question offers every choice, the shortest chosen, and sends the one that was picked", async (page) => {
      // parity: P24-164
      await openCard(page, approval());
      await page.evaluate("__picky.source.answer = () => ({ ok: true, value: null })");
      same(await page.evaluate(`[${bubble}.querySelector('.q-title').innerText.trim(), [...${bubble}.querySelectorAll('[role=radio]')].map((node) => node.ariaChecked)]`), ["Use the \u201cmy_token\u201d token?", ["true", "false", "false"]]);
      same(await page.evaluate(`[...${bubble}.querySelectorAll('.q-foot button')].map((node) => node.innerText.trim())`), ["Deny", "Allow"]);
      ok(!(await page.evaluate(`${bubble}.innerText`) as string).includes("Mac"), "nothing sends the user to a Mac");
      await page.evaluate(`${bubble}.querySelectorAll('[role=radio]')[2].click()`);
      await page.until("it is chosen", `${bubble}.querySelectorAll('[role=radio]')[2].ariaChecked === "true"`);
      await page.evaluate(`${button("Allow")}.click()`);
      same(await sent(page, "session.answer"), [{ sessionId: "one", requestId: "ask", value: { value: { scope: "always" } } }]);
      await page.until("no second answer", `${button("Allow")}.disabled`);
    }],
    ["one choice alone has no row, silence is counted down, and Deny closes the question", async (page) => {
      // parity: P24-165, P24-166
      await openCard(page, approval({ route: "otpEnroll", scopes: ["once"], timeoutSeconds: 60 }, new Date().toISOString()));
      same(await page.evaluate(`[${bubble}.querySelectorAll('[role=radio]').length, Boolean(${button("Register")})]`), [0, true]);
      const left = `Number(/\\d+/.exec(${bubble}.querySelector('.va-deadline').innerText)[0])`;
      const first = await page.evaluate(left) as number;
      ok(first > 50 && first <= 60, `${first} seconds are left`);
      await page.until("it counts", `${left} < ${first}`);
      await page.evaluate("__picky.source.answer = () => ({ ok: false, error: { code: 'no', message: 'no', uncertain: false } })");
      await page.evaluate(`${button("Deny")}.click()`);
      await page.until("a lost answer is told, and can be given again", `${bubble}.querySelector('.q-failed') && !${button("Deny")}.disabled`);
      same(await sent(page, "session.answer"), [{ sessionId: "one", requestId: "ask", value: { cancelled: true } }]);
    }],
    ["a use this build does not know is asked in the daemon's words", async (page) => {
      // parity: P24-167
      await openCard(page, approval({ route: "ssh" }));
      same(await page.evaluate(`[${bubble}.querySelector('.q-title').innerText.trim(), ${bubble}.querySelector('.q-opt-label').innerText.trim()]`), ["raw title", "Allow once"]);
    }],
    ["the card of a waiting use holds its buttons until the Host's list drops it, and opens them again when the answer was lost", async (page) => {
      // parity: P23-297, P25-055, P25-056, P25-057, P24-168
      await page.size(1400, 860);
      await page.open(`${site.origin}/?lang=en&theme=light&recording=notices`);
      const at = Date.now();
      const notice = { id: "v9", itemId: "i", itemName: "Deploy", requester: { kind: "main", sessionId: "picky" }, route: "http", target: "GET api.example.com/v1", startedAt: new Date(at).toISOString(), firesAt: new Date(at + 60_000).toISOString() };
      await page.evaluate(`__picky.source.set("vault", { notices: [${JSON.stringify(notice)}] })`);
      const card = "document.querySelector('[data-corner=vault]')";
      const text = `(${card}?.innerText ?? "")`;
      await page.until("the card", `${text}.includes("Deploy") && ${text}.includes("GET api.example.com/v1")`);
      const badge = `Number(/(\\d+)s/.exec(${text})?.[1])`;
      const first = await page.evaluate(badge) as number;
      await page.until("the bar runs without news from the Host", `${badge} < ${first}`);
      const buttons = `[...${card}.querySelectorAll('.pn-notice-buttons button')]`;
      await page.evaluate("globalThis.__held = []; __picky.source.answer = (name) => name === 'vault.resolveNotice' ? new Promise((resolve) => __held.push(resolve)) : { ok: true, value: null }");
      await page.evaluate(`${buttons}[0].click()`);
      await page.until("its buttons wait", `${buttons}.every((node) => node.disabled)`);
      await page.evaluate(`${buttons}[0].click(); ${buttons}[1].click()`);
      same(await sent(page, "vault.resolveNotice"), [{ noticeId: "v9", action: "cancel" }]);
      await page.evaluate("__held[0]({ ok: false, error: { code: 'noAnswer', message: '', uncertain: true } })");
      await page.until("it says that the use goes on", `${text}.includes("Couldn't cancel. It will still be used when the time is up.") && ${buttons}.every((node) => !node.disabled)`);
      await page.evaluate(`${buttons}[1].click()`);
      await page.evaluate("__held[1]({ ok: true, value: null })");
      await page.evaluate("new Promise((resolve) => setTimeout(resolve, 100))");
      ok(await page.evaluate(`${text}.includes("Deploy")`), "the card stays until the Host's list drops the use");
      await page.evaluate("__picky.source.set('vault', { notices: [] })");
      await page.until("it is gone", `!${card}`);
    }],
  ]);
} finally {
  await site.close();
}
