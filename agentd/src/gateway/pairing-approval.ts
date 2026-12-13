/**
 * The last step of pairing: the Mac confirms the device (docs/remote-pwa-implementation.md 2.3, "Pairing approval").
 *
 * A pairing code is on the Mac's screen, so anyone who sees that screen (a shared screen, a meeting, over a shoulder) can
 * type it first, and a paired device has the power of a shell on the Mac. So a right code no longer pairs by itself while
 * the app says it can ask (`hub.hello.features` has `pairingApproval`): the gateway keeps one request waiting, the Mac
 * shows who is asking with a short number the phone shows too, and only "Connect" there makes the device.
 *
 * While it waits the phone holds a ticket: 32 random bytes that only this request's `/api/pair/wait` and
 * `/api/pair/cancel` accept. It is not a device token; no other route and no socket take it. The gateway keeps its hash.
 */
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { randomId } from "./storage.js";

/** What `hub.hello.features` names when the app can show the approval. */
export const PAIRING_APPROVAL_FEATURE = "pairingApproval";
/**
 * How long the Mac has to answer: as long as a pairing code lives (`PAIRING_TTL_MS`), so walking back to the Mac is never
 * a race. A stray request still ends on its own, and a Decline or a new code ends it at once.
 */
export const PAIRING_APPROVAL_TTL_MS = 5 * 60 * 1000;
/**
 * A phone that was between two waits when the Mac said yes still collects its device at least this long after the answer;
 * once collected, a wait with the same ticket gets the same device and cookie again until the request's lifetime ends (and
 * at least this long), so an answer lost on the way (a screen that locked, a network that switched, a tunnel that kept a
 * dead connection looking open) is not a device nobody holds.
 */
export const PAIRING_APPROVAL_CLAIM_MS = 30_000;
/** How long one `/api/pair/wait` is held open before it answers `pending` and the phone asks again. */
export const PAIRING_APPROVAL_WAIT_HOLD_MS = 25_000;
/** An ended request's answer stays readable this long, for a phone that was between two waits when it ended. */
export const PAIRING_APPROVAL_RESULT_KEEP_MS = 60_000;

/**
 * How a request ends without a device. `cancelled`: a new code, the Mac cancelled pairing, or the app went away.
 * `unclaimed`: the Mac said yes but no wait came for the device in time (or it could not be stored).
 */
export type PairingApprovalEnd = "rejected" | "timedOut" | "cancelled" | "withdrawn" | "unclaimed";

/** At most this many collected or lapsed requests are kept aside (each needs a new code, so a handful at most). */
const MAX_SET_ASIDE = 8;

/** How long a lapsed request (approved, collected, but the phone came back after its window) still explains itself. */
export const PAIRING_APPROVAL_LAPSED_KEEP_MS = 30 * 60 * 1000;

/** A device made for an approved request, with the token its cookie carries. */
export interface PairedDevice {
  device: { id: string; name: string };
  token: string;
}

/** The entrance the phone came through: this Mac's own browser, or the one the user chose. */
export type PairingIngress = "local" | "tailscale" | "cloudflare";

export interface PairingApprovalRequest {
  requestId: string;
  /** The name the phone gave itself (up to 60 characters, typed on the phone, shown as plain text). */
  deviceName: string;
  /** A browser on this Mac (loopback, no tunnel in front). */
  local: boolean;
  /** Browser and OS from the user agent, e.g. `Chrome · Android`. */
  browser: string;
  ingress?: PairingIngress;
  clientIp: string;
  /** Two digits the phone and the Mac both show (`makeConfirmCode`). */
  confirmCode: string;
  expiresAtMs: number;
  /** The same code was entered again while this request was open: someone else may have typed it first. */
  contested?: true;
}

export type PairingWaitAnswer =
  | { state: "pending"; confirmCode: string; expiresAtMs: number }
  /** The Mac said yes: the device (made once, by the first wait that could deliver it) and its token, for the cookie. */
  | { state: "approved"; paired: PairedDevice }
  | { state: PairingApprovalEnd }
  /**
   * The Mac connected the device and it was handed out, but this phone came back after the request's lifetime: the answer
   * never reached it. The device, if it never connected, has been removed (`onLapsed`).
   */
  | { state: "lapsed" }
  /** No request has this ticket: it never existed, was collected more than `PAIRING_APPROVAL_CLAIM_MS` ago, or ended long ago. */
  | { state: "unknown" };

/** The phone's side of one held wait. */
export interface WaitListener {
  isOpen(): boolean;
  onClose(callback: () => void): void;
}

export interface PairingApprovalListener {
  /** A request ended without a device. Not called for one the phone collected. */
  onEnded(request: PairingApprovalRequest, end: PairingApprovalEnd): void;
  /** Makes the device of an approved request; called once per request, when a wait first can collect it. */
  addDevice(request: PairingApprovalRequest): Promise<PairedDevice>;
  /** A collected request's lifetime ended: its device may be one nobody holds (the caller removes it if it never connected). */
  onLapsed(request: PairingApprovalRequest, paired: PairedDevice): void;
}

/**
 * Two digits, 10 to 99. The number is not a secret: it lets the person tell the request on the Mac is the one their phone
 * made (the same idea as number matching in sign-in apps). A leading zero would read as one digit.
 */
export function makeConfirmCode(): string {
  return String(randomInt(10, 100));
}

/** `collected`: the device exists; the entry stays `PAIRING_APPROVAL_CLAIM_MS` so a lost answer can be fetched again. */
type Phase = "waiting" | "approved" | "collected" | "lapsed" | PairingApprovalEnd;

interface Entry {
  request: PairingApprovalRequest;
  ticketHash: Buffer;
  phase: Phase;
  waiters: Set<() => void>;
  timer?: NodeJS.Timeout;
  forgetAtMs?: number;
  /** The device being made or made, shared by every wait that collects it. */
  paired?: Promise<PairedDevice>;
  /** sha256 of the normalized code that made this request, to tell a second use of it (`contest`). */
  codeHash: Buffer;
}

function hashTicket(ticket: string): Buffer {
  return createHash("sha256").update(ticket).digest();
}

export interface PairingApprovalsOptions {
  ttlMs?: number;
  /** `PAIRING_APPROVAL_CLAIM_MS`; tests shorten it. */
  claimMs?: number;
  now?: () => number;
  makeConfirmCode?: () => string;
}

/** One request at a time: a new one (only a new code can make one) replaces the last. */
export class PairingApprovals {
  private current?: Entry;
  /** The last request that ended, so the phone's next wait learns why. */
  private finished?: Entry;
  /**
   * Collected requests a new code (or the app reconnecting) took off `current`, and lapsed ones still explaining
   * themselves. Their device may not have reached its phone yet: the same ticket still collects it until the request's
   * lifetime ends, and then `lapse` checks the device. Kept apart from `finished`, so neither overwrites a newer result.
   */
  private readonly setAside = new Set<Entry>();
  private readonly ttlMs: number;
  private readonly claimMs: number;
  private readonly now: () => number;
  private readonly confirmCode: () => string;

  constructor(private readonly listener: PairingApprovalListener, options: PairingApprovalsOptions = {}) {
    this.ttlMs = options.ttlMs ?? PAIRING_APPROVAL_TTL_MS;
    this.claimMs = options.claimMs ?? PAIRING_APPROVAL_CLAIM_MS;
    this.now = options.now ?? (() => Date.now());
    this.confirmCode = options.makeConfirmCode ?? makeConfirmCode;
  }

  /** The request the Mac is being asked about, while it waits for an answer. */
  pending(): PairingApprovalRequest | undefined {
    return this.current?.phase === "waiting" ? this.current.request : undefined;
  }

  open(
    details: Omit<PairingApprovalRequest, "requestId" | "confirmCode" | "expiresAtMs" | "contested">,
    code: string,
  ): { ticket: string; request: PairingApprovalRequest } {
    this.cancel();
    const ticket = randomBytes(32).toString("base64url");
    const request: PairingApprovalRequest = {
      ...details,
      requestId: `pairreq_${randomId(8)}`,
      confirmCode: this.confirmCode(),
      expiresAtMs: this.now() + this.ttlMs,
    };
    const entry: Entry = { request, ticketHash: hashTicket(ticket), codeHash: hashTicket(code), phase: "waiting", waiters: new Set() };
    this.current = entry;
    this.arm(entry);
    return { ticket, request };
  }

  /**
   * The Mac's answer. Returns the request it applied to, or undefined when that request is no longer waiting (answered,
   * replaced, withdrawn, timed out): a late click changes nothing.
   */
  decide(requestId: string, approve: boolean): PairingApprovalRequest | undefined {
    const entry = this.current;
    if (!entry || entry.phase !== "waiting" || entry.request.requestId !== requestId) return undefined;
    if (!approve) {
      this.end(entry, "rejected");
      return entry.request;
    }
    entry.phase = "approved";
    // A phone between two waits (or on a slow network) still has a moment to collect it.
    entry.request.expiresAtMs = Math.max(entry.request.expiresAtMs, this.now() + this.claimMs);
    this.arm(entry);
    this.wake(entry);
    return entry.request;
  }

  /**
   * Waits up to `holdMs` for the request to change, then says where it stands. `listener` is the phone's connection: a
   * wait it gave up ends at once, and an approval is handed only to a wait that can still deliver the cookie, so a dropped
   * connection never spends it.
   */
  async wait(ticket: string, holdMs = PAIRING_APPROVAL_WAIT_HOLD_MS, listener?: WaitListener): Promise<PairingWaitAnswer> {
    const entry = this.find(ticket);
    if (!entry) return { state: "unknown" };
    if (entry.phase === "waiting") {
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          entry.waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, holdMs);
        timer.unref?.();
        entry.waiters.add(done);
        listener?.onClose(done);
      });
    }
    if (entry.phase === "approved" && listener && !listener.isOpen()) {
      return { state: "pending", confirmCode: entry.request.confirmCode, expiresAtMs: entry.request.expiresAtMs };
    }
    return await this.answer(entry);
  }

  /**
   * The code that made the open request was entered again (`code` normalized): the real phone typed what someone else
   * already used. Marks the request so the Mac can say so while it still decides. Only the spent code of the one open
   * request matches, so this tells a guesser nothing it did not type.
   */
  contest(code: string): { request: PairingApprovalRequest; undecided: boolean } | undefined {
    const entry = this.current;
    if (!entry || !timingSafeEqual(entry.codeHash, hashTicket(code))) return undefined;
    entry.request.contested = true;
    return { request: entry.request, undecided: entry.phase === "waiting" };
  }

  /** The phone gave up (its Cancel, or it left the page). */
  withdraw(ticket: string): boolean {
    const entry = this.find(ticket);
    if (!entry || entry !== this.current || entry.phase === "collected") return false;
    this.end(entry, "withdrawn");
    return true;
  }

  /**
   * A new code, pairing cancelled on the Mac, or the app went away (or came back on a new socket): nobody is left to answer
   * this request. A device already collected stays; only its second chance to be fetched goes.
   */
  cancel(): void {
    const entry = this.current;
    if (!entry) return;
    if (entry.phase === "collected") {
      // Not cancelled: the Mac said yes and the device exists. The phone may not have its cookie yet (the person pressed
      // "Connect a device" again because the phone still showed the wait), so it can still collect it, and the lifetime's
      // end still removes it if it never connected.
      this.current = undefined;
      this.setAside.add(entry);
      while (this.setAside.size > MAX_SET_ASIDE) this.drop([...this.setAside][0]);
      return;
    }
    this.end(entry, "cancelled");
  }

  /** Answers every held wait, so a closing server does not keep them open. */
  dispose(): void {
    this.cancel();
    for (const entry of [...this.setAside]) this.drop(entry);
    if (this.finished) this.wake(this.finished);
  }

  private async answer(entry: Entry): Promise<PairingWaitAnswer> {
    if (entry.phase === "waiting") {
      return { state: "pending", confirmCode: entry.request.confirmCode, expiresAtMs: entry.request.expiresAtMs };
    }
    if (entry.phase === "approved") {
      // The first wait that can deliver it makes the one device; waits at the same moment and later ones share it.
      entry.phase = "collected";
      entry.paired = this.listener.addDevice(entry.request);
      this.clear(entry);
      // A phone whose answer was lost (a tunnel that kept a dead connection looking open, a screen that locked) gets the
      // same device for the rest of the request's lifetime, at least `PAIRING_APPROVAL_CLAIM_MS`.
      const keepMs = Math.max(entry.request.expiresAtMs - this.now(), this.claimMs);
      entry.timer = setTimeout(() => this.lapse(entry), keepMs);
      entry.timer.unref?.();
    }
    if (entry.phase === "collected" && entry.paired) {
      try {
        return { state: "approved", paired: await entry.paired };
      } catch {
        if (entry.phase === "collected") this.end(entry, "unclaimed");
        return { state: "unclaimed" };
      }
    }
    if (entry.phase === "lapsed") return { state: "lapsed" };
    return { state: entry.phase as PairingApprovalEnd };
  }

  /** Forgets a request without a word: its timer, its token, and where it was kept. The device, if any, stays. */
  private drop(entry: Entry): void {
    this.clear(entry);
    entry.paired = undefined;
    if (this.current === entry) this.current = undefined;
    this.setAside.delete(entry);
  }

  /**
   * A collected request's lifetime ended: a phone still asking learns its answer was lost, and the device is checked.
   * It stays in `setAside`, never in `current` or `finished`, so a newer request's state and result are left alone.
   */
  private lapse(entry: Entry): void {
    const paired = entry.paired;
    this.drop(entry);
    entry.phase = "lapsed";
    entry.forgetAtMs = this.now() + PAIRING_APPROVAL_LAPSED_KEEP_MS;
    this.setAside.add(entry);
    void paired?.then((device) => this.listener.onLapsed(entry.request, device), () => undefined);
  }

  private find(ticket: string): Entry | undefined {
    const now = this.now();
    if (this.finished?.forgetAtMs !== undefined && this.finished.forgetAtMs <= now) this.finished = undefined;
    for (const entry of this.setAside) if (entry.forgetAtMs !== undefined && entry.forgetAtMs <= now) this.setAside.delete(entry);
    const hash = hashTicket(ticket);
    for (const entry of [this.current, ...this.setAside, this.finished]) {
      if (entry && timingSafeEqual(entry.ticketHash, hash)) return entry;
    }
    return undefined;
  }

  private arm(entry: Entry): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      // Approved but never collected is not the Mac's silence: say so.
      if (this.current === entry) this.end(entry, entry.phase === "approved" ? "unclaimed" : "timedOut");
    }, Math.max(0, entry.request.expiresAtMs - this.now()));
    entry.timer.unref?.();
  }

  private clear(entry: Entry): void {
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = undefined;
  }

  private end(entry: Entry, end: PairingApprovalEnd): void {
    this.clear(entry);
    entry.phase = end;
    entry.forgetAtMs = this.now() + PAIRING_APPROVAL_RESULT_KEEP_MS;
    if (this.current === entry) this.current = undefined;
    this.setAside.delete(entry);
    this.finished = entry;
    this.wake(entry);
    this.listener.onEnded(entry.request, end);
  }

  private wake(entry: Entry): void {
    for (const waiter of [...entry.waiters]) waiter();
  }
}
