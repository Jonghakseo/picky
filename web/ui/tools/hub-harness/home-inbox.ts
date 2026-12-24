/** The Inbox on fixture data: empty as in the Mac's render gallery, with a Host that answers like the real one. */
import { signal } from "@preact/signals";
import type { InboxItem, InboxItemState, InboxItemSummary } from "@src/domain/inbox";
import type { InboxPageActions, InboxPageData } from "../../src/hub/inbox/InboxPage";
import { stepMailbox, EMPTY_MAILBOX, type MailboxCommand, type MailboxEvent } from "../../src/hub/inbox/mailbox";
import { calls, recorded } from "./fixture";
import { calendarNow } from "./home-calendar";

const usage = { items: 5, maxItems: 2000, attachmentBytes: 0, maxAttachmentBytes: 100 };
const iso = (day: number, hour: number): string => new Date(2026, 11, 23 + day, 0, hour * 60).toISOString();
const item = (id: string, title: string, state: InboxItemState, part: Partial<InboxItemSummary> = {}): InboxItemSummary => ({ id, title, state, source: { kind: "main" }, createdAt: iso(-1, 9), updatedAt: iso(-1, 9), attachmentCount: 0, updates: 0, ...part });

export const inboxItems: InboxItemSummary[] = [
  item("trip", "Check in for the flight to Busan", "scheduled", { deliverAt: iso(2, 9) }),
  item("deps-4", "Weekly dependency report", "new", { source: { kind: "cron", label: "weekly-deps" }, topic: "deps", deliveredAt: iso(0, 9), createdAt: iso(0, 9), attachmentCount: 2 }),
  item("brief", "Design review", "new", { source: { kind: "meeting", meetingId: "m1" }, deliveredAt: iso(0, 8.5) }),
  item("release", "The release branch is ready, and two checks still have to pass before it can go out", "pending", { source: { kind: "pickle", label: "Release notes", sessionId: "s1" }, deliverAt: iso(-1, 9), deliveredAt: iso(-1, 12), updates: 1 }),
  item("deps-3", "Weekly dependency report", "done", { source: { kind: "cron", label: "weekly-deps" }, topic: "deps", deliveredAt: iso(-7, 9), createdAt: iso(-7, 9) }),
];
const BODY = "Two packages have a **new major version**.\n\n- `esbuild` 0.28\n- `vitest` 5\n\n## What to do\n\nUpdate them one at a time and run the [checks](https://example.com/checks).\n\n| Package | Now | New |\n| --- | --- | --- |\n| esbuild | 0.27 | 0.28 |\n\n```sh\npnpm up esbuild\n```";

export const inbox = signal<InboxPageData>({ mailbox: stepMailbox(EMPTY_MAILBOX, { type: "snapshot", revision: 0, items: [], usage })[0], meetings: {}, livePickles: new Set(["s1"]), arrivalNotices: true });
export const changeInbox = (part: Partial<InboxPageData>): void => { inbox.value = { ...inbox.value, ...part }; };
export const answersInbox = { sends: true, bodies: true, delay: 0 };

let revision = 1;
/** The Host's own list. */
let kept: InboxItemSummary[] = [];
function answer(command: MailboxCommand): void {
  calls.push([`inbox.host.${command.type}`, command]);
  const change = (part: Partial<InboxItemSummary>): void => { kept = kept.map((one) => (one.id === command.id ? { ...one, ...part } : one)); };
  switch (command.type) {
    case "read": {
      const found = kept.find(({ id }) => id === command.id);
      if (found && answersInbox.bodies) step({ type: "loaded", item: { ...found, body: BODY, attachments: found.attachmentCount > 0 ? [{ name: "a-very-long-name-of-a-dependency-report.csv", path: "/files/report.csv", size: 12_345 }, { name: "log.txt", path: "/files/log.txt", size: 90 }] : [] } satisfies InboxItem });
      return;
    }
    case "open": change({ state: "pending" }); break;
    case "setDone": change({ state: command.done ? "done" : "pending" }); break;
    case "reschedule": change({ state: "scheduled", deliverAt: new Date(command.at).toISOString() }); break;
    case "receiveNow": change({ state: "new", deliveredAt: new Date(calendarNow.value).toISOString() }); break;
    case "remove": kept = kept.filter(({ id }) => id !== command.id);
  }
  step({ type: "snapshot", revision: revision++, items: kept, usage });
}
function step(event: MailboxEvent): void {
  const [mailbox, commands] = stepMailbox(inbox.value.mailbox, event);
  changeInbox({ mailbox });
  // The Host answers later, never within the same step.
  for (const command of commands) setTimeout(() => answer(command));
}
export function fillInbox(items: InboxItemSummary[] = inboxItems): void {
  kept = items;
  changeInbox({ meetings: { m1: { title: "Design review", status: "planned", briefingItemId: "brief", autoRecord: false, event: { title: "Design review", start: new Date(2026, 11, 23, 14).getTime(), seriesRef: "google:weekly" } } } });
  step({ type: "snapshot", revision: revision++, items, usage });
}

const none = (): void => undefined;
export const inboxActions = recorded<InboxPageActions>({
  mailbox: step, setArrivalNotices: (arrivalNotices) => changeInbox({ arrivalNotices }), send: async () => { await new Promise((done) => setTimeout(done, answersInbox.delay)); return answersInbox.sends; }, openPickle: none, openMeeting: none, excludeSeries: none, openLink: none, openAttachment: none, copy: none,
  setAutoRecord: (id, autoRecord) => changeInbox({ meetings: { ...inbox.value.meetings, [id]: { ...inbox.value.meetings[id]!, autoRecord } } }),
}, "inbox.");
