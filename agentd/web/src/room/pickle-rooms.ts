/**
 * The room list as the Picky room's Pickle cards read it. The shell provides the store's own `rooms` signal, so a
 * card follows its Pickle's status without the conversation knowing about the store (`./contract.ts` stays the
 * seam). Without a provider (the gallery, fixtures) cards fall back to the one-line record.
 */
import { createContext } from "preact";
import type { ReadonlySignal } from "@preact/signals";
import type { RemoteRoom } from "../../../src/remote/protocol";

export type PickleRooms = ReadonlySignal<readonly RemoteRoom[]>;

export const PickleRoomsContext = createContext<PickleRooms | undefined>(undefined);
