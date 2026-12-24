import type { CoreToPage, Topic } from "../page/protocol";
import { diffStates } from "./diff";

export type TopicMessage = Extract<CoreToPage, { type: "snapshot" | "patch" }>;
export type TopicSink = (message: TopicMessage) => void;

interface HeldTopic {
  state: unknown;
  revision: number;
  sinks: Set<TopicSink>;
}

/** One frame at 60 Hz: a burst of Host frames becomes one patch. */
const FLUSH_DELAY_MS = 16;

/**
 * Keeps the last state each subscribed topic showed and sends what changed. State is read only for topics somebody watches, and
 * at most once per flush, so a Pickle that streams costs nothing while its card is closed.
 */
export class TopicHub {
  private readonly topics = new Map<Topic, HeldTopic>();
  private readonly dirty = new Set<Topic>();
  /** Shared by all topics: it only has to grow, and it needs no memory of a topic nobody watches. */
  private revision = 0;
  private timer?: NodeJS.Timeout;

  /** `onWatched`: somebody looks at a topic nobody looked at before. `onLeft`: the last one stopped looking. */
  constructor(private readonly read: (topic: Topic) => unknown, private readonly onWatched: (topic: Topic) => void = () => {}, private readonly onLeft: (topic: Topic) => void = () => {}) {}

  isWatched(topic: Topic): boolean {
    return this.topics.has(topic);
  }

  subscribe(topic: Topic, sink: TopicSink): void {
    let held = this.topics.get(topic);
    if (held) {
      // This one gets the snapshot only: it asked again because it missed changes.
      held.sinks.delete(sink);
      // The others get the change as a patch first, so that every page is at the revision of the new snapshot.
      this.flush();
    } else {
      held = { state: this.read(topic), revision: ++this.revision, sinks: new Set() };
      this.topics.set(topic, held);
    }
    const isFirst = held.sinks.size === 0;
    held.sinks.add(sink);
    sink({ type: "snapshot", topic, revision: held.revision, state: held.state });
    if (isFirst) this.onWatched(topic);
  }

  unsubscribe(topic: Topic, sink: TopicSink): void {
    const held = this.topics.get(topic);
    if (!held?.sinks.delete(sink) || held.sinks.size > 0) return;
    this.topics.delete(topic);
    this.dirty.delete(topic);
    this.onLeft(topic);
  }

  isWatched(topic: Topic): boolean {
    return this.topics.has(topic);
  }

  touch(topic: Topic): void {
    if (!this.topics.has(topic)) return;
    this.dirty.add(topic);
    this.timer ??= setTimeout(() => this.flush(), FLUSH_DELAY_MS);
  }

  /** Every topic of a family: `session/`, `overlay/`. */
  touchAll(family: `${string}/`): void {
    for (const topic of this.topics.keys()) if (topic.startsWith(family)) this.touch(topic);
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const topics = [...this.dirty];
    this.dirty.clear();
    for (const topic of topics) {
      const held = this.topics.get(topic);
      if (!held) continue;
      const next = this.read(topic);
      const ops = diffStates(held.state, next);
      held.state = next;
      if (ops.length === 0) continue;
      const baseRevision = held.revision;
      held.revision = ++this.revision;
      for (const sink of [...held.sinks]) sink({ type: "patch", topic, baseRevision, revision: held.revision, ops });
    }
  }

  stop(): void {
    clearTimeout(this.timer);
    this.topics.clear();
    this.dirty.clear();
  }
}
