/**
 * The texts of the Telegram setup: a bot token, the connection code in a pasted message, and the owner link as the Telegram app opens it.
 * Ports of `PickyTelegramBotToken`, `PickyTelegramConnectionCode` and `telegramAppURL` (`Picky/Remote/PickyRemoteAccessController.swift`);
 * `scripts/remote-access-fixture` records the Swift answers.
 */

/** What BotFather hands out. Only a value that cannot be a token is refused here. */
export const isPlausibleBotToken = (token: string): boolean => /^\d{3,20}:[A-Za-z0-9_-]{20,100}$/.test(token);

/** The gateway drops anything longer without an answer. */
const MAX_CODE_LENGTH = 40;

/** People paste the bot's whole message, so a `XXXX-XXXX` inside it is picked out. `unreadable`: too long to be a code, and none inside. */
export type ConnectionCode = { kind: "send"; code: string } | { kind: "empty" | "unreadable" };

export function readConnectionCode(raw: string): ConnectionCode {
  const text = raw.trim();
  if (text === "") return { kind: "empty" };
  const code = /(?<![A-Za-z0-9])[A-Za-z0-9]{4}-[A-Za-z0-9]{4}(?![A-Za-z0-9])/.exec(text)?.[0];
  if (code !== undefined) return { kind: "send", code: code.toUpperCase() };
  return text.length > MAX_CODE_LENGTH ? { kind: "unreadable" } : { kind: "send", code: text };
}

/** `https://t.me/<bot>?start=<code>` as `tg://resolve?domain=<bot>&start=<code>`; undefined for anything else. */
export function telegramAppUrl(ownerLink: string): string | undefined {
  const [, bot, query] = /^https:\/\/t\.me\/([A-Za-z0-9_-]+)\?([^#]*)/.exec(ownerLink) ?? [];
  if (bot === undefined) return undefined;
  const code = new URLSearchParams(query).get("start") ?? "";
  return /^[A-Za-z0-9_-]+$/.test(code) ? `tg://resolve?domain=${bot}&start=${code}` : undefined;
}

/** The only owner link that is opened for the user. */
export const isTelegramWebLink = (link: string): boolean => /^https:\/\/t\.me\//.test(link);
