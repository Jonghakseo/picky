import type { FirstOf } from "../page/protocol";
import { jsonBytes } from "./budget";

/** What the topic of a long list carries: as many of its first items as fit, never a cut one. */
export interface FirstShare {
  bytes: number;
  count: number;
}

interface Held<T> {
  item: T;
  json: string;
}

/**
 * A list the Host sends whole each time, best items first. An item that did not change keeps its identity, so a patch carries only
 * what did, and a change past the topic's part is told by `moreVersion`.
 */
export class HostList<T extends { id: string }> {
  private held = new Map<string, Held<T>>();
  private items: readonly T[] = [];
  private version = 0;

  constructor(private readonly share: FirstShare) {}

  get all(): readonly T[] {
    return this.items;
  }

  get(id: string): T | undefined {
    return this.held.get(id)?.item;
  }

  replace(items: readonly T[]): void {
    const before = this.rest();
    this.held = new Map(items.map((item) => {
      const json = JSON.stringify(item);
      const known = this.held.get(item.id);
      return [item.id, known?.json === json ? known : { item, json }];
    }));
    this.items = items.map(({ id }) => this.held.get(id)!.item);
    const after = this.rest();
    if (before.length !== after.length || before.some((item, index) => item !== after[index])) this.version += 1;
  }

  /** From item `from` on. */
  page(from = 0): FirstOf<T> {
    const taken: T[] = [];
    let bytes = 0;
    for (const item of this.items.slice(from, from + this.share.count)) {
      bytes += jsonBytes(item);
      // One that is larger than the whole share still goes, alone: a reader has to get past it.
      if (taken.length > 0 && bytes > this.share.bytes) break;
      taken.push(item);
    }
    return { items: taken, more: Math.max(this.items.length - from - taken.length, 0), moreVersion: this.version };
  }

  private rest(): readonly T[] {
    return this.items.slice(this.page().items.length);
  }
}
