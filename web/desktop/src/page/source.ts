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
}

const RECONNECT_MS = [250, 500, 1_000, 2_000, 5_000] as const;

export function socketSource(url: string): PageSource {
  const client = new PageClient();
  const linked = signal(false);
  let failures = 0;
  const open = (): void => {
    const socket = new WebSocket(url);
    socket.addEventListener("open", () => {
      failures = 0;
      client.opened((text) => socket.send(text));
      linked.value = true;
    });
    socket.addEventListener("message", (event) => client.receive(String(event.data)));
    socket.addEventListener("close", () => {
      client.closed();
      linked.value = false;
      setTimeout(open, RECONNECT_MS[Math.min(failures, RECONNECT_MS.length - 1)]);
      failures += 1;
    });
  };
  open();
  return {
    linked,
    subscribe: (topic, listener) => client.subscribe(topic, listener),
    command: (name, args, abort) => client.command(name, args, abort),
  };
}

/** Topic states by name, as client-core sent them. */
export type Recording = Partial<Record<Topic, unknown>>;

export class RecordedSource implements PageSource {
  readonly linked = signal(true);
  /** Every command the page sent, for tests. */
  readonly sent: Array<{ name: CommandName; args: unknown }> = [];
  /** What a test wants a command to come to; undefined leaves the refusal below. */
  answer?: (name: CommandName, args: unknown) => CommandOutcome | undefined;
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
