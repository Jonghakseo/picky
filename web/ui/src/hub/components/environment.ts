/** What the Hub's window tells the components inside it. */
import { createContext } from "preact";
import { useContext } from "preact/hooks";
import { createModalHost, type ModalHost } from "../model/modal-host";

export interface HubEnvironment {
  fontScale: number;
  /** Width of the main column (`pickyHubContentWidth`). */
  contentWidth: number;
  /** The user's name for the main agent. Copy about the app itself stays "Picky". */
  mainAgentName: string;
  modals: ModalHost;
}

export const HubContext = createContext<HubEnvironment>({ fontScale: 1, contentWidth: 780, mainAgentName: "Picky", modals: createModalHost() });
export const useHub = (): HubEnvironment => useContext(HubContext);

export const classes = (...names: (string | false | undefined)[]): string => names.filter(Boolean).join(" ");

/** Preact 11 adds no unit to a number in a style. */
export const px = (points: number): string => `${points}px`;
