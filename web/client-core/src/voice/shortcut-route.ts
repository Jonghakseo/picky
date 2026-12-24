/**
 * `PickyVoiceShortcutRoutePolicy`: where a press of the talk key goes while a virtual meeting runs. Push to talk: into the meeting, and Picky
 * only falls silent. Hands-free: to Picky, and the meeting stops listening meanwhile. The release goes where its press went.
 */
export type RunningConversation = "none" | "pushToTalk" | "handsFree";

export type RouteEffect =
  | { readonly type: "main" }
  | { readonly type: "stopMainSpeech" }
  | { readonly type: "meetingKey"; readonly isDown: boolean }
  | { readonly type: "holdMeetingListening"; readonly isHeld: boolean };

/** Where the press that is still down went; `undefined` when the key is up. */
export type PressRoute = "main" | "meeting" | "mainWhileMeetingWaits" | undefined;

export interface RouteTransition {
  readonly route: PressRoute;
  readonly effects: readonly RouteEffect[];
}

const MAIN: RouteEffect = { type: "main" };

export function routePress(route: PressRoute, conversation: RunningConversation): RouteTransition {
  // A bounced press keeps the first one's way.
  if (route !== undefined) return { route, effects: route === "meeting" ? [] : [MAIN] };
  if (conversation === "pushToTalk") return { route: "meeting", effects: [{ type: "stopMainSpeech" }, { type: "meetingKey", isDown: true }] };
  if (conversation === "handsFree") return { route: "mainWhileMeetingWaits", effects: [{ type: "holdMeetingListening", isHeld: true }, MAIN] };
  return { route: "main", effects: [MAIN] };
}

export function routeRelease(route: PressRoute): RouteTransition {
  if (route === "meeting") return { route: undefined, effects: [{ type: "meetingKey", isDown: false }] };
  return { route: undefined, effects: route === "mainWhileMeetingWaits" ? [MAIN, { type: "holdMeetingListening", isHeld: false }] : [MAIN] };
}

/** The key was lost track of. Only the meeting's side is let go. */
export function routeReset(route: PressRoute): RouteTransition {
  if (route === "meeting") return { route: undefined, effects: [{ type: "meetingKey", isDown: false }] };
  return { route: undefined, effects: route === "mainWhileMeetingWaits" ? [{ type: "holdMeetingListening", isHeld: false }] : [] };
}
