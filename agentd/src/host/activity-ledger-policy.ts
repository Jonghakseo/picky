import { z } from "zod";
import { dayKey, MedalSchema, type EarnedMedals } from "./activity-ledger-medals.js";

/**
 * What people do with Picky itself, counted per local day: the rules of `Picky/Hub/Statistics/PickyHubActivityLedger.swift` as pure
 * functions on immutable values. The daemon's statistics know Pickles only, so the Picky badges read these counts. They never leave
 * this computer.
 */

export const ACTIVITY_KINDS = [
  /** A message to the main agent: voice, text, Quick Input, or phone. */
  "mainMessage",
  /** A voice request, to the main agent or as a Pickle follow-up. */
  "voiceRequest",
  /** A message sent from Quick Input, to any recipient. */
  "quickInput",
  /** A reply that pointed at or marked up the screen. Once per reply. */
  "screenGuide",
  /** A reply read aloud. Once per reply. */
  "spokenReply",
  /** A Task that finished. Once per Task. */
  "taskCompleted",
  /** An alarm that rang. Once per alarm. */
  "alarmRang",
  /** A line comment delivered from the review window. */
  "reviewComment",
  /** A message to the main agent from a paired phone. */
  "remoteRequest",
  /** A main-agent message that carried a screenshot. */
  "screenContextRequest",
] as const;
export const ActivityKindSchema = z.enum(ACTIVITY_KINDS);
export type ActivityKind = z.infer<typeof ActivityKindSchema>;

/** Counts per kind and local day (`2026-11-05`). */
export type ActivityDays = Readonly<Partial<Record<ActivityKind, Readonly<Record<string, number>>>>>;

export interface ActivityLedger {
  readonly days: ActivityDays;
  /** Ids already counted, oldest first. */
  readonly seen: Readonly<Partial<Record<ActivityKind, readonly string[]>>>;
  /** Medals already earned, kept so a medal never disappears once shown. */
  readonly medals: EarnedMedals;
}
export const EMPTY_ACTIVITY_LEDGER: ActivityLedger = { days: {}, seen: {}, medals: {} };

/** Ids remembered per kind. */
export const REMEMBERED_ACTIVITY_IDS = 500;

/** A record without the keys this build does not know (a newer one wrote them). */
const known = <Key extends string, Value>(key: z.ZodType<Key>, value: z.ZodType<Value>) =>
  z.record(z.string(), z.unknown()).transform((all, context) => {
    const kept: Partial<Record<Key, Value>> = {};
    for (const [name, raw] of Object.entries(all)) {
      const parsedKey = key.safeParse(name);
      if (!parsedKey.success) continue;
      const parsed = value.safeParse(raw);
      if (!parsed.success) {
        context.addIssue({ code: "custom", message: `${name} is not valid.` });
        return z.NEVER;
      }
      kept[parsedKey.data] = parsed.data;
    }
    return kept;
  });
const DaySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);

export const ActivityLedgerSchema = z.object({
  days: known(ActivityKindSchema, z.record(DaySchema, z.number().int().nonnegative())),
  seen: known(ActivityKindSchema, z.array(z.string())),
  /** Epoch milliseconds. */
  medals: known(MedalSchema, z.number()),
});

export interface ActivityEntry {
  kind: ActivityKind;
  /** 1 when absent. */
  count?: number | undefined;
  /** An id counted before adds nothing, so a reconnect or a replayed event cannot inflate a count. */
  id?: string | undefined;
  /** When it happened, when that is not now. */
  at?: number | undefined;
}

/** The same object when nothing was added. */
export function recordActivity(ledger: ActivityLedger, entries: readonly ActivityEntry[], now: number): ActivityLedger {
  const days: Partial<Record<ActivityKind, Record<string, number>>> = {};
  const seen: Partial<Record<ActivityKind, string[]>> = {};
  let changed = false;
  for (const { kind, count = 1, id, at } of entries) {
    if (count <= 0) continue;
    if (id !== undefined) {
      const ids = (seen[kind] ??= [...(ledger.seen[kind] ?? [])]);
      if (ids.includes(id)) continue;
      ids.push(id);
      if (ids.length > REMEMBERED_ACTIVITY_IDS) ids.splice(0, ids.length - REMEMBERED_ACTIVITY_IDS);
    }
    const byDay = (days[kind] ??= { ...ledger.days[kind] });
    const day = dayKey(at ?? now);
    byDay[day] = (byDay[day] ?? 0) + count;
    changed = true;
  }
  return changed ? { ...ledger, days: { ...ledger.days, ...days }, seen: { ...ledger.seen, ...seen } } : ledger;
}

/** Two ledgers of one user: the counts added up, the ids of both, and the earlier date of each medal. */
export function mergeLedgers(one: ActivityLedger, other: ActivityLedger): ActivityLedger {
  const days: Partial<Record<ActivityKind, Record<string, number>>> = {};
  const seen: Partial<Record<ActivityKind, string[]>> = {};
  for (const kind of ACTIVITY_KINDS) {
    const byDay = { ...one.days[kind] };
    for (const [day, count] of Object.entries(other.days[kind] ?? {})) byDay[day] = (byDay[day] ?? 0) + count;
    if (Object.keys(byDay).length > 0) days[kind] = byDay;
    const ids = [...new Set([...(one.seen[kind] ?? []), ...(other.seen[kind] ?? [])])].slice(-REMEMBERED_ACTIVITY_IDS);
    if (ids.length > 0) seen[kind] = ids;
  }
  const medals: Record<string, number> = { ...one.medals };
  for (const [medal, at] of Object.entries(other.medals)) medals[medal] = Math.min(medals[medal] ?? Infinity, at);
  return { days, seen, medals };
}

// MARK: What a message between a client and a daemon counts as

type Frame = Readonly<Record<string, unknown>>;
const isFrame = (value: unknown): value is Frame => typeof value === "object" && value !== null && !Array.isArray(value);
const isVoice = (context: Frame): boolean => typeof context.source === "string" && context.source.startsWith("voice");

/**
 * A command a client sent, once its daemon took it. A guide's automatic next-step request carries a display line of its own and is
 * not the user's message. Of the inputs to a Pickle only the spoken ones count.
 */
export function activityOfCommand(frame: Frame, fromPhone = false): ActivityEntry[] {
  const { context } = frame;
  if (!isFrame(context)) return [];
  if (frame.type === "followUp" || frame.type === "steer") return isVoice(context) ? [{ kind: "voiceRequest" }] : [];
  if (frame.type !== "routeTask") return [];
  const entries: ActivityEntry[] = [];
  if (context.displayTranscript === undefined || context.displayTranscript === null) {
    entries.push({ kind: "mainMessage" });
    if (isVoice(context)) entries.push({ kind: "voiceRequest" });
    if (Array.isArray(context.screenshots) && context.screenshots.length > 0) entries.push({ kind: "screenContextRequest" });
  }
  if (fromPhone) entries.push({ kind: "remoteRequest" });
  return entries;
}

/** An event a daemon sent: a pointer or marks on the screen, once per reply, and the Tasks that have finished, once each. */
export function activityOfEvent(frame: Frame): ActivityEntry[] {
  switch (frame.type) {
    case "pointerOverlayRequested":
    case "annotationOverlayRequested": {
      const { request } = frame;
      if (!isFrame(request)) return [];
      if (frame.type === "annotationOverlayRequested" && (request.mode === "clear" || !Array.isArray(request.annotations) || request.annotations.length === 0)) return [];
      const id = request.contextId ?? request.id;
      return typeof id === "string" ? [{ kind: "screenGuide", id }] : [];
    }
    case "mainTasksUpdated":
      return (Array.isArray(frame.tasks) ? frame.tasks : []).flatMap((task: unknown): ActivityEntry[] => {
        if (!isFrame(task) || task.status !== "completed" || typeof task.id !== "string") return [];
        const at = Date.parse(String(task.updatedAt));
        return [{ kind: "taskCompleted", id: task.id, ...(Number.isFinite(at) ? { at } : {}) }];
      });
    default:
      return [];
  }
}

export const activityOfAlarms = (alarms: ReadonlyArray<{ id: string; state: string }>): ActivityEntry[] =>
  alarms.filter(({ state }) => state === "ringing").map(({ id }) => ({ kind: "alarmRang", id }));
