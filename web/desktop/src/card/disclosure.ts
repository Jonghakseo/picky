/** What of a Pickle's card the user folded or opened, while the page lives (Picky/Sessions/PickySessionDisclosureState.swift). */
import type { RoomDisclosure } from "@ui/room/contract";

interface Held { isOpen: boolean; /** The work was over when the user chose. */ wasOver: boolean }
const held = new Map<string, Held>();

export function disclosureOf(sessionId: string): RoomDisclosure {
  const key = (part: string): string => `${sessionId}\n${part}`;
  return {
    // Work that ended folds its list once, also while no card was open; one opened after that stays.
    isOpen: (part, isOver) => { const choice = held.get(key(part)); return choice !== undefined && choice.isOpen && (choice.wasOver || !isOver); },
    set: (part, isOpen, isOver) => void held.set(key(part), { isOpen, wasOver: isOver }),
  };
}
