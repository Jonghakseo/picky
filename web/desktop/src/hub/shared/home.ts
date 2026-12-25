/** What the Meetings, Calendar, Inbox, and Conversation pages have in common: long lists read whole, and what an action came to. */
import { useEffect, useState } from "preact/hooks";
import { t } from "@ui/i18n";
import type { InboxItemSummary } from "@src/domain/inbox";
import type { MeetingSummary } from "@src/domain/meeting";
import type { CommandFailure, CommandOutcome, FirstOf, MailboxState, MeetingsState } from "../../../../client-core/src/page/protocol";
import type { PageSource } from "../../page/source";
import type { HubHost } from "../host";

/** The two lists a topic carries the first part of. */
interface Lists {
  meetings: { state: MeetingsState; item: MeetingSummary };
  mailbox: { state: MailboxState; item: InboxItemSummary };
}
const FIRST: { [Name in keyof Lists]: (state: Lists[Name]["state"]) => FirstOf<Lists[Name]["item"]> } = { meetings: ({ meetings }) => meetings, mailbox: ({ items }) => items };

/**
 * Follows a list to its end: `listener` gets each state with every item. The part the topic leaves out is read once and again when
 * the topic says that it changed; until then the one read last stands.
 */
export function followWhole<Name extends keyof Lists>(source: PageSource, name: Name, listener: (state: Lists[Name]["state"], items: ReadonlyArray<Lists[Name]["item"]>) => void): () => void {
  type Item = Lists[Name]["item"];
  let state: Lists[Name]["state"] | undefined;
  let rest: readonly Item[] = [];
  let restKey = "";
  let isOver = false;
  const first = (): FirstOf<Item> => FIRST[name](state!);
  const tell = (): void => {
    const { items, more } = first();
    const shown = new Set(items.map(({ id }) => id));
    listener(state!, more === 0 ? items : [...items, ...rest.filter(({ id }) => !shown.has(id))]);
  };
  const readRest = async (key: string): Promise<void> => {
    const read: Item[] = [];
    const from = first().items.length;
    for (let more = first().more; more > 0;) {
      const outcome = await (name === "meetings" ? source.command("meeting.list", { from: from + read.length }) : source.command("mailbox.list", { from: from + read.length })) as CommandOutcome<"meeting.list"> | CommandOutcome<"mailbox.list">;
      if (isOver || key !== restKey) return;
      if (!outcome.ok || outcome.value.items.length === 0) return void (restKey = "");
      read.push(...outcome.value.items as Item[]);
      more = outcome.value.more;
    }
    rest = read;
    tell();
  };
  const stop = source.subscribe(name, (next) => {
    state = next as Lists[Name]["state"];
    const { items, more, moreVersion } = first();
    const key = more === 0 ? "" : `${moreVersion},${items.length},${more}`;
    const isNew = key !== restKey;
    restKey = key;
    tell();
    if (isNew && more > 0) void readRest(key);
  });
  return () => {
    isOver = true;
    stop();
  };
}

export function useWhole<Name extends keyof Lists>({ source }: HubHost, name: Name): { state: Lists[Name]["state"]; items: ReadonlyArray<Lists[Name]["item"]> } | undefined {
  const [held, setHeld] = useState<{ state: Lists[Name]["state"]; items: ReadonlyArray<Lists[Name]["item"]> }>();
  useEffect(() => followWhole(source, name, (state, items) => setHeld({ state, items })), []);
  return held;
}

/** What a failure is to the pages that have words of their own for each code (`PickyMeetingCommandError`). */
export function meetingFailure({ code, noAnswer }: CommandFailure): { code: string } {
  if (noAnswer === "disconnected" || code === "notConnected") return { code: "disconnected" };
  return { code: code === "noAnswer" ? "timedOut" : code };
}

/** The value, or a rejection with the code the page words. */
export async function valueOf<Value>(work: Promise<{ ok: true; value: Value } | { ok: false; error: CommandFailure }>): Promise<Value> {
  const outcome = await work;
  if (outcome.ok) return outcome.value;
  throw meetingFailure(outcome.error);
}

export function failureText({ code, message, uncertain }: CommandFailure): string {
  if (code === "noShell") return t("desktop.hub.needsApp");
  return uncertain ? t("desktop.action.uncertain") : t("desktop.action.failed", message);
}

/** A Task's block shows the daemon's own words, and one sentence for a command that did not get there (`PickyMainTaskStore`). */
export const taskFailureText = ({ code, message }: CommandFailure): string => (["notConnected", "noAnswer", "internal"].includes(code) ? t("hub.tasks.error.commandFailed") : message);

/** For an action whose page has no place for a failure. */
export async function sayFailure(host: HubHost, work: Promise<{ ok: true } | { ok: false; error: CommandFailure }>): Promise<boolean> {
  const outcome = await work;
  if (!outcome.ok) host.say(failureText(outcome.error));
  return outcome.ok;
}

/** Through the shell, or in a browser tab by the page itself. */
export async function copyText({ source }: HubHost, text: string): Promise<void> {
  const outcome = await source.command("shell.writeClipboard", { text });
  if (!outcome.ok) await navigator.clipboard.writeText(text).catch(() => undefined);
}

export async function changeSetting(host: HubHost, path: string[], value: unknown): Promise<void> {
  await sayFailure(host, host.source.command("settings.change", { changes: [{ path, value }] }));
}
