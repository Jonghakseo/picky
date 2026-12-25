/**
 * What a card remembers of its Pickle after it closed. Every display has a page of its own, so client-core keeps it for all of them
 * (the `cards` topic); here it shows at once.
 */
import { signal, type Signal } from "@preact/signals";
import type { CardMemory } from "../../../client-core/src/page/protocol";
import type { PageSource } from "../page/source";

export interface Memory {
  planOpen: Signal<boolean>;
  laterAt: Signal<string | undefined>;
  askedAgain: Signal<ReadonlySet<string>>;
  /** client-core has a message of a composer on its way, of this display or another. */
  sending: Signal<boolean>;
  keep(change: Omit<CardMemory, "sending">): void;
}

interface Held extends Memory { apply(kept: CardMemory): void }
interface Desk { memories: Map<string, Held>; latest?: Record<string, CardMemory> }
const desks = new WeakMap<PageSource, Desk>();

export function memoryOf(source: PageSource, sessionId: string): Memory {
  const desk = desks.get(source) ?? followed(source);
  const known = desk.memories.get(sessionId) ?? held(source, sessionId, desk);
  desk.memories.set(sessionId, known);
  return known;
}

function followed(source: PageSource): Desk {
  const desk: Desk = { memories: new Map() };
  desks.set(source, desk);
  source.subscribe("cards", (state) => {
    desk.latest = state;
    for (const [id, memory] of desk.memories) memory.apply(state[id] ?? {});
  });
  return desk;
}

function held(source: PageSource, sessionId: string, desk: Desk): Held {
  const [planOpen, laterAt, askedAgain, sending] = [signal(false), signal<string | undefined>(undefined), signal<ReadonlySet<string>>(new Set()), signal(false)];
  let unanswered = 0;
  const show = (kept: CardMemory): void => {
    if (kept.planOpen !== undefined) planOpen.value = kept.planOpen;
    if (kept.laterAt !== undefined) laterAt.value = kept.laterAt;
    if (kept.askedAgain !== undefined && kept.askedAgain.join("\n") !== [...askedAgain.peek()].join("\n")) askedAgain.value = new Set(kept.askedAgain);
  };
  const memory: Held = {
    planOpen, laterAt, askedAgain, sending,
    // What this page changed itself is newer than what comes meanwhile.
    apply: (kept) => { sending.value = kept.sending === true; if (unanswered === 0) show(kept); },
    keep: (change) => {
      show(change);
      unanswered += 1;
      void source.command("ui.keepCard", { sessionId, ...change }).finally(() => {
        unanswered -= 1;
        if (desk.latest) memory.apply(desk.latest[sessionId] ?? {});
      });
    },
  };
  memory.apply(desk.latest?.[sessionId] ?? {});
  return memory;
}
