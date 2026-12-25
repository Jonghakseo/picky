/**
 * Where the page's state comes from: client-core over the page socket, or a recorded snapshot of the topics
 * (`?recording=<name>`), which needs no Host and draws the same thing every time.
 */
import { signal, type ReadonlySignal, type Signal } from "@preact/signals";
import { PageClient } from "../../../client-core/src/page/client";
import type { CommandArgs, CommandName, CommandOutcome, Topic, TopicState } from "../../../client-core/src/page/protocol";

export interface PageSource {
  subscribe<T extends Topic>(topic: T, listener: (state: TopicState<T>) => void): () => void;
  command<N extends CommandName>(name: N, args: CommandArgs<N>, signal?: AbortSignal): Promise<CommandOutcome<N>>;
  /** The page's own link to client-core. The Host's is in the `connection` topic. */
  readonly linked: ReadonlySignal<boolean>;
  /** client-core no longer knows this tab: only a new link from Picky opens the page again. */
  readonly signedOut: ReadonlySignal<boolean>;
}

/** `NOT_SIGNED_IN_CLOSE_CODE` of client-core's page server. */
const SIGNED_OUT_CLOSE_CODE = 4401;
const RECONNECT_MS = [250, 500, 1_000, 2_000, 5_000] as const;

/** A source whose page can say when what it sent has arrived. */
export interface SocketSource extends PageSource {
  /** Resolves when client-core answered what the page has sent just now, and any draft or review it sent before. */
  settled(): Promise<void>;
}

export function socketSource(url: string): SocketSource {
  const client = new PageClient();
  const linked = signal(false);
  const signedOut = signal(false);
  const running = new Map<Promise<unknown>, CommandName>();
  let failures = 0;
  const open = (): void => {
    const socket = new WebSocket(url);
    socket.addEventListener("open", () => {
      failures = 0;
      client.opened((text) => socket.send(text));
      linked.value = true;
    });
    socket.addEventListener("message", (event) => client.receive(String(event.data)));
    socket.addEventListener("close", ({ code }) => {
      client.closed();
      linked.value = false;
      if (code === SIGNED_OUT_CLOSE_CODE) {
        signedOut.value = true;
        return;
      }
      setTimeout(open, RECONNECT_MS[Math.min(failures, RECONNECT_MS.length - 1)]);
      failures += 1;
    });
  };
  open();
  return {
    linked,
    signedOut,
    subscribe: (topic, listener) => client.subscribe(topic, listener),
    command: (name, args, abort) => {
      const outcome = client.command(name, args, abort);
      running.set(outcome, name);
      void outcome.then(() => running.delete(outcome));
      return outcome;
    },
    settled: async () => {
      // Something that takes its time and has nothing to do with typing is not waited for.
      const others = new Set([...running].flatMap(([outcome, name]) => (/^(draft|review)\./.test(name) ? [] : [outcome])));
      for (;;) {
        // A save may wait for the one before it.
        await new Promise((resolve) => { setTimeout(resolve); });
        const owed = [...running.keys()].filter((outcome) => !others.has(outcome));
        if (owed.length === 0) return;
        await Promise.all(owed);
      }
    },
  };
}

/** Topic states by name, as client-core sent them. */
export type Recording = Partial<Record<Topic, unknown>>;

export class RecordedSource implements PageSource {
  readonly linked = signal(true);
  readonly signedOut = signal(false);
  /** Every command the page sent, for tests. */
  readonly sent: Array<{ name: CommandName; args: unknown }> = [];
  /** What a test wants a command to come to; undefined leaves the refusal below. */
  answer?: (name: CommandName, args: unknown) => CommandOutcome | Promise<CommandOutcome> | undefined;
  private readonly listeners = new Map<Topic, Set<(state: unknown) => void>>();

  constructor(private readonly topics: Recording) {}

  subscribe<T extends Topic>(topic: T, listener: (state: TopicState<T>) => void): () => void {
    const call = listener as (state: unknown) => void;
    const listeners = this.listeners.get(topic) ?? new Set();
    this.listeners.set(topic, listeners.add(call));
    if (this.topics[topic] !== undefined) call(this.topics[topic]);
    return () => { listeners.delete(call); };
  }

  command<N extends CommandName>(name: N, args: CommandArgs<N>): Promise<CommandOutcome<N>> {
    this.sent.push({ name, args });
    const outcome = this.answer?.(name, args) ?? { ok: false, error: { code: "notConnected", message: "This page plays a recording.", uncertain: false } };
    return Promise.resolve(outcome as CommandOutcome<N>);
  }

  /** Replaces one topic, as a patch would. */
  set<T extends Topic>(topic: T, state: TopicState<T>): void {
    this.topics[topic] = state;
    for (const listener of this.listeners.get(topic) ?? []) listener(state);
  }
}

/** A topic as a signal, undefined until its first state. `dispose` ends the subscription. */
export function topicSignal<T extends Topic>(source: PageSource, topic: T): { value: Signal<TopicState<T> | undefined>; dispose: () => void } {
  const value = signal<TopicState<T> | undefined>(undefined);
  return { value, dispose: source.subscribe(topic, (state) => { value.value = state; }) };
}
