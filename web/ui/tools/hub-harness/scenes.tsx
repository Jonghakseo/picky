/** Pages and parts with fixtures of their own. A package that adds a Hub page adds its scenes here. */
import type { JSX } from "preact";
import type { HubPageRegistry } from "../../src/hub/shell/registry";

export const pageScenes: HubPageRegistry = {};
export const partScenes: Record<string, () => JSX.Element> = {};
