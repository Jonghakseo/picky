import { z } from "zod";

/**
 * The cron extension's session delegate (`@ryan_nookpi/pi-extension-cron`, `session-delegate.mjs`).
 *
 * While a Pickle's child sleeps, nothing owns its Pi session's cron bridge, so the cron daemon resumes the session with a separate
 * `pi --mode rpc` process whose turn Picky never shows. Before the child releases itself it asks the cron extension in its runtime
 * which delegate module may hold the session meanwhile; the Host loads that module once the child is gone, holds the lease, wakes the
 * child when a delivery comes, and hands the lease to the new child (docs/per-pickle-daemon-topology.md, "Cron deliveries wake their
 * child").
 *
 * The channels and the answer are the extension's public contract. An extension without it never answers, and nothing changes.
 */
export const CRON_SESSION_DELEGATE_QUERY_CHANNEL = "cron.session-delegate.query";
export const CRON_SESSION_DELEGATE_INFO_CHANNEL = "cron.session-delegate.info";
/** The variable the extension in a starting Pi process reads to adopt a reserved lease. */
export const CRON_SESSION_RESERVATION_ENV = "PI_CRON_SESSION_RESERVATION";

/** Where the delegate for one Pi session lives, as the extension that owns the session reported it. */
export interface CronSessionDelegateInfo {
  /** Absolute path of the installed `session-delegate.mjs`. */
  modulePath: string;
  /** The Pi agent directory whose `cron/sessions/` holds the lease. */
  agentDir: string;
  /** The Pi session id (not the Pickle id). */
  piSessionId: string;
  piSessionFile: string;
}

// POSIX checks without `node:path`: the remote web app bundles this schema through `protocol.ts`, and the daemons run only on macOS
// and Linux.
const isAbsolutePath = (value: string): boolean => value.startsWith("/");
const isDelegateModulePath = (value: string): boolean => isAbsolutePath(value) && value.endsWith("/session-delegate.mjs");

export const CronSessionDelegateInfoSchema = z.object({
  modulePath: z.string().min(1).refine(isDelegateModulePath),
  agentDir: z.string().min(1).refine(isAbsolutePath),
  piSessionId: z.string().min(1),
  piSessionFile: z.string().min(1).refine(isAbsolutePath),
});

const ExtensionAnswerSchema = z.object({
  version: z.literal(1),
  available: z.literal(true),
  modulePath: z.string(),
  agentDir: z.string(),
  sessionId: z.string(),
  sessionFile: z.string(),
});

/** The extension's answer on `CRON_SESSION_DELEGATE_INFO_CHANNEL`, or nothing when it is absent, says no, or speaks another version. */
export function cronSessionDelegateFromAnswer(answer: unknown): CronSessionDelegateInfo | undefined {
  const parsed = ExtensionAnswerSchema.safeParse(answer);
  if (!parsed.success) return undefined;
  const info = { modulePath: parsed.data.modulePath, agentDir: parsed.data.agentDir, piSessionId: parsed.data.sessionId, piSessionFile: parsed.data.sessionFile };
  return CronSessionDelegateInfoSchema.safeParse(info).success ? info : undefined;
}

/** Asks the extensions on a runtime's event bus, synchronously: the extension answers inside the emit. */
export function queryCronSessionDelegate(bus: { on(channel: string, handler: (data: unknown) => void): () => void; emit(channel: string, data: unknown): void }): CronSessionDelegateInfo | undefined {
  let answer: unknown;
  const off = bus.on(CRON_SESSION_DELEGATE_INFO_CHANNEL, (data) => { answer = data; });
  try {
    bus.emit(CRON_SESSION_DELEGATE_QUERY_CHANNEL, undefined);
  } finally {
    off();
  }
  return cronSessionDelegateFromAnswer(answer);
}
