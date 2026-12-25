/** First-run setup and the accounts on client-core's topics. What setup draws is checked in web/ui, which step it is on in client-core. */
import { ok, same, type HubCheck, type HubPageDriver } from "../hub-check-kit";
import type { Page } from "../checks";

const HOST = { status: "connected", sessions: "complete", everLoaded: true, host: { lifetime: "app" } };
const none = { status: { kind: "notConfigured" }, accounts: [] };
const account = (id: string, active: boolean, more = {}): object => ({ id, label: `${id}@example.com`, active, ...more });
const accounts = (anthropic: object, chatgpt: object = none): object => ({ providers: { "openai-codex": chatgpt, anthropic, "google-ai-ultra": none } });
const setup = (more = {}): object => ({ isPresented: true, stage: "account", isRepairing: false, model: { kind: "missing" }, request: { kind: "idle" }, sampleFailed: false, saveFailed: false, ...more });
/** 2026-12-25T05:00:00.000Z, counted from 2001. */
const DATE = Date.UTC(2026, 11, 25, 5) / 1_000 - 978_307_200;

const sent = (page: Page, prefix: string): Promise<unknown[]> => page.evaluate(`__hub.source.sent.filter(({ name }) => name.startsWith(${JSON.stringify(prefix)})).map(({ name, args }) => [name, args])`);
const press = (page: Page, within: string, text: string): Promise<unknown> => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(`${within} button`)})].find((node) => node.textContent === ${JSON.stringify(text)}).click()`);
const said = (page: Page, words: string): Promise<void> => page.until(words, `document.querySelector(".hb")?.innerText.includes(${JSON.stringify(words)})`);

async function open(page: Page, hub: HubPageDriver, state: object, app = {}): Promise<void> {
  await hub.open();
  await hub.settings(app);
  await hub.set("connection", HOST);
  await hub.set("accounts", accounts(none));
  await hub.set("permissions", { permissions: [{ id: "microphone", isGranted: true }] });
  await hub.set("onboarding", state);
}

export const checks: HubCheck[] = [
  // parity: P26-045, P26-053
  ["onboarding: it stands in the place of the pages, help and settings lead back to it, and it leaves by itself", async (page, hub) => {
    await open(page, hub, setup());
    await said(page, "Start your first task with Picky");
    same(await page.evaluate("document.querySelector('.hb-sidebar')"), null);
    await press(page, ".ob-footer", "Settings");
    await page.until("the settings", "document.querySelectorAll('.hs-group').length === 7");
    ok(await page.evaluate("__hub.host.navigator.state.value.page === 'settings'"), "settings are open");
    await press(page, ".hb-back-to-setup", "Back to setup");
    await said(page, "Start your first task with Picky");
    await press(page, ".ob-footer", "Help");
    await page.until("the guides", "document.querySelector('#hub-page-guides')");
    await press(page, ".hb-back-to-setup", "Back to setup");
    await said(page, "Start your first task with Picky");
    await hub.set("onboarding", setup({ isPresented: false, stage: "completed" }));
    await page.until("the pages", "document.querySelector('.hb-sidebar') && !document.querySelector('.ob')");
  }],
  // parity: P19-105, P19-106, P26-062
  ["onboarding: an account is connected through client-core, and a failure is told in Picky's words", async (page, hub) => {
    await open(page, hub, setup());
    await page.until("the buttons", "document.querySelectorAll('.ob-provider button').length === 2");
    await page.evaluate("document.querySelectorAll('.ob-provider button')[1].click()");
    same(await sent(page, "accounts.signIn"), [["accounts.signIn", { provider: "anthropic", method: "browser" }]]);
    await hub.set("accounts", accounts({ status: { kind: "signingIn", method: "browser" }, accounts: [] }));
    await said(page, "Finish sign-in in your browser");
    await press(page, ".ob", "Reopen sign-in page");
    await press(page, ".ob", "Cancel");
    same((await sent(page, "accounts.")).slice(1), [["accounts.reopenSignIn", { provider: "anthropic" }], ["accounts.cancelSignIn", { provider: "anthropic" }]]);
    for (const [failure, words] of [
      [{ kind: "timedOut" }, "Sign-in timed out. Try signing in again."],
      [{ kind: "disconnected" }, "The local service disconnected during sign-in. Try signing in again."],
      [{ kind: "browserNotOpened", detail: "https://example.com/oauth" }, "Could not open the sign-in URL: https://example.com/oauth"],
      [{ kind: "invalidUrl", detail: "file:///x" }, "The provider returned an invalid sign-in URL: file:///x"],
      [{ kind: "codeMissing" }, "No sign-in code arrived. Try again or use browser sign-in."],
      [{ kind: "service", detail: "Claude said no" }, "Claude said no"],
    ] as const) {
      await hub.set("accounts", accounts({ status: { kind: "failed", failure }, accounts: [] }));
      await said(page, words);
    }
  }],
  // parity: P19-095, P19-097, P19-098
  ["onboarding: the permission, the shortcut of the settings, and why a request failed", async (page, hub) => {
    await open(page, hub, setup({ stage: "permissions", model: { kind: "ready" } }));
    await hub.set("permissions", { permissions: [{ id: "microphone", isGranted: false }] });
    await said(page, "0 of 1 permissions allowed");
    await page.evaluate("document.querySelector('.ob-row button').click()");
    same(await sent(page, "permissions."), [["permissions.request", { id: "microphone" }]]);
    await hub.set("onboarding", setup({ stage: "practice", model: { kind: "ready" } }));
    // The key's name on the system the page runs on.
    const control = await page.evaluate("/Windows/.test(navigator.userAgent)") ? "Ctrl" : "Control";
    await said(page, `${control} twice shortcut`);
    await hub.settings({ quickInputShortcut: { kind: "modifierCombo", modifiers: 262_144, keyCode: 49 } });
    await said(page, `${control} + Space shortcut`);
    for (const [problem, words] of [
      [{ code: "noReply" }, "Picky finished without a reply."], [{ code: "cancelled" }, "Request stopped."], [{ code: "interrupted" }, "The connection stopped before a reply arrived."],
      [{ message: "raw words", presentation: { code: "agentFailedWithoutDetail" } }, "What we found"], [{ message: "The model is busy." }, "The model is busy."],
    ] as const) {
      await hub.set("onboarding", setup({ stage: "practice", model: { kind: "ready" }, request: { kind: "failed", problem } }));
      await said(page, words);
    }
    ok(await page.evaluate("!document.querySelector('.ob').innerText.includes('raw words')"), "the daemon's raw words do not show");
    await press(page, ".ob", "Try again");
    same(await sent(page, "onboarding."), [["onboarding.openSample", { isRetry: true }]]);
  }],
  // parity: P19-094, P19-100, P26-090
  ["onboarding: copying, continuing later, and the way to the first reply", async (page, hub) => {
    await open(page, hub, setup({ stage: "practice", model: { kind: "ready" } }));
    await page.evaluate("__hub.source.answer = () => ({ ok: true, value: null }); window.close = () => { globalThis.__closed = (globalThis.__closed ?? 0) + 1; }");
    await said(page, "Example request");
    await press(page, ".ob", "Copy example");
    same([await sent(page, "shell.writeClipboard"), await sent(page, "main.")], [[["shell.writeClipboard", { text: "Summarize this page in three lines." }]], []]);
    await hub.set("onboarding", setup({ isRepairing: true }));
    await said(page, "Continue later");
    await press(page, ".ob-footer", "Continue later");
    same([await sent(page, "onboarding.continueLater"), await page.evaluate("globalThis.__closed")], [[["onboarding.continueLater", {}]], 1]);
    await hub.set("onboarding", setup({ stage: "reply", model: { kind: "ready" }, firstReply: { date: DATE, text: "Four days in Seoul." } }));
    await said(page, "Four days in Seoul.");
    await page.evaluate("globalThis.__moves = []; { const { send } = __hub.host.navigator; __hub.host.navigator.send = (event) => { __moves.push(event); send(event); }; }");
    await press(page, ".ob", "View in conversation");
    same([await sent(page, "onboarding.finish"), await page.evaluate("__moves")], [[["onboarding.finish", {}]], [{ type: "showConversation", replyDate: Date.UTC(2026, 11, 25, 5) }]]);
    const messages = [["user", "Summarize", "2026-12-25T04:59:00.000Z"], ["assistant", "Four days in Seoul.", "2026-12-25T05:00:00.000Z"]].map(([role, text, createdAt]) => ({ id: createdAt, role, text, createdAt }));
    await hub.set("main", { loaded: true, messages: { items: messages, older: 0 }, activity: null, busy: false, question: null, tasks: [], decisions: [], piSession: null });
    await hub.settings({ onboardingProgress: { practiceStarted: true, firstReplyDate: DATE, completion: "firstReply" } });
    await hub.set("onboarding", setup({ isPresented: false, stage: "completed" }));
    await page.until("the next step", "[...document.querySelectorAll('#hub-page-conversation button.hb-card')].length === 1");
    await page.evaluate("document.querySelector('#hub-page-conversation button.hb-card').click()");
    await page.until("the guides", "__hub.host.navigator.state.value.page === 'guides'");
  }],
  // parity: P19-113, P19-117
  ["accounts: the settings show them with their limits, and act on the one that was pressed", async (page, hub) => {
    await open(page, hub, setup({ isPresented: false, stage: "completed" }));
    const checked = (accountId: string, active: boolean): object => ({ provider: "anthropic", accountId, label: null, name: null, active, plan: "Max 5x", errorMessage: null, needsLogin: false, session: { usedPercent: 25, resetsAt: null }, weekly: null });
    await page.evaluate(`__hub.source.answer = (name) => name === "usage.limits" ? { ok: true, value: ${JSON.stringify({ providers: [], accounts: [checked("me", true), checked("work", false)] })} } : name.startsWith("accounts.") ? { ok: true, value: null } : undefined`);
    const two = [account("me", true), account("work", false, { name: "Work" })];
    await hub.set("accounts", accounts({ status: { kind: "configured" }, accounts: two }, { status: { kind: "configured" }, accounts: [] }));
    await page.evaluate("__hub.host.openLink('picky://settings/accounts')");
    await said(page, "Configured: Sign-in saved");
    await page.until("the limits of both", "[...document.querySelectorAll('.hs-account')].filter((node) => node.textContent.includes('75% left')).length === 2");
    same((await sent(page, "accounts."))[0], ["accounts.refresh", {}]);
    await page.evaluate("document.querySelectorAll('.hs-account-choice')[1].click()");
    same((await sent(page, "accounts.")).at(-1), ["accounts.switch", { provider: "anthropic", accountId: "work" }]);
    await page.until("the limits are read afresh", "__hub.source.sent.some(({ name, args }) => name === 'usage.limits' && args.force === true)");
    await hub.set("accounts", accounts({ status: { kind: "configured" }, accounts: two, notice: { kind: "failed", failure: { kind: "service", detail: "Unknown account" } } }));
    await said(page, "Unknown account");
    same(await page.evaluate("document.querySelectorAll('.hs-account').length"), 2);
    await hub.set("accounts", accounts({ status: { kind: "configured" }, accounts: two, notice: { kind: "switched", accountId: "work" } }));
    await said(page, "Switched to Work.");
  }],
];
