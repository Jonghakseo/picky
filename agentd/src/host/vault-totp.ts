import { createHmac } from "node:crypto";
import { trimmed } from "./vault-import-csv.js";

/**
 * One-time codes, as `Picky/Vault/PickyTOTP.swift` makes and reads them: RFC 6238 codes, the Base32 a setup key is written in, and the
 * `otpauth://totp/` link a QR code carries. Pure. A key goes no further than whoever keeps it (`vault-host-values.ts`).
 */

/** `notAKey`: neither a link nor Base32. `notTimeBased`: a counter. `migrationExport`: an authenticator's export of several accounts. */
export type VaultTotpProblem = "notAKey" | "notTimeBased" | "migrationExport" | "unsupported" | "invalidSecret";
type Algorithm = "SHA1" | "SHA256" | "SHA512";

export interface VaultTotp {
  secret: Uint8Array;
  algorithm: Algorithm;
  digits: number;
  period: number;
  issuer?: string;
  account?: string;
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const DEFAULTS = { algorithm: "SHA1", digits: 6, period: 30 } as const;

/** Any case. White space, hyphens, and padding, which keys are grouped with, are left out; anything else makes it no key. */
function decodeBase32(text: string): Uint8Array | undefined {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const character of text.toUpperCase()) {
    if (/^[\p{White_Space}=-]$/u.test(character)) continue;
    const value = ALPHABET.indexOf(character);
    if (value < 0) return undefined;
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
      buffer &= (1 << bits) - 1;
    }
  }
  return bytes.length > 0 ? Uint8Array.from(bytes) : undefined;
}

/** Without padding, in capitals. */
function encodeBase32(bytes: Uint8Array): string {
  let text = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += ALPHABET[(buffer >> bits) & 31];
    }
    buffer &= (1 << bits) - 1;
  }
  return bits > 0 ? text + ALPHABET[(buffer << (5 - bits)) & 31] : text;
}

/** The code at a time, and the whole seconds it still holds (1 to its period). */
export function vaultTotpCode({ secret, algorithm, digits, period }: VaultTotp, atMs: number): { code: string; secondsLeft: number } {
  const seconds = atMs / 1000;
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.max(0, Math.floor(seconds / period))));
  const mac = createHmac(algorithm, secret).update(counter).digest();
  const binary = mac.readUInt32BE(mac[mac.length - 1]! & 0x0f) & 0x7fffffff;
  return {
    code: String(binary % 10 ** digits).padStart(digits, "0"),
    secondsLeft: Math.max(1, Math.min(period, Math.ceil(period - Math.max(0, seconds % period)))),
  };
}

/** What the user pasted or a QR code carried: a link, or a bare setup key with the usual settings. */
export function parseVaultTotp(text: string): VaultTotp | VaultTotpProblem {
  const link = trimmed(text);
  const lowered = link.toLowerCase();
  if (lowered.startsWith("otpauth-migration://")) return "migrationExport";
  if (lowered.startsWith("otpauth://")) return parseLink(link);
  const secret = link.includes("://") ? undefined : decodeBase32(link);
  return secret ? { secret, ...DEFAULTS } : "notAKey";
}

function parseLink(text: string): VaultTotp | VaultTotpProblem {
  const parts = /^[^:]*:\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?/s.exec(text);
  if (!parts) return "notAKey";
  const host = parts[1]!.toLowerCase();
  if (host !== "totp") return host === "hotp" ? "notTimeBased" : "unsupported";
  const query = new Map<string, string>();
  for (const item of (parts[3] ?? "").split("&")) {
    const at = item.indexOf("=");
    const name = decoded(at < 0 ? item : item.slice(0, at)).toLowerCase();
    // The first of a name counts, as authenticator apps read it.
    if (at >= 0 && !query.has(name)) query.set(name, decoded(item.slice(at + 1)));
  }
  const secret = decodeBase32(query.get("secret") ?? "");
  if (!secret) return "invalidSecret";
  const algorithm = (query.get("algorithm") ?? DEFAULTS.algorithm).toUpperCase();
  const digits = wholeNumber(query.get("digits"), DEFAULTS.digits, 6, 8);
  const period = wholeNumber(query.get("period"), DEFAULTS.period, 1, 300);
  if (!isAlgorithm(algorithm) || digits === undefined || period === undefined) return "unsupported";

  return { secret, algorithm, digits, period, ...namesOf(decoded(parts[2]!.replace(/^\//, "")), query.get("issuer")) };
}

/** The label is `Issuer:account`, or the account alone; the `issuer` parameter wins. It was decoded once: `%253A` in an account stays `%3A`. */
function namesOf(label: string, named: string | undefined): Pick<VaultTotp, "issuer" | "account"> {
  const colon = label.indexOf(":");
  const account = colon < 0 ? label : spaceTrimmed(label.slice(colon + 1));
  const issuer = spaceTrimmed(named ?? (colon < 0 ? "" : label.slice(0, colon)));
  return { ...(issuer ? { issuer } : {}), ...(account ? { account } : {}) };
}

/** The link that is kept: one key in any spelling gives one link. */
export function vaultTotpLink({ secret, algorithm, digits, period, issuer, account }: VaultTotp): string {
  const label = [issuer, account].filter((part) => part !== undefined).map(encoded).join(":");
  const query = [`secret=${encodeBase32(secret)}`, ...(issuer === undefined ? [] : [`issuer=${encoded(issuer)}`]), `algorithm=${algorithm}`, `digits=${digits}`, `period=${period}`];
  return `otpauth://totp/${label}?${query.join("&")}`;
}

const isAlgorithm = (name: string): name is Algorithm => name === "SHA1" || name === "SHA256" || name === "SHA512";
const encoded = (text: string): string => encodeURIComponent(text.replace(/\p{Cs}/gu, "\ufffd"));
const spaceTrimmed = (text: string): string => text.replace(/^[\p{Zs}\t]+|[\p{Zs}\t]+$/gu, "");

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function wholeNumber(text: string | undefined, otherwise: number, least: number, most: number): number | undefined {
  if (text === undefined) return otherwise;
  const value = /^[+-]?\d+$/.test(text) ? Number(text) : Number.NaN;
  return value >= least && value <= most ? value : undefined;
}
