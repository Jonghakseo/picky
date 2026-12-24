/**
 * Runtime constants of the remote wire contract, kept free of zod so the PWA
 * can import them without bundling the daemon protocol schemas. Browser code
 * imports values from here and only types (`import type`) from `protocol.ts`.
 */
export const REMOTE_PROTOCOL_VERSION = 1;

/**
 * The query parameter of `/api/ws` that carries what a page sends first on a new socket, as a JSON array: its `hello`,
 * then `room.open` for each room it has open. A gateway that reads it answers them as it accepts the socket and says so
 * with `welcome.opened`, which saves the round trip after the socket opens (about 300 ms through a tunnel whose edge is
 * far away). A page told nothing sends them on the socket, as an older gateway expects.
 */
export const REMOTE_OPENING_PARAM = "open";

/**
 * The longest socket address a page builds with an opening; a room that does not fit is opened on the socket. Well under
 * the 16 KB that a tunnel's edge and Node's HTTP parser take for a request line with its headers.
 */
export const REMOTE_OPENING_MAX_URL_CHARS = 8_000;

/**
 * Sections of a session the phone is told are unavailable (`session.snapshot.omittedFields`); its reducer treats them as
 * empty. The gateway never sends them (`gateway/remote-projection.ts`), and the phone restores its saved rooms the same way.
 */
export const REMOTE_OMITTED_FIELDS = ["logs"] as const;

/** Room id of the main agent conversation ("Picky" room). Session ids never equal it. */
export const MAIN_ROOM_ID = "main";

/**
 * How often the phone pings its socket (`{ type: "ping" }`). The phone also expects an answer to each
 * ping (web/phone/src/app/gateway-transport.ts), so a socket that died without closing is replaced.
 */
export const REMOTE_PING_INTERVAL_MS = 25_000;

/**
 * The gateway drops a phone it has heard nothing from for this long, and stops counting it as looking
 * at a room before that (push suppression, marking rooms read). Two missed pings plus slack: a page in
 * the background can have its timers held back to about once a minute.
 */
export const REMOTE_CLIENT_IDLE_TIMEOUT_MS = 2 * REMOTE_PING_INTERVAL_MS + 20_000;

/**
 * One notice per room per this long: the gateway's pushes (`PUSH_THROTTLE_MS`) and the phone's in-app notice that another
 * room started waiting for an answer, so the two never tell the same news at different rates.
 */
export const REMOTE_ROOM_NOTICE_THROTTLE_MS = 10_000;

/**
 * The manifest's `share_target.action`: Android posts what another app shared here. The service worker answers it on the
 * phone and keeps the shared items on the device (`web/phone/src/share-target.ts`); the gateway only sees it when no service
 * worker was running yet, and sends the app to `/share?missed=1` without reading the body.
 */
export const SHARE_TARGET_PATH = "/share-target";

/**
 * `inbox.add`, the phone's quick capture into Picky's inbox: the Host's own limits (`host/inbox-policy.ts`, the title in
 * characters after its whitespace is folded, at most 10 files, at most 90 days ahead), and a body the Host's 256 KB always
 * takes (50,000 characters are at most 200 KB of UTF-8). The gateway refuses past them before anything reaches the Mac.
 */
export const REMOTE_INBOX_LIMITS = {
  titleChars: 120,
  bodyChars: 50_000,
  attachments: 10,
  scheduleMaxMs: 90 * 24 * 60 * 60 * 1000,
} as const;

/** Limits shared by the gateway (enforcement) and the PWA (early feedback). */
export const REMOTE_LIMITS = {
  textChars: 100_000,
  uploadsPerMessage: 10,
  uploadBytes: 20 * 1024 * 1024,
  /** A text attachment (plain text, Markdown, a log, code, JSON, CSV): an agent reads it whole, so it stays smaller. */
  uploadTextBytes: 5 * 1024 * 1024,
  dictationBytes: 15 * 1024 * 1024,
  dictationSeconds: 300,
  scheduleMaxDelayMs: 7 * 24 * 60 * 60 * 1000,
  clientMessageBytes: 1024 * 1024,
  previewTextBytes: 1024 * 1024,
  /** Main Tasks carried to the phone. Older finished Tasks drop off first. */
  mainTasks: 40,
  /** Delegation decisions carried to the phone. Pending ones are never dropped first. */
  mainDecisions: 20,
  mainTaskTitleChars: 200,
  /** Summary, blockers, instructions and errors shown when a Task row is expanded. */
  mainTaskTextChars: 2_000,
  /** Rows per list inside one Task (blockers, artifacts). */
  mainTaskListItems: 10,
  /**
   * Calls in one `session.toolHistory` answer; a longer slice keeps its newest calls and says how many it left out. A
   * long Pickle turn runs a few dozen; the whole-session scope is the Mac's tool history window, which the phone does not open.
   */
  toolHistoryEntries: 200,
  /** Each preview of a listed call (arguments, result), as the daemon already cuts them (500 characters and "..."). */
  toolHistoryPreviewChars: 600,
  /** One `session.toolHistory` answer as JSON; older calls drop off first until it fits (a phone frame stays well under 1 MB). */
  toolHistoryBytes: 256 * 1024,
  /**
   * The text of one `session.toolDetail` answer (a call's arguments or its output). Half of the daemon's 32,768-unit page:
   * several hundred lines on a phone screen, and at most about 48 KB of UTF-8. The rest is on the Mac.
   */
  toolDetailChars: 16_384,
} as const;
