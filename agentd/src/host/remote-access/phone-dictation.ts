/**
 * A recording from a phone, written down by the desktop client's speech service (`PickyRemoteDictationTranscriber`). The Host has none of its
 * own: it knows from each client whether its service is ready, hands one of them the file, and deletes the file whatever comes of it.
 */
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import type { RemoteDictationOutcome, RemoteDictationReadiness, RemoteDictationRequest } from "../remote-access-protocol.js";

/** Longer than a client's own limit (two minutes), shorter than the gateway's, so the phone hears which of the two gave up. */
const ANSWER_LIMIT_MS = 125_000;

export interface DictationClient {
  sendRemoteDictation(request: RemoteDictationRequest): void;
}

/** `code` is the hub protocol's, which the phone has a sentence for. */
export class PhoneDictationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

interface Waiting {
  client: DictationClient;
  settle(outcome: RemoteDictationOutcome): void;
}

export class PhoneDictation {
  private readonly readiness = new Map<DictationClient, RemoteDictationReadiness>();
  private readonly waiting = new Map<string, Waiting>();

  constructor(private readonly onChanged: () => void, private readonly limitMs = ANSWER_LIMIT_MS) {}

  /** What the phone is told: the best any client offers. Without one nobody can write anything down. */
  availability(): { available: true } | { available: false; reason: Exclude<RemoteDictationReadiness, "ready"> } {
    const states = [...this.readiness.values()];
    if (states.includes("ready")) return { available: true };
    return { available: false, reason: states.find((state) => state === "macPermission" || state === "macService") ?? "macUnavailable" };
  }

  report(client: DictationClient, readiness: RemoteDictationReadiness): void {
    if (this.readiness.get(client) === readiness) return;
    this.readiness.set(client, readiness);
    this.onChanged();
  }

  detach(client: DictationClient): void {
    if (this.readiness.delete(client)) this.onChanged();
    for (const waiting of [...this.waiting.values()]) if (waiting.client === client) waiting.settle({ ok: false, code: "macUnavailable", message: "Picky's window closed." });
  }

  answer(client: DictationClient, requestId: string, outcome: RemoteDictationOutcome): void {
    const waiting = this.waiting.get(requestId);
    if (waiting?.client === client) waiting.settle(outcome);
  }

  stop(): void {
    for (const waiting of [...this.waiting.values()]) waiting.settle({ ok: false, code: "macUnavailable", message: "Picky is quitting." });
  }

  async transcribe({ filePath, mime }: { filePath: string; mime: string }): Promise<{ text: string }> {
    try {
      const outcome = await this.ask(filePath, mime);
      if (!outcome.ok) throw new PhoneDictationError(outcome.code, outcome.message);
      const text = outcome.text.trim();
      if (text === "") throw new PhoneDictationError("noSpeech", "Nothing was said.");
      return { text };
    } finally {
      await rm(filePath, { force: true }).catch(() => {});
    }
  }

  private ask(filePath: string, mime: string): Promise<RemoteDictationOutcome> {
    const client = [...this.readiness].find(([, readiness]) => readiness === "ready")?.[0];
    if (!client) {
      const availability = this.availability();
      return Promise.resolve({ ok: false, code: availability.available ? "failed" : availability.reason, message: "No speech service is ready." });
    }
    const requestId = `dictation-${randomUUID()}`;
    return new Promise((resolve) => {
      const settle = (outcome: RemoteDictationOutcome): void => {
        clearTimeout(timer);
        this.waiting.delete(requestId);
        resolve(outcome);
      };
      const timer = setTimeout(() => settle({ ok: false, code: "failed", message: "The speech service did not answer in time." }), this.limitMs);
      timer.unref();
      this.waiting.set(requestId, { client, settle });
      client.sendRemoteDictation({ requestId, filePath, mime });
    });
  }
}
