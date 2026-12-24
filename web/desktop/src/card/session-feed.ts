/**
 * The open Pickle's topic with what the topic leaves out put back. client-core cuts long items and sends the newest part of long
 * lists only (`topics/budget.ts` there); the card shows whole messages, may edit whole queued ones, and goes back in time.
 */
import { computed, signal, type ReadonlySignal } from "@preact/signals";
import type { Cut, Newest, SessionListName, SessionState, SessionView } from "../../../client-core/src/page/protocol";
import type { PickySessionMessage } from "@src/protocol";
import { topicSignal, type PageSource } from "../page/source";

/** The lists a user reads or edits in full. The others are summaries wherever the card shows them. */
const READ_WHOLE = ["steers", "followUps", "scheduled", "held"] as const satisfies readonly SessionListName[];

interface Whole {
  /** Names the version that was read. */
  hash: string;
  item: object;
  editToken: string;
}

/** What reading an item in full needs to know of it. */
type CutItem = { id?: string; cut?: true; fullHash?: string };

export interface SessionFeed {
  readonly state: ReadonlySignal<SessionState | undefined>;
  /** Earlier messages exist and are not in `state` yet. */
  readonly older: ReadonlySignal<boolean>;
  /** Puts the page of messages before the first one into `state`. One at a time. */
  loadOlder(): Promise<void>;
  /** Proof that the whole of a cut queued message was read, which its edit has to bring along. */
  editToken(itemId: string): string | undefined;
  dispose(): void;
}

export function sessionFeed(source: PageSource, sessionId: string): SessionFeed {
  const topic = topicSignal(source, `session/${sessionId}`);
  /** By item id: the newest whole version read. It stays on screen while a newer one is on its way. */
  const whole = signal<ReadonlyMap<string, Whole>>(new Map());
  const reading = new Set<string>();
  const earlier = signal<{ messages: Array<Cut<PickySessionMessage>>; older: number } | undefined>(undefined);
  let loading = false;

  const read = async (list: SessionListName, item: CutItem): Promise<void> => {
    const { id, fullHash } = item;
    if (!item.cut || !fullHash || id === undefined || whole.value.get(id)?.hash === fullHash || reading.has(id)) return;
    reading.add(id);
    const outcome = await source.command("session.item", { sessionId, list, fullHash });
    reading.delete(id);
    if (outcome.ok) whole.value = new Map(whole.value).set(id, { hash: fullHash, item: outcome.value.item, editToken: outcome.value.editToken });
    // It grew meanwhile (an answer being written): the topic has its newer hash.
    const now = current(list)?.find((held) => held.id === id);
    if (now && now.fullHash !== fullHash) void read(list, now);
  };
  const current = (list: SessionListName): CutItem[] | undefined => {
    const state = topic.value.peek();
    if (state?.availability !== "ready") return undefined;
    const held = list === "messages" ? state.session.messages : state.session.queue?.[list as (typeof READ_WHOLE)[number]];
    return held?.items;
  };
  const put = <T extends { id?: string }>(items: Array<Cut<T>>): Array<Cut<T>> =>
    items.some((item) => item.cut && whole.value.has(item.id ?? "")) ? items.map((item) => (item.cut ? ((whole.value.get(item.id ?? "")?.item as T | undefined) ?? item) : item)) : items;

  const state = computed((): SessionState | undefined => {
    const now = topic.value.value;
    if (now?.availability !== "ready") return now;
    const { session } = now;
    const messages = session.messages && joined(earlier.value, session.messages);
    const queue = session.queue && Object.fromEntries(READ_WHOLE.map((list) => [list, { ...session.queue![list], items: put<CutItem>(session.queue![list].items) }]));
    return { availability: "ready", session: { ...session, messages: messages && { ...messages, items: put(messages.items) }, queue: queue as SessionView["queue"] } };
  });

  /** What the topic no longer carries because newer messages took its room stays with the page. */
  let last: Newest<PickySessionMessage> | undefined;
  const stopKeeping = topic.value.subscribe((now) => {
    if (now?.availability !== "ready") return;
    const messages = now.session.messages ?? undefined;
    if (messages && last && messages.older > last.older && messages.items[0]) {
      const at = last.items.findIndex(({ id }) => id === messages.items[0]!.id);
      const before = earlier.peek() ?? { messages: [], older: last.older };
      if (at > 0) earlier.value = { messages: [...before.messages, ...last.items.slice(0, at)], older: before.older };
    }
    // Everything fits again (a rewind, a new conversation): what was read earlier may be gone.
    if (messages && messages.older === 0) earlier.value = undefined;
    last = messages;
    for (const item of messages?.items ?? []) void read("messages", item);
    for (const list of READ_WHOLE) for (const item of now.session.queue?.[list].items ?? []) void read(list, item);
  });

  const older = computed(() => {
    const now = state.value;
    return now?.availability === "ready" && (now.session.messages?.older ?? 0) > 0;
  });
  return {
    state,
    older,
    loadOlder: async () => {
      const now = state.peek();
      const before = now?.availability === "ready" ? now.session.messages?.items[0]?.id : undefined;
      if (loading || !older.peek() || before === undefined) return;
      loading = true;
      const outcome = await source.command("session.messages", { sessionId, before });
      loading = false;
      const after = state.peek();
      // The start moved meanwhile: this page would not join on.
      if (!outcome.ok || after?.availability !== "ready" || after.session.messages?.items[0]?.id !== before) return;
      earlier.value = { messages: [...outcome.value.messages, ...(earlier.peek()?.messages ?? [])], older: outcome.value.older };
      for (const item of outcome.value.messages) void read("messages", item);
    },
    editToken: (itemId) => whole.peek().get(itemId)?.editToken,
    dispose: () => {
      stopKeeping();
      topic.dispose();
    },
  };
}

function joined(earlier: { messages: Array<Cut<PickySessionMessage>>; older: number } | undefined, newest: Newest<PickySessionMessage>): Newest<PickySessionMessage> {
  if (!earlier || newest.older === 0) return newest;
  const first = newest.items[0]?.id;
  const overlap = earlier.messages.findIndex(({ id }) => id === first);
  return { items: [...(overlap < 0 ? earlier.messages : earlier.messages.slice(0, overlap)), ...newest.items], older: earlier.older };
}
