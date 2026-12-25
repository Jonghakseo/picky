/** What was captured for the newest requests, for what their answers draw: the words, the displays, and the colors of the screenshots. */
import type { PickyContextPacket } from "@src/protocol";
import type { ColorGrid } from "../interaction/annotation-palette";
import type { CapturedScreen } from "./ports";

/** A request can be answered while others are already on their way. */
const MAX_CONTEXTS = 8;

export interface SentScreen {
  readonly displayID: string;
  readonly colors?: ColorGrid;
  readonly hasPointer: boolean;
}

export interface SentContext {
  readonly packet: PickyContextPacket;
  /** By the screenshot's id and by its screen's. */
  readonly screens: ReadonlyMap<string, SentScreen>;
}

export class SentContexts {
  private readonly held = new Map<string, SentContext>();

  /** `screens[i]` is the source of `packet.screenshots[i]`. */
  add(packet: PickyContextPacket, screens: readonly CapturedScreen[]): void {
    const named = packet.screenshots.flatMap(({ id, screenId, isCursorScreen }, index) => {
      const { displayID, colors } = screens[index];
      const screen: SentScreen = { displayID, hasPointer: isCursorScreen === true, ...(colors ? { colors } : {}) };
      return [[id, screen] as const, ...(screenId === undefined ? [] : [[screenId, screen] as const])];
    });
    this.held.set(packet.id, { packet, screens: new Map(named) });
    if (this.held.size > MAX_CONTEXTS) this.held.delete(this.held.keys().next().value!);
  }

  /** The same context, sent with something added. */
  changed(packet: PickyContextPacket): void {
    const held = this.held.get(packet.id);
    if (held) this.held.set(packet.id, { ...held, packet });
  }

  get(contextID: string | undefined): SentContext | undefined {
    return contextID === undefined ? undefined : this.held.get(contextID);
  }

  /** The screen a drawing names; without a name the one the pointer was on. */
  screen(contextID: string | undefined, screenID?: string): SentScreen | undefined {
    const screens = this.get(contextID)?.screens;
    if (!screens) return undefined;
    const all = [...screens.values()];
    return (screenID === undefined ? undefined : screens.get(screenID)) ?? all.find(({ hasPointer }) => hasPointer) ?? all[0];
  }
}
