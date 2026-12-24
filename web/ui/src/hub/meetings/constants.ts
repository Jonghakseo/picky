/** Numbers of the Meetings page that Swift writes inside a view. The rest are tokens (`hubTokens.meeting*`). Each names its source. */

/** `present(width:)` of each dialog (PickyHubMeetingsPage.swift, PickyHubVirtualMeetingFlow.swift). */
export const MEETING_DIALOG_WIDTH = { editor: 440, handOff: 400, confirm: 390, virtual: 520, deletePersona: 420 } as const;
/** `Task.sleep` in `runSearch` (PickyHubMeetingsPage.swift). */
export const SEARCH_PAUSE_MS = 300;
/** `didCopyLink` (PickyHubMeetingDetail.swift, PickyHubMeetingTranscript.swift). */
export const COPIED_MS = 1_500;
/** How often the banner of a recording and the planned panel read the clock (`TimelineView(.periodic)` in PickyHubMeetingDetail.swift). */
export const TICK_MS = { recording: 1_000, planned: 20_000 } as const;
/** `proxy.scrollTo` in PickyHubMeetingTranscript.swift. */
export const SCROLL_TO_LINE_MS = 200;
/** `accessibilityAdjustableAction` of the scrubber. */
export const SCRUB_STEP_MS = 10_000;
/** `prefix(500)` in PickyHubMeetingLocationEditor; the Host takes no more. */
export const LOCATION_LIMIT = 500;
/** PickyMeetingPersonaLimits; `MEETING_PERSONA_*_MAX_CHARS` on the Host. */
export const PERSONA_LIMIT = { name: 60, description: 2_000, feedback: 1_000 } as const;
