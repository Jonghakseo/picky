/**
 * Append-only audit log (docs/remote-pwa-implementation.md 2.3).
 *
 * One JSON line per security-relevant action. Message text, recordings and
 * transcripts are never written; the one deliberate exception is a `!` shell
 * message, because a phone that runs shell commands on the Mac has to leave a
 * trace of what it ran. That trace is its length plus a masked opening
 * (`shell-audit.ts`), never the full line.
 */
import { appendFile, stat, unlink } from "node:fs/promises";
import { renameWithRetry } from "../platform/atomic-file.js";
import { dataPath, ensureDirectory, FILE_MODE } from "./storage.js";

export const AUDIT_ROTATE_BYTES = 5 * 1024 * 1024;
/** After a rotation that failed (on Windows a viewer can hold the file), the log grows this long before the next try. */
const AUDIT_ROTATE_RETRY_MS = 60_000;

/**
 * Where a device's request came from: its client address and entrance (`local`, `tailscale`, `cloudflare`). Added to the
 * device's lines (`AuditLog.forAddress`) so the Mac's activity list can say from where, and notice an address it has
 * not seen that device use before.
 */
export interface AuditAddress {
  ip: string;
  ingress?: string;
}

/** What records audit lines: the log itself, or one that adds a device's address (`AuditLog.forAddress`). */
export interface AuditRecorder {
  record(event: AuditEvent): void;
}
export const AUDIT_KEPT_FILES = 3;

export type AuditEvent =
  | { action: "pair.attempt"; ip: string; ok: boolean; reason?: string; deviceName?: string }
  /**
   * A device was added by a pairing code. `via`: `macApproval` after Connect on the Mac, `trustedNetwork` without asking
   * (the user's switch, from this Mac's browser or the tailnet: `ingress` says which), `notAsked` by an app that cannot
   * ask (one from before the approval). Absent on lines written before the approval existed.
   */
  | { action: "pair.success"; ip: string; deviceId: string; deviceName: string; via?: "macApproval" | "trustedNetwork" | "notAsked"; ingress?: string; browser?: string }
  /** A right code waiting for the Mac (`pending`) and how that ended. The phone's ticket is not logged. */
  | { action: "pair.approval"; result: "pending" | "approved" | "rejected" | "timedOut" | "cancelled" | "withdrawn" | "unclaimed" | "lapsed"; requestId: string; ip: string; ingress?: string; browser: string; deviceName: string }
  | { action: "localOpen"; ip: string; ok: boolean; deviceId?: string; deviceName?: string }
  /**
   * A device connected from an address it had not used before (`addressKey`: a public IPv4 by its /24, IPv6 by its /64).
   * Not written for the address a device paired from, nor for the first address of a device paired before this existed.
   */
  | { action: "device.newAddress"; deviceId: string; deviceName: string; ip: string; ingress?: string }
  /** `inactivity`: the gateway revoked a device not seen for `DEVICE_INACTIVITY_REVOKE_MS`; `lastSeenAt` says when it was. */
  /** `unclaimed`: a device a Mac approval made whose phone never collected it nor connected before the request ended. */
  | { action: "device.revoke"; deviceId: string; by: "hub" | "device" | "inactivity" | "unclaimed"; lastSeenAt?: string }
  | { action: "command"; deviceId: string; type: string; sessionId?: string; textChars?: number; shellCommand?: string; shellCommandChars?: number; gitAction?: "push" | "pull"; createdSessionId?: string; newWorktree?: true; folderPin?: "pin" | "unpin"; alarmId?: string; titleChars?: number; bodyChars?: number; attachments?: number; scheduled?: boolean }
  /**
   * A command the gateway refused before it reached the Mac because the answer could not have come from Picky's own page
   * (today: a Vault answer choosing "always", reason `vaultScopeMacOnly`). The answer itself is not logged.
   */
  | { action: "command.refused"; deviceId: string; type: string; sessionId: string; reason: string }
  | { action: "file.read"; deviceId: string; sessionId: string; path: string; ok: boolean; reason?: string }
  /** A phone read a Pickle's tool history (`session.toolHistory`, `session.toolDetail`). Which room only: no call, input or output. */
  | { action: "query"; deviceId: string; type: "session.toolHistory" | "session.toolDetail"; sessionId: string }
  | { action: "upload"; deviceId: string; uploadId: string; bytes: number; mime: string }
  | { action: "dictation"; deviceId: string; bytes: number; ok: boolean; reason?: string }
  | { action: "push.subscribe"; deviceId: string; endpointHost: string }
  | { action: "push.unsubscribe"; deviceId: string; endpointHost: string }
  | { action: "push.preferences"; deviceId: string; whileMacInUse: boolean; inbox?: boolean; alarms?: boolean }
  /** A device turned one room's pushes off (`muted`) or on again. */
  | { action: "push.mute"; deviceId: string; roomId: string; muted: boolean }
  | { action: "lockout"; ip: string; untilMs: number }
  /**
   * The phone and web channel was locked (`remote-lock.ts`): by a paired device (with its name, entrance and address) or a
   * messenger's owner. `refused` when it was not locked: `unavailable` while an app that cannot turn it back on is connected,
   * `webOff` when the web channel is off.
   */
  | { action: "remote.lock"; by: "device" | "messenger"; deviceId?: string; deviceName?: string; channel?: string; userId?: string; ip?: string; ingress?: string; refused?: "unavailable" | "webOff" }
  /**
   * The lock state just set (`locked`: locked, or turned back on) could not be written to `remote-lock.json`: it holds until
   * a restart, and the gateway writes it again in its maintenance and when the Mac connects.
   */
  | { action: "remote.lock.unsaved"; locked: boolean }
  /** The Mac turned the phone and web channel back on. */
  | { action: "remote.unlock"; by: "hub" }
  /** A messenger connection code sent to a would-be owner (docs/remote-messenger-plan.md). The code itself is not logged. */
  | { action: "messenger.code"; channel: string; userId: string }
  | { action: "messenger.approve"; channel: string; result: string; userId?: string }
  /** Someone became the owner, by a code typed into the Hub or by an owner link opened in the messenger. */
  | { action: "messenger.pair"; channel: string; via: "hubCode" | "link"; userId: string }
  /** The Mac asked for an owner link. The code itself is not logged. */
  | { action: "messenger.link"; channel: string }
  /** A `/start <code>` that did not match the owner link (not counted as a wrong guess). */
  | { action: "messenger.link.redeem"; channel: string; result: "refused"; userId: string }
  | { action: "messenger.owner.reset"; channel: string }
  /** What the owner's message did on the Mac; the text is not logged, only its length. */
  | { action: "messenger.command"; channel: string; type: "main.send" | "main.answer" | "main.abort" | "main.new" | "dictation.transcribe"; textChars?: number; bytes?: number }
  /** Input dropped before it reached anything on the Mac (not the owner, a group, a forward, ...). */
  | { action: "messenger.drop"; channel: string; reason: string; userId: string };

/**
 * Every kind of line, for the contract the Mac's activity list reads (`contracts/remote/audit/activity.jsonl`, one example
 * of each; `audit.test.ts` checks the two agree). A new kind goes here, in the examples, and gets a sentence on the Mac.
 */
export const AUDIT_ACTIONS = [
  "pair.attempt", "pair.success", "pair.approval", "localOpen", "device.newAddress", "device.revoke", "command", "command.refused",
  "file.read", "query", "upload", "dictation", "push.subscribe", "push.unsubscribe", "push.preferences", "push.mute", "lockout",
  "remote.lock", "remote.lock.unsaved", "remote.unlock", "messenger.code", "messenger.approve", "messenger.pair", "messenger.link", "messenger.link.redeem",
  "messenger.owner.reset", "messenger.command", "messenger.drop",
] as const satisfies readonly AuditEvent["action"][];

/** Fails to compile when `AUDIT_ACTIONS` misses a kind of `AuditEvent`. */
type MissingAuditAction = Exclude<AuditEvent["action"], (typeof AUDIT_ACTIONS)[number]>;
export const AUDIT_ACTIONS_COMPLETE: MissingAuditAction extends never ? true : never = true;

export class AuditLog implements AuditRecorder {
  private readonly path: string;
  private writing: Promise<void> = Promise.resolve();
  private rotateAfter = 0;

  constructor(private readonly dataDir: string) {
    this.path = dataPath(dataDir, "audit.jsonl");
  }

  /** A recorder for one device's requests: a line about a device that names no address gets this one. */
  forAddress(address: AuditAddress): AuditRecorder {
    return {
      record: (event) => this.record("deviceId" in event && !("ip" in event)
        ? { ...event, ip: address.ip, ...(address.ingress ? { ingress: address.ingress } : {}) }
        : event),
    };
  }

  record(event: AuditEvent | (AuditEvent & AuditAddress)): void {
    const line = `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`;
    // Serialized through one promise chain so concurrent requests cannot
    // interleave a rotation with an append.
    this.writing = this.writing.then(() => this.append(line)).catch(() => {});
  }

  /** Resolves once every `record` queued so far has hit disk (tests, shutdown). */
  async flush(): Promise<void> {
    await this.writing;
  }

  private async append(line: string): Promise<void> {
    await ensureDirectory(this.dataDir);
    await this.rotateIfNeeded();
    await appendFile(this.path, line, { mode: FILE_MODE });
  }

  private async rotateIfNeeded(): Promise<void> {
    const size = await stat(this.path).then((info) => info.size).catch(() => 0);
    if (size < AUDIT_ROTATE_BYTES || Date.now() < this.rotateAfter) return;
    await unlink(`${this.path}.${AUDIT_KEPT_FILES}`).catch(() => {});
    for (let index = AUDIT_KEPT_FILES - 1; index >= 1; index -= 1) {
      await renameWithRetry(`${this.path}.${index}`, `${this.path}.${index + 1}`).catch(() => {});
    }
    await renameWithRetry(this.path, `${this.path}.1`).catch(() => {
      this.rotateAfter = Date.now() + AUDIT_ROTATE_RETRY_MS;
    });
  }
}
