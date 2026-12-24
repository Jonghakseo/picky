/**
 * What goes wrong with a voice service and what the user is told: `OpenAIAudioProviderError` and its siblings,
 * `OpenAICompatibleRateLimit`, and `PickyDiagnosticTextRedactor`, which keeps keys that a service repeats out of the message.
 */
import type { LogFields } from "../log";
import type { VoiceLanguage } from "./voice-text";
import { voiceText } from "./voice-text";

export type VoiceProblemCode = "notConfigured" | "noAudio" | "http" | "rateLimited" | "timeout" | "network" | "unreadable";

export class VoiceProblem extends Error {
  constructor(readonly code: VoiceProblemCode, message: string, readonly status?: number, readonly limit?: RateLimit) {
    super(message);
    this.name = "VoiceProblem";
  }
}

export function problemMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() !== "" ? error.message.trim() : fallback;
}

/** For the log: never the answer's text. */
export function problemFields(error: unknown): LogFields {
  if (!(error instanceof VoiceProblem)) return { error: "unknown" };
  const { limit } = error;
  return {
    error: error.code,
    ...(error.status === undefined ? {} : { status: error.status }),
    ...(limit ? { limit: limit.kind, ...(limit.retryAfter === undefined ? {} : { retryAfter: Math.ceil(limit.retryAfter) }), ...(limit.headers === undefined ? {} : { rateLimit: limit.headers }) } : {}),
  };
}

const SECRETS: readonly (readonly [RegExp, string])[] = [
  [/(?:\\?")(api[_-]?key|apikey|token|target_token|notifytoken|secret|password|authorization)(?:\\?")\s*:\s*(?:\\?")(?:\\.|[^"\\])*(?:\\?")/gi, "<redacted>"],
  [/\b(api[_-]?key|apikey|token|target_token|notifytoken|secret|password|authorization)\s*[:=]\s*"?[^\s,"'}]+"?/gi, "<redacted>"],
  [/Authorization:\s*Bearer\s+[^\s,"'}]+/gi, "<redacted>"],
  [/xoxb-[A-Za-z0-9-]+/g, "<redacted>"],
  [/https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/g, "<redacted>"],
  [/sk-[A-Za-z0-9_-]{20,}/g, "<redacted>"],
  [/\b(?:bot)?\d{6,20}:[A-Za-z0-9_-]{30,}/g, "<redacted>"],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "<redacted>"],
  [/\/Users\/[^/\s"',}]+/g, "/Users/<redacted-user>"],
  [/\/private\/var\/folders\/[^/\s"',}]+\/[^/\s"',}]+\/[^/\s"',}]+/g, "/private/var/folders/<redacted>/<redacted>/<redacted>"],
];

export function redacted(text: string): string {
  return SECRETS.reduce((rest, [pattern, replacement]) => rest.replace(pattern, replacement), text);
}

const SHOWN_BODY_CHARACTERS = 200;

export function httpProblem(service: string, status: number, body: string): VoiceProblem {
  const shown = body.trim();
  if (shown === "") return new VoiceProblem("http", `${service} request failed with HTTP ${status}.`, status);
  // The header with its scheme first: the general pattern would leave the key behind `Bearer`.
  const safe = [...redacted(shown.replace(/Authorization:\s*Bearer\s+[^\s,"'}]+/gi, "<redacted>"))];
  const text = safe.length > SHOWN_BODY_CHARACTERS ? `${safe.slice(0, SHOWN_BODY_CHARACTERS).join("")}…` : safe.join("");
  return new VoiceProblem("http", `${service} request failed with HTTP ${status}: ${text}`, status);
}

// Usage limits.

/** The service that really answers. Groq and a user's own server speak OpenAI's API. */
export interface ServiceIdentity {
  readonly logName: "openai" | "groq" | "openai-compatible";
  readonly displayName: string;
}

export function identityOf(base: URL): ServiceIdentity {
  const host = base.hostname.toLowerCase();
  if (host === "api.openai.com") return { logName: "openai", displayName: "OpenAI" };
  if (host === "api.groq.com") return { logName: "groq", displayName: "Groq" };
  return { logName: "openai-compatible", displayName: base.hostname };
}

export type RateLimitKind = "rpm" | "rpd" | "ash" | "asd" | "quota" | "unknown";

export interface RateLimit {
  /** Seconds, when the service said so. */
  readonly retryAfter?: number;
  readonly kind: RateLimitKind;
  /** Its limit headers, for the log. */
  readonly headers?: string;
}

const LONGEST_RETRY_SECONDS = 7 * 24 * 3_600;

/** A server may send any number, infinity too. */
function boundedWait(seconds: number | undefined): number | undefined {
  return seconds === undefined || !Number.isFinite(seconds) || seconds < 0 ? undefined : Math.min(seconds, LONGEST_RETRY_SECONDS);
}

const UNIT_SECONDS: Readonly<Record<string, number>> = { h: 3_600, m: 60, s: 1, ms: 0.001 };

/** `7.66s`, `2m59.56s`, `1h2m`, `120ms`. */
export function durationSeconds(text: string): number | undefined {
  const written = text.trim().toLowerCase();
  if (!/^(?:\d+(?:\.\d+)?(?:ms|h|m|s))+$/.test(written)) return undefined;
  return [...written.matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/g)].reduce((sum, [, amount, unit]) => sum + Number(amount) * UNIT_SECONDS[unit], 0);
}

const HTTP_DATE = /^[A-Za-z]{3}, \d{1,2} [A-Za-z]{3} \d{4} \d{1,2}:\d{2}:\d{2} GMT$/;

/** Seconds, or a date. */
function headerWait(value: string | null, now: Date): number | undefined {
  const text = value?.trim() ?? "";
  if (/^\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return Number(text);
  if (/^\+?inf(?:inity)?$/i.test(text)) return Number.POSITIVE_INFINITY;
  return HTTP_DATE.test(text) ? Math.max(0, (Date.parse(text) - now.getTime()) / 1000) : undefined;
}

function bodyWait(body: string): number | undefined {
  const wait = /try again in\s+([0-9hms.]+)/i.exec(body)?.[1];
  return wait === undefined ? undefined : durationSeconds(wait.replace(/^\.+|\.+$/g, ""));
}

function kindInBody(body: string): RateLimitKind | undefined {
  const text = body.toLowerCase();
  const says = (...phrases: readonly string[]): boolean => phrases.some((phrase) => text.includes(phrase));
  const isAudio = says("audio", "seconds");
  if (says("(rpm)", "requests per minute", "requests per min ")) return "rpm";
  if (says("(rpd)", "requests per day")) return "rpd";
  if (says("(ash)", "(asph)") || (isAudio && says("per hour"))) return "ash";
  if (says("(asd)", "(aspd)") || (isAudio && says("per day"))) return "asd";
  return says("insufficient_quota") ? "quota" : undefined;
}

/** Groq counts the requests of its header by the day, OpenAI by the minute. */
function kindInHeaders(headers: ReadonlyMap<string, string>, { logName }: ServiceIdentity): RateLimitKind {
  if (headers.get("remaining-requests") !== "0") return "unknown";
  return logName === "groq" ? "rpd" : logName === "openai" ? "rpm" : "unknown";
}

export function parseRateLimit(headers: Headers, body: string, service: ServiceIdentity, now: Date): RateLimit {
  const prefix = "x-ratelimit-";
  const limits = new Map([...headers].filter(([name]) => name.startsWith(prefix)).map(([name, value]) => [name.slice(prefix.length), value.trim()]));
  const kind = kindInBody(body) ?? kindInHeaders(limits, service);
  const reset = kind === "rpd" && service.logName === "groq" ? durationSeconds(limits.get("reset-requests") ?? "") : undefined;
  const summary = [...limits].sort(([left], [right]) => (left < right ? -1 : 1)).map(([name, value]) => `${name}=${value}`).join(",");
  return { retryAfter: boundedWait(headerWait(headers.get("retry-after"), now) ?? bodyWait(body) ?? reset), kind, headers: summary === "" ? undefined : redacted(summary) };
}

export function rateLimitMessage(language: VoiceLanguage, service: string, retryAfter: number | undefined): string {
  if (retryAfter === undefined || retryAfter <= 0) return voiceText(language, "dictation.rateLimited", service);
  const minutes = Math.max(1, Math.ceil(retryAfter / 60));
  if (minutes >= 120) return voiceText(language, "dictation.rateLimited.retryHours", service, Math.ceil(retryAfter / 3_600));
  return voiceText(language, "dictation.rateLimited.retryMinutes", service, minutes);
}
