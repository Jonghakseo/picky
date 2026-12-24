/**
 * The page's side of the page protocol: topics with their revisions and patches, commands with their results, parts joined.
 * Transport-neutral and free of the DOM, so a page, the debug page, and the tests share it. The owner opens the transport,
 * passes every message to `receive`, and says when the transport came up or went down.
 */
import { applyPatch } from "./patch";
import type { CommandArgs, CommandName, CommandOutcome, CoreToPage, PageToCore, Topic, TopicState } from "./protocol";

/** Where the loopback page server's one-time link leaves the key of this tab (`bridge/page-server.ts`). */
export const PAGE_KEY_STORAGE = "picky-page-key";

/** Undefined in a shell and in tests, whose transports need no key. */
function storedPageKey(): string | undefined {
  const { sessionStorage } = globalThis as { sessionStorage?: { getItem(name: string): string | null } };
  return sessionStorage?.getItem(PAGE_KEY_STORAGE) ?? undefined;
}

type Listener = (state: unknown) => void;

interface HeldTopic {
  listeners: Set<Listener>;
  /** Absent until the first snapshot, and while a new one is awaited after a gap. */
  revision?: number;
  state?: unknown;
}

export class PageClient {
  private send?: (text: string) => void;
  private readonly topics = new Map<Topic, HeldTopic>();
  private readonly commands = new Map<string, (outcome: CommandOutcome) => void>();
  private nextCommand = 0;
  /** Messages of which parts arrived, by id. */
  private readonly parts = new Map<number, string[]>();

  /** The transport is open. Every topic somebody listens to is asked for again; the last state stays on screen until it comes. */
  opened(send: (text: string) => void, key = storedPageKey()): void {
    this.send = send;
    this.parts.clear();
    if (key !== undefined) this.post({ type: "signIn", key });
    for (const [topic, held] of this.topics) {
      held.revision = undefined;
      this.post({ type: "subscribe", topic });
    }
  }

  /** The transport is gone. A command without a result may have been carried out; it is not sent again. */
  closed(): void {
    this.send = undefined;
    this.parts.clear();
    const waiting = [...this.commands.values()];
    this.commands.clear();
    for (const resolve of waiting) resolve({ ok: false, error: { code: "noAnswer", message: "The connection to Picky was lost.", uncertain: true } });
  }

  /** Calls `listener` with the state now, if it is known, and after every change. Returns how to stop. */
  subscribe<T extends Topic>(topic: T, listener: (state: TopicState<T>) => void): () => void {
    let held = this.topics.get(topic);
    if (!held) {
      held = { listeners: new Set() };
      this.topics.set(topic, held);
      this.post({ type: "subscribe", topic });
    }
    const entry = held;
    const call = listener as Listener;
    entry.listeners.add(call);
    if (entry.state !== undefined) call(entry.state);
    return () => {
      if (!entry.listeners.delete(call) || entry.listeners.size > 0) return;
      this.topics.delete(topic);
      this.post({ type: "unsubscribe", topic });
    };
  }

  state<T extends Topic>(topic: T): TopicState<T> | undefined {
    return this.topics.get(topic)?.state as TopicState<T> | undefined;
  }

  command<N extends CommandName>(name: N, args: CommandArgs<N>, signal?: AbortSignal): Promise<CommandOutcome<N>> {
    if (!this.send) return Promise.resolve({ ok: false, error: { code: "notConnected", message: "Picky is not connected.", uncertain: false } });
    const id = `c${(this.nextCommand += 1)}`;
    return new Promise((resolve) => {
      this.commands.set(id, resolve as (outcome: CommandOutcome) => void);
      signal?.addEventListener("abort", () => { if (this.commands.has(id)) this.post({ type: "cancel", id }); }, { once: true });
      this.post({ type: "command", id, name, args });
    });
  }

  receive(text: string): void {
    const message = JSON.parse(text) as CoreToPage;
    switch (message.type) {
      case "snapshot": {
        const held = this.topics.get(message.topic);
        if (held) this.replace(held, message.revision, message.state);
        return;
      }
      case "patch": {
        const held = this.topics.get(message.topic);
        // Without a revision a snapshot is on its way, and it already holds this change.
        if (!held || held.revision === undefined) return;
        if (held.revision !== message.baseRevision) return this.resync(message.topic, held);
        let next: unknown;
        try {
          next = applyPatch(held.state, message.ops);
        } catch {
          return this.resync(message.topic, held);
        }
        this.replace(held, message.revision, next);
        return;
      }
      case "result": {
        const resolve = this.commands.get(message.id);
        this.commands.delete(message.id);
        resolve?.(message.outcome);
        return;
      }
      case "part": {
        const parts = this.parts.get(message.id) ?? [];
        parts.push(message.text);
        if (message.final) this.parts.delete(message.id);
        else this.parts.set(message.id, parts);
        // A message that was given up ends with an empty last part.
        if (message.final && message.text !== "") this.receive(parts.join(""));
        return;
      }
      case "invalid": return;
    }
  }

  private resync(topic: Topic, held: HeldTopic): void {
    held.revision = undefined;
    this.post({ type: "subscribe", topic });
  }

  private replace(held: HeldTopic, revision: number, state: unknown): void {
    held.revision = revision;
    held.state = state;
    for (const listener of [...held.listeners]) listener(state);
  }

  private post(message: PageToCore): void {
    this.send?.(JSON.stringify(message));
  }
}
