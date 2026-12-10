/**
 * Connection codes for a messenger owner (docs/remote-messenger-plan.md, "소유자 연결").
 *
 * The bot sends a code in the private conversation, and the user types it into
 * the Hub on the Mac. Typing it proves the person at the Mac holds that
 * messenger account; picking a name from a list would not, because a stranger
 * who messaged the bot at the same time would be listed too.
 *
 * Code format and the wrong-guess limit are the phone pairing's
 * (`gateway/pairing.ts`): eight characters, five wrong guesses end every code.
 *
 * The other way round is the owner link (decision 13): the Mac asks for a
 * one-time code, shows it as a link and a QR code, and whoever opens it in the
 * messenger and presses Start becomes the owner. Here the secret travels from
 * the Mac to the owner, so holding it proves the same thing as typing a code
 * the bot sent. Wrong start codes count toward the same five guesses.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { formatPairingCode, generatePairingCode, normalizePairingCode, PAIRING_MAX_ATTEMPTS } from "../pairing.js";
import type { MessengerApprovalResult } from "../../remote/hub-protocol.js";
import type { MessengerSender } from "./types.js";

export const OWNER_CODE_TTL_MS = 10 * 60 * 1000;
/** A stranger who keeps writing gets the same code again at most this often. */
export const OWNER_CODE_RESEND_MS = 30 * 1000;
export const OWNER_CODE_MAX_CANDIDATES = 5;
/** An owner link works this long. */
export const OWNER_LINK_TTL_MS = 10 * 60 * 1000;
/** Telegram start parameters allow `[A-Za-z0-9_-]{1,64}`; this is `pk_` and 32 base64url characters (24 random bytes). */
export const OWNER_LINK_CODE_PATTERN = /^pk_[A-Za-z0-9_-]{32}$/;

export function generateOwnerLinkCode(): string {
  return `pk_${randomBytes(24).toString("base64url")}`;
}

export interface OwnerLinkCode {
  code: string;
  expiresAtMs: number;
}

export type OwnerLinkRedeem =
  | { result: "approved" }
  /** Wrong or expired; `exhausted` when this guess ended every code and the link. */
  | { result: "refused"; exhausted: boolean };

export interface OwnerCandidate {
  userId: string;
  chatId: string;
  name: string;
  username?: string;
  languageCode?: string;
  code: string;
  expiresAtMs: number;
  lastSentAtMs: number;
}

export type CodeIssue =
  /** Send this code; `repeated` when it is the one this person already has. */
  | { kind: "send"; code: string; display: string; expiresAtMs: number; repeated: boolean }
  /** Say nothing: sent too recently, or too many people are waiting. */
  | { kind: "quiet" };

export class OwnerPairing {
  private candidates: OwnerCandidate[] = [];
  private wrongGuesses = 0;
  private link?: OwnerLinkCode;

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly makeCode: () => string = generatePairingCode,
    private readonly makeLinkCode: () => string = generateOwnerLinkCode,
  ) {}

  /** A new owner link code; it replaces any earlier one. */
  issueLink(): OwnerLinkCode {
    this.link = { code: this.makeLinkCode(), expiresAtMs: this.now() + OWNER_LINK_TTL_MS };
    return this.link;
  }

  /**
   * A `/start <code>` from someone who may become the owner. The right, unexpired code ends every code and the link; anything
   * else counts as a wrong guess, and the fifth ends them all.
   */
  redeemLink(input: string): OwnerLinkRedeem {
    const link = this.link;
    if (link && link.expiresAtMs > this.now() && sameSecret(input, link.code)) {
      this.clear();
      return { result: "approved" };
    }
    if (link && link.expiresAtMs <= this.now()) this.link = undefined;
    this.wrongGuesses += 1;
    if (this.wrongGuesses >= PAIRING_MAX_ATTEMPTS) {
      this.clear();
      return { result: "refused", exhausted: true };
    }
    return { result: "refused", exhausted: false };
  }

  issue(sender: MessengerSender, chatId: string): CodeIssue {
    this.prune();
    const nowMs = this.now();
    const existing = this.candidates.find((candidate) => candidate.userId === sender.id);
    if (existing) {
      if (nowMs - existing.lastSentAtMs < OWNER_CODE_RESEND_MS) return { kind: "quiet" };
      existing.lastSentAtMs = nowMs;
      existing.chatId = chatId;
      return { kind: "send", code: existing.code, display: formatPairingCode(existing.code), expiresAtMs: existing.expiresAtMs, repeated: true };
    }
    if (this.candidates.length >= OWNER_CODE_MAX_CANDIDATES) return { kind: "quiet" };
    const code = this.uniqueCode();
    const candidate: OwnerCandidate = {
      userId: sender.id,
      chatId,
      name: sender.displayName,
      ...(sender.username ? { username: sender.username } : {}),
      ...(sender.languageCode ? { languageCode: sender.languageCode } : {}),
      code,
      expiresAtMs: nowMs + OWNER_CODE_TTL_MS,
      lastSentAtMs: nowMs,
    };
    this.candidates.push(candidate);
    return { kind: "send", code, display: formatPairingCode(code), expiresAtMs: candidate.expiresAtMs, repeated: false };
  }

  /** The candidate whose code was typed, which ends every code; or why not. */
  approve(input: string): { result: Exclude<MessengerApprovalResult, "approved" | "unavailable"> } | { result: "approved"; candidate: OwnerCandidate } {
    const nowMs = this.now();
    const typed = normalizePairingCode(input);
    const hadAny = this.candidates.length > 0;
    const match = this.candidates.find((candidate) => candidate.code === typed);
    if (match && match.expiresAtMs > nowMs) {
      this.clear();
      return { result: "approved", candidate: match };
    }
    if (match) {
      this.candidates = this.candidates.filter((candidate) => candidate !== match);
      return { result: "expired" };
    }
    this.prune();
    if (!hadAny) return { result: "noCandidate" };
    if (this.candidates.length === 0) return { result: "expired" };
    this.wrongGuesses += 1;
    if (this.wrongGuesses >= PAIRING_MAX_ATTEMPTS) {
      this.clear();
      return { result: "exhausted" };
    }
    return { result: "wrongCode" };
  }

  list(): OwnerCandidate[] {
    this.prune();
    return [...this.candidates];
  }

  clear(): void {
    this.candidates = [];
    this.wrongGuesses = 0;
    this.link = undefined;
  }

  /** The earliest time a waiting code expires, so the Hub list can be refreshed then. */
  nextExpiryMs(): number | undefined {
    this.prune();
    return this.candidates.reduce<number | undefined>((earliest, candidate) => (earliest === undefined || candidate.expiresAtMs < earliest ? candidate.expiresAtMs : earliest), undefined);
  }

  private prune(): void {
    const nowMs = this.now();
    this.candidates = this.candidates.filter((candidate) => candidate.expiresAtMs > nowMs);
    if (this.link && this.link.expiresAtMs <= nowMs) this.link = undefined;
    // Wrong guesses are forgotten only once nothing is left to guess.
    if (this.candidates.length === 0 && !this.link) this.wrongGuesses = 0;
  }

  private uniqueCode(): string {
    for (;;) {
      const code = this.makeCode();
      if (!this.candidates.some((candidate) => candidate.code === code)) return code;
    }
  }
}

/** Compares a typed secret with the real one in constant time for equal lengths. */
function sameSecret(input: string, secret: string): boolean {
  const left = Buffer.from(input, "utf8");
  const right = Buffer.from(secret, "utf8");
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}
