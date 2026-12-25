/** What the checks of the card on a conversation of their own share: parts-check.ts and composer-check.ts. */
import type { CommandName } from "../../client-core/src/page/protocol";
import { serveRecordings } from "./browser.mjs";
import type { Page } from "./checks";

export const site = await serveRecordings();
export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
export const sent = (page: Page, name: CommandName): Promise<unknown[]> => page.evaluate(`__picky.source.sent.filter((command) => command.name === ${JSON.stringify(name)}).map((command) => command.args)`);
export const text = (page: Page, selector: string): Promise<string[]> => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((node) => node.innerText.replace(/\\s+/g, " ").trim())`);
export const has = (selector: string): string => `document.querySelector(${JSON.stringify(selector)})`;
export const press = (page: Page, selector: string): Promise<void> => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
/** Changes the open Pickle's session, as a patch would. */
export const change = (page: Page, more: object): Promise<void> => page.evaluate(`(() => { const { source } = __picky; let state; source.subscribe("session/one", (next) => { state = next; })(); const more = ${JSON.stringify(more)}; source.set("session/one", { ...state, session: { ...state.session, ...more, meta: { ...state.session.meta, ...more.meta } } }); })()`);
/** Answers by command name, as the source of functions of the arguments. Everything else is accepted. */
export const answers = (page: Page, table: Record<string, string>): Promise<void> => page.evaluate(`(() => { const table = { ${Object.entries(table).map(([name, source]) => `${JSON.stringify(name)}: ${source}`).join(", ")} }; __picky.source.answer = (name, args) => (name in table ? table[name](args) : { ok: true, value: null }); })()`);
export const REFUSED = "() => ({ ok: false, error: { code: 'failed', message: 'no', uncertain: false } })";
/** Files the conversation names are there: one red pixel each. */
export const PICTURES = { "file.describe": "({ path }) => ({ ok: true, value: { fileId: path, path, name: path.split('/').at(-1), kind: 'image', mime: 'image/png', size: 70 } })", "file.read": "() => ({ ok: true, value: { base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', next: null } })" };
export const media = (page: Page, name: string, value: string): Promise<unknown> => page.send("Emulation.setEmulatedMedia", { features: [{ name, value }] });

export const DAY = "2026-12-20T";
export const time = (minutes: number): string => new Date(Date.parse(`${DAY}01:00:00Z`) + minutes * 60_000).toISOString();
export type Item = Record<string, unknown>;
export const items = (...list: Item[]): object => ({ messages: { older: 0, items: list.map((item, index) => ({ id: `m${index}`, createdAt: time(index), ...item })) } });
export const user = (words: string, more: Item = {}): Item => ({ kind: "user_text", originatedBy: "user", text: words, ...more });
export const agent = (words: string): Item => ({ kind: "agent_text", text: words });
export const system = (more: Item): Item => ({ kind: "system", ...more });
export const lines = (count: number): string => Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");

/** The card on a conversation of its own. */
export async function open(page: Page, session: object = {}, { recording = "conversation", height = 900, lang = "en", table = {} as Record<string, string> } = {}): Promise<void> {
  await page.size(1280, height);
  await page.open(`${site.origin}/?lang=${lang}&theme=light&recording=${recording}`);
  await answers(page, table);
  await change(page, session);
  if (height > 1_000) await page.evaluate(`__picky.store.update({ cardSize: { width: 446, height: ${height - 300} } })`);
  await page.click('[data-row="one"]');
  await page.until("the card is open", "document.querySelector('[data-card=one]:not(.is-opening) .msgs')");
}
export const TALL = { height: 3_000 };
export const compose = async (page: Page, words: string): Promise<void> => { await page.click(".composer-editor"); await page.type(words); };
