/**
 * A Host with meetings, for the Meetings page: the values of the Mac's gallery (PickyMeetingHubRenderGalleryTests.swift), placed from
 * now. Empty as in the gallery of the whole Hub unless the address has `meetings`.
 */
import { signal } from "@preact/signals";
import type { ImportFile, MeetingAction, MeetingDetail, MeetingEvent, MeetingMaterial, MeetingPersona, MeetingsActions, MeetingsData, MeetingSegment, MeetingSummary, PlaybackPort, PlaybackState } from "../../src/hub/meetings/types";
import { recorded } from "./fixture";

const HOUR = 3_600_000;
const NOW = Date.now();
const iso = (time: number): string => new Date(time).toISOString();
const noon = (day: number, hour = 12, minute = 0): number => new Date(new Date(NOW).getFullYear(), new Date(NOW).getMonth(), new Date(NOW).getDate() + day, hour, minute).getTime();

const COUNTS = { total: 0, open: 0, handing: 0, running: 0, done: 0 };
export const summary = (id: string, title: string, start: number, part: Partial<MeetingSummary> = {}): MeetingSummary => ({
  id, title, source: "recorded", status: "ready", attendees: [], interrupted: false, actionCounts: COUNTS, notesUnread: false, hasNotes: false, autoRecord: false, liveCandidates: [], bytes: 0,
  startedAt: iso(start), createdAt: iso(start), updatedAt: iso(start), ...part,
});
const event = (title: string, start: number, minutes: number, part: Partial<MeetingEvent> = {}): MeetingEvent => ({ title, start: iso(start), end: iso(start + minutes * 60_000), attendees: [{ name: "Maya", email: "maya@example.com" }, { name: "Harsha" }], origin: "google", ref: `google:${title}`, ...part });
const planned = (id: string, title: string, start: number, part: Partial<MeetingSummary> = {}): MeetingSummary => {
  const { startedAt: _, ...rest } = summary(id, title, NOW, { source: "planned", status: "planned", event: event(title, start, 60), attendees: event(title, start, 60).attendees, ...part });
  return rest;
};
const talk = (id: string, title: string, start: number, personaName: string, part: Partial<MeetingSummary> = {}): MeetingSummary => summary(id, title, start, { source: "virtual", virtual: { personaName, mode: "handsFree" }, visibleRunId: `${id}-run`, transcriber: "virtual", ...part });

const PRICE = noon(-1, 9);
const LENGTH = 4_085_000;
const price = summary("price", "\uac00\uaca9 \uc815\ucc45 \ud68c\uc758", PRICE, {
  endedAt: iso(PRICE + LENGTH), durationMs: LENGTH, event: event("\uac00\uaca9 \uc815\ucc45 \ud68c\uc758", PRICE + 5 * 60_000, 75, { location: "3F" }), attendees: [{ name: "me@example.com", email: "me@example.com", self: true }, { name: "Maya", email: "maya@example.com" }, { name: "Harsha" }], location: "3F",
  speakerCount: 3, speakerCountFromAttendees: true, visibleRunId: "run-1", transcriber: "groq:whisper-large-v3-turbo", bytes: 34_603_008, actionCounts: { total: 8, open: 5, handing: 1, running: 1, done: 1 }, notesUnread: true, hasNotes: true,
});

const LINES: [number, number, string][] = [
  [4_000, 1, "Hello, let's start with the price of the yearly plan."], [252_000, 2, "I'll mail the price list this afternoon."],
  [790_000, 3, "How about a 20% discount? Last quarter it was 15%, but a competitor went down to 18%, so I think we have to match it. Only for yearly payment, and monthly stays as it is."],
  [1_920_000, 1, "The document is at https://example.com/pricing/2026/annual-plan/discount-policy/final-review-draft-v3 now."], [3_593_000, 2, "That is it for the price. On to the release."],
  [3_604_000, 3, "The release is in the first week of December."], [3_715_000, 1, "Then we go with plan B for onboarding."], [3_900_000, 2, "thank you thank you"], [4_070_000, 1, "Thanks, that's all for today."],
];
const lines: MeetingSegment[] = LINES.map(([startMs, voice, text], index) => ({ startMs, endMs: Math.min(LENGTH, startMs + 9_000), voice, text, ...(index === 7 ? { suspect: true } : {}) }));

const action = (number: number, title: string, part: Partial<MeetingAction> = {}): MeetingAction => ({ meetingId: "price", number, title, owner: "me", status: "open", updatedAt: iso(PRICE), ...part });
const ACTIONS = [
  action(1, "Find the refunds in the failed payment log", { evidenceMs: 190_000, quote: "a competitor went down to 18%" }), action(2, "Mail the price list", { owner: "other", ownerName: "Maya", evidenceMs: 252_000, quote: "I'll mail the price list this afternoon." }),
  action(3, "Check the yearly discount with finance", { owner: "unknown", evidenceMs: 3_715_000 }), action(4, "Draft the monthly payment terms", { status: "handing", evidenceMs: 700_000 }), action(5, "Update the refund policy", { status: "running", pickleSessionId: "s-5" }),
  action(6, "Make the price list PDF", { status: "done", pickleSessionId: "s-gone" }), action(7, "Look over the invoice form", { reason: "Working folder does not exist: /Users/me/work/billing" }), action(8, "Draft the customer's schedule mail", { owner: "other", reason: "The Pickle was deleted." }),
];
export const material = (id: string, part: Partial<MeetingMaterial> = {}): MeetingMaterial => ({ id, origin: "memo", url: "https://www.notion.so/team/pricing", title: "Pricing interviews Q3", state: "read", text: "- Eight of ten put integrations before price", textBy: "picky", readAt: iso(noon(0, 0, 5)), createdAt: iso(NOW), updatedAt: iso(NOW), ...part });

const DETAILS: Record<string, Partial<MeetingDetail>> = {
  price: {
    audio: [{ role: "system", path: "/m/price/system.m4a", bytes: 1 }, { role: "mic", path: "/m/price/mic.m4a", bytes: 1 }], actions: ACTIONS, context: "## People\n- Maya: PM\n- **Altos**: customer", memo: "- 04:12 Check the **VAT** line\n- [ ] Get the refund draft\n- [x] Share the price list",
    notes: { summary: "We settled the yearly discount and the release.\n\n- **20%** off for yearly payment only\n- Release in the first week of December\n\n| Plan | Discount |\n| --- | --- |\n| Yearly | 20% |", decisions: ["Onboarding goes with plan B"], runId: "run-1", createdAt: iso(PRICE + LENGTH) },
    runs: [{ id: "run-0", meetingId: "price", transcriber: "apple", state: "done", createdAt: iso(PRICE + LENGTH), finishedAt: iso(PRICE + LENGTH) }, { id: "run-1", meetingId: "price", transcriber: "groq:whisper-large-v3-turbo", state: "done", createdAt: iso(PRICE + LENGTH + HOUR), finishedAt: iso(PRICE + LENGTH + HOUR), voiceNames: [{ voice: 1, me: true }] }],
    materials: [material("m1"), material("m2", { origin: "added", url: "https://docs.google.com/document/d/1Qx/edit", title: "docs.google.com/document/d/1Qx/edit", state: "failed", failure: "noAccess" }), material("m3", { origin: "context", url: "https://orbit.slack.com/archives/C1", title: "orbit.slack.com/archives/C1", state: "reading" })],
  },
  talk: {
    audio: [{ role: "mic", path: "/m/talk/mic.m4a", bytes: 1 }], persona: { id: "devil", description: "Takes the other side and asks for evidence.", opens: "persona", feedback: "" },
    notes: { summary: "We tested the 20% price rise.", decisions: [], feedback: "- **Held**: integrations come first", runId: "talk-run", createdAt: iso(NOW) },
    runs: [{ id: "talk-run", meetingId: "talk", transcriber: "virtual", state: "done", createdAt: iso(NOW), voiceNames: [{ voice: 1, name: "Devil's Advocate" }] }],
  },
};

const persona = (id: string, name: string, description: string): MeetingPersona => ({ id, name, description, opens: "persona", feedback: "", createdAt: iso(0), updatedAt: iso(0) });
export const PERSONAS = [persona("partner", "Thinking Partner", "Sums up what it hears."), persona("devil", "Devil's Advocate", "Takes the other side and asks for evidence."), persona("interviewer", "Interviewer", "Asks from your materials and follows up.")];

const isFull = new URLSearchParams(location.search).has("meetings");
export const meetings = signal<MeetingsData>({
  meetings: isFull ? [
    planned("review", "Design review", NOW + 20 * HOUR, { autoRecord: true, briefingItemId: "mail-1" }), planned("soon", "Weekly sync", NOW + 5 * 60_000, { event: event("Weekly sync", NOW + 5 * 60_000, 30, { seriesRef: "google:weekly" }) }),
    summary("live", "Stand-up", NOW - 1_421_000, { status: "recording" }), talk("talk", "Can we raise the price by 20%?", noon(0, 0, 1), "Devil's Advocate", { endedAt: iso(noon(0, 0, 19)), durationMs: 1_085_000, bytes: 9_856_000 }), price,
    summary("failed", "Customer call", noon(-1, 8), { source: "imported", status: "failed", failure: "The primary is not reachable", durationMs: 1_800_000 }), summary("old", "Kick-off", noon(-60), { durationMs: 2_520_000 }),
  ] : [],
  settings: { transcriber: "groq:whisper-large-v3-turbo", calendarSync: true, briefings: true, briefingAuto: false, briefingLeadMinutes: 10, briefingInstructions: "", detectCalls: true, liveCandidates: true },
  personas: PERSONAS, briefingPosts: { "mail-1": "scheduled" }, folders: { pinned: ["/Users/me/work/shop", "/Users/me/work/site"], frequent: ["/Users/me/work/api"], recent: ["/Users/me/notes", "/Users/me/work/shop"] }, remembered: { mode: "pushToTalk" }, hasHandsFree: true,
});
const change = (part: Partial<MeetingsData>): void => { meetings.value = { ...meetings.value, ...part }; };
export const changeMeetings = change;
const detailOf = (one: MeetingSummary): MeetingDetail => ({ ...one, audio: [], folder: "", actions: [], runs: [], materials: [], ...DETAILS[one.id] });
/** Changes a meeting, in the list and in full. */
export function changeMeeting(id: string, part: Partial<MeetingSummary>, full: Partial<MeetingDetail> = {}): void {
  DETAILS[id] = { ...DETAILS[id], ...full };
  const list = meetings.value.meetings!.map((one) => (one.id === id ? { ...one, ...part } : one));
  const now = list.find((one) => one.id === id)!;
  change({ meetings: list, ...(meetings.value.detail?.id === id ? { detail: detailOf(now) } : {}) });
}

/** What the next command answers: a refusal, or a wait until `release`. */
export const host: { refusal?: string; isHolding: boolean; release: () => void; files: string[]; /** Folders that were deleted. */ gone: string[]; calendar: "listed" | "notConnected" | "failed"; /** The lines of every transcript, in place of its own. */ lines?: MeetingSegment[] } = { isHolding: false, release: () => undefined, files: [], gone: [], calendar: "listed" };
async function answer(run?: () => void): Promise<void> {
  if (host.isHolding) await new Promise<void>((resolve) => { host.release = resolve; });
  if (host.refusal) throw { code: host.refusal, message: "raw words of the Host" };
  run?.();
}
const full = (id: string): MeetingDetail => detailOf(meetings.value.meetings!.find((one) => one.id === id)!);
const materialsOf = (id: string, next: (materials: MeetingMaterial[]) => MeetingMaterial[]) => () => changeMeeting(id, {}, { materials: next(full(id).materials) });
const actionsOf = (id: string, next: (actions: MeetingAction[]) => MeetingAction[]) => () => changeMeeting(id, {}, { actions: next(full(id).actions) });
let added = 0;
const begin = (one: MeetingSummary): { meetingId: string } => {
  change({ meetings: [...meetings.value.meetings!, one] });
  return { meetingId: one.id };
};

export const meetingsActions = recorded<MeetingsActions>({
  select: (id) => {
    const found = meetings.value.meetings?.find((one) => one.id === id);
    const { detail: _, ...rest } = meetings.value;
    meetings.value = found ? { ...rest, detail: detailOf(found) } : rest;
  },
  markNotesRead: (id) => changeMeeting(id, { notesUnread: false }), conversationNotesSeen: () => undefined,
  search: async (query) => { await answer(); return lines.filter(({ text }) => text.toLowerCase().includes(query.toLowerCase())).map((segment) => ({ meetingId: "price", meetingTitle: price.title, runId: "run-0", segment })); },
  transcript: async (id) => { await answer(); return host.lines ?? (id === "price" ? lines : id === "talk" ? [{ startMs: 2_000, endMs: 9_000, voice: 1, text: "What is your evidence?" }, { startMs: 11_000, endMs: 19_000, speaker: "me", text: "Eight of ten put integrations first." }] : []); },
  calendarEvents: async (from) => {
    if (host.calendar === "failed") throw { code: "timedOut" };
    if (host.calendar === "notConnected") return { state: "notConnected", events: [] };
    const at = (hour: number): string => iso(Date.parse(from) + hour * HOUR);
    const make = (title: string, start: number, end: number) => ({ ref: `google:${title}`, title, start: at(start), end: at(end), allDay: false, status: "confirmed" as const, attendees: [{ name: "Maya" }] });
    return { state: "listed", events: new Date(from).getHours() === 0 ? [make("Lunch", 12, 13), make("Price talk", 9, 10), make("Stand-up", 8, 8.5)] : [] };
  },
  changeSettings: (part) => change({ settings: { ...meetings.value.settings!, ...part } }),
  chooseFiles: async () => host.files, droppedPaths: (files) => files.map(({ name }) => `/tmp/${name}`),
  inspectFile: async (path): Promise<ImportFile> => ({ path, name: path.split("/").at(-1)!, bytes: 42_000_000, ...(path.endsWith(".txt") ? {} : { durationMs: 2_640_000, recordedAt: iso(NOW + 6 * 60_000) }) }),
  importFile: async (path) => { await answer(); if (path.includes("again")) return { meetingId: "price", isDuplicate: true }; added += 1; return { ...begin(summary(`import-${added}`, path.split("/").at(-1)!, NOW, { source: "imported", status: "transcribing" })), isDuplicate: false }; },
  edit: (id, { startedAt, ...part }) => answer(() => changeMeeting(id, { ...part, ...(startedAt ? { startedAt } : {}) })),
  retranscribe: (id) => answer(() => changeMeeting(id, { status: "transcribing" })), useTranscript: (id, runId) => answer(() => changeMeeting(id, { visibleRunId: runId })), summarize: (id) => answer(() => changeMeeting(id, { status: "summarizing" })),
  summarizeScheduled: async (id) => { changeMeeting(id, { status: "summarizing" }); return "summarizing"; },
  nameVoice: (id, { runId, voice, name, isMe }) => answer(() => changeMeeting(id, {}, { runs: full(id).runs.map((run) => (run.id === runId ? { ...run, voiceNames: [...(run.voiceNames ?? []).filter((one) => one.voice !== voice), ...(isMe ? [{ voice, me: true as const }] : name ? [{ voice, name }] : [])] } : run)) })),
  setContext: (id, context) => answer(() => changeMeeting(id, {}, { context })), setMemo: (id, memo) => answer(() => changeMeeting(id, {}, { memo })),
  addMaterial: (id, content) => answer(materialsOf(id, (all) => [...all, material(`m${all.length + 1}`, { origin: "added", ...(content.startsWith("http") ? { url: content, title: content, state: "reading" } : { url: undefined, title: content, text: content, textBy: "user" }) } as Partial<MeetingMaterial>)])),
  removeMaterial: (id, materialId) => answer(materialsOf(id, (all) => all.filter((one) => one.id !== materialId))), rereadMaterial: (id, materialId) => answer(materialsOf(id, (all) => all.map((one) => (one.id === materialId ? { ...one, state: "reading" } : one)))),
  setMaterialText: (id, materialId, text) => answer(materialsOf(id, (all) => all.map((one) => (one.id === materialId ? { ...one, state: "read", text, textBy: "user", readAt: iso(NOW) } : one)))),
  setActionDone: (id, number, isDone) => answer(actionsOf(id, (all) => all.map((one) => (one.number === number ? { ...one, status: isDone ? "done" : "open" } : one)))), removeAction: (id, number) => answer(actionsOf(id, (all) => all.filter((one) => one.number !== number))),
  handOff: (id, numbers) => answer(actionsOf(id, (all) => all.map((one) => (numbers.includes(one.number) ? { ...one, status: "handing" } : one)))),
  linkEvent: (id, linked) => answer(() => changeMeeting(id, { event: linked })), unlinkEvent: (id) => answer(() => changeMeeting(id, { event: undefined } as unknown as Partial<MeetingSummary>)),
  startRecording: (id) => answer(() => changeMeeting(id, { status: "recording", startedAt: iso(Date.now()) })), setAutoRecord: (id, autoRecord) => answer(() => changeMeeting(id, { autoRecord })), prepareBriefing: (id) => answer(() => changeMeeting(id, { briefingWriting: { since: iso(NOW) } })),
  delete: (id) => answer(() => change({ meetings: meetings.value.meetings!.filter((one) => one.id !== id) })), deleteAudio: (id) => answer(() => changeMeeting(id, { bytes: 0 }, { audio: [] })), excludeSeries: () => answer(),
  startVirtual: async ({ title }) => { await answer(); return begin(talk("new-talk", title, Date.now(), "Picky", { status: "recording" })); }, continueVirtual: (id) => answer(() => changeMeeting(id, { status: "recording" })),
  savePersona: (input, id) => answer(() => { const { personas } = meetings.value; const next = { ...persona(id ?? `p${personas.length}`, input.name, input.description), ...input } as MeetingPersona; change({ personas: id ? personas.map((one) => (one.id === id ? next : one)) : [...personas, next] }); }),
  deletePersona: (id) => answer(() => change({ personas: meetings.value.personas.filter((one) => one.id !== id) })), remember: (remembered) => change({ remembered }), ask: () => answer(),
  openMeetingCard: () => undefined, openPickle: () => undefined, canOpenPickle: (session) => session !== "s-gone", copyText: () => undefined, openLink: () => undefined, chooseFolder: async () => "/Users/me/elsewhere",
  folders: { exist: async (folders) => { if (host.isHolding) await answer(); return Object.fromEntries(folders.map((folder) => [folder, !host.gone.includes(folder)])); }, pin: (folder) => change({ folders: { ...meetings.value.folders!, pinned: [...meetings.value.folders!.pinned, folder] } }), unpin: (folder) => change({ folders: { ...meetings.value.folders!, pinned: meetings.value.folders!.pinned.filter((one) => one !== folder) } }), reorder: (pinned) => change({ folders: { ...meetings.value.folders!, pinned } }), removeRecent: () => undefined, forgetFrequent: () => undefined },
});

const player = signal<PlaybackState>({ isReady: false, isPlaying: false, positionMs: 0, durationMs: 0 });
const tick = (part: Partial<PlaybackState>): void => { player.value = { ...player.peek(), ...part }; };
/** Makes no sound: what the page asks for shows at once. */
export const playback: PlaybackPort = {
  state: player,
  ...recorded<Omit<PlaybackPort, "state">>({ load: (paths) => tick({ isReady: paths.length > 0, isPlaying: false, positionMs: 0, durationMs: paths.length > 0 ? LENGTH : 0 }), play: () => tick({ isPlaying: true }), pause: () => tick({ isPlaying: false }), seek: (positionMs) => tick({ positionMs }), stop: () => tick({ isReady: false, isPlaying: false, positionMs: 0, durationMs: 0 }) }, "player."),
};
export { player };
