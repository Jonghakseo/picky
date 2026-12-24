import { VAULT_LIMITS, type VaultItem } from "../domain/vault.js";
import { trimmed, type VaultImportCandidate } from "./vault-import-csv.js";
import type { HiddenText } from "./vault-import-hidden.js";

/**
 * What an import does with the logins of a file, decided before anything is written (docs/vault-implementation.md 11.3), as
 * `Picky/Vault/Import/PickyVaultImportPlan.swift` decides it. Pure functions: `sortVaultImport` says which kept passwords have to be
 * known, and `settleVaultImport` makes the plan once they are.
 */

/** `notHTTPS`: `http`, `android://`, or any other scheme. `invalidHost`: a bare name, an IP address, a port, or user information where a site's name belongs. */
export type VaultImportSkipReason = "emptyPassword" | "passwordTooLong" | "notHTTPS" | "invalidHost" | "usernameTooLong" | "usernameInvalid";

export interface VaultImportLogin {
  name: string;
  host: string;
  username: string;
}
export interface VaultImportPlan {
  /** How many logins the file gave. */
  read: number;
  added: Array<VaultImportLogin & { password: HiddenText }>;
  /** Logins kept already whose password the file changed. */
  updates: Array<VaultImportLogin & { itemId: string; password: HiddenText }>;
  /** Logins kept already with this very password. */
  unchanged: VaultImportLogin[];
  skipped: Array<{ site: string; username: string; reason: VaultImportSkipReason }>;
  /** Logins that gave way to a newer one of the same site and user name. */
  merged: number;
}

interface Line {
  host: string;
  username: string;
  password: HiddenText;
  name?: string | undefined;
  recency: number;
}
export interface SortedVaultImport extends Omit<VaultImportPlan, "updates" | "unchanged"> {
  /** A kept item with the lines that meet it: an item of several sites is met under each. */
  kept: Array<{ item: VaultItem; lines: Line[] }>;
}

const PASSWORD_MAX = VAULT_LIMITS.valueMax;
const segmenter = new Intl.Segmenter();
const characters = (text: string): string[] => Array.from(segmenter.segment(text), ({ segment }) => segment);
/** Swift counts what a person sees as one character, however many code units it takes. */
const isLongerThan = (text: string, limit: number): boolean => text.length > limit && characters(text).length > limit;
/** Swift calls two texts equal when they are canonically equivalent. */
const sameText = (one: string, other: string): boolean => one === other || one.normalize("NFC") === other.normalize("NFC");
const loginKey = (host: string, username: string): string => `${host}\n${username}`.normalize("NFC");

export function sortVaultImport(candidates: readonly VaultImportCandidate[], existing: readonly VaultItem[]): SortedVaultImport {
  const sorted: SortedVaultImport = { read: candidates.length, added: [], skipped: [], merged: 0, kept: [] };
  const lines = new Map<string, Line>();
  for (const { url, username, password, name, recency } of candidates) {
    const checked = checkLogin(url, username, password.reveal());
    if ("reason" in checked) {
      sorted.skipped.push({ site: url, username, reason: checked.reason });
      continue;
    }
    const key = loginKey(checked.host, username);
    const earlier = lines.get(key);
    if (earlier) sorted.merged += 1;
    // Setting a key again leaves it in its place.
    if (!earlier || recency >= earlier.recency) lines.set(key, { host: checked.host, username, password, name, recency });
  }

  const keptByLogin = new Map<string, VaultItem>();
  for (const item of existing) {
    if (item.kind !== "login") continue;
    for (const host of item.target.hosts) {
      const key = loginKey(host, item.target.username);
      if (!keptByLogin.has(key)) keptByLogin.set(key, item);
    }
  }
  const takenNames = new Set(existing.map(({ name }) => nameKey(name)));
  const met = new Map<string, Line[]>();
  for (const [key, line] of lines) {
    const item = keptByLogin.get(key);
    if (item) {
      const earlier = met.get(item.id);
      if (earlier) earlier.push(line);
      else {
        const first = [line];
        met.set(item.id, first);
        sorted.kept.push({ item, lines: first });
      }
      continue;
    }
    const name = newItemName(line, takenNames);
    takenNames.add(nameKey(name));
    sorted.added.push({ name, host: line.host, username: line.username, password: line.password });
  }
  return sorted;
}

/** `held`: the kept passwords by item id. One that could not be read is absent and counts as different, so the import writes it. */
export function settleVaultImport({ kept, ...sorted }: SortedVaultImport, held: ReadonlyMap<string, HiddenText>): VaultImportPlan {
  const plan: VaultImportPlan = { ...sorted, updates: [], unchanged: [] };
  for (const { item, lines } of kept) {
    plan.merged += lines.length - 1;
    const password = held.get(item.id)?.reveal();
    const same = password === undefined ? undefined : lines.find((line) => sameText(line.password.reveal(), password));
    if (same) {
      plan.unchanged.push({ name: item.name, host: same.host, username: same.username });
      continue;
    }
    const latest = lines.reduce((best, line) => (line.recency >= best.recency ? line : best));
    plan.updates.push({ itemId: item.id, name: item.name, host: latest.host, username: latest.username, password: latest.password });
  }
  return plan;
}

/** The site's host when the Vault can keep the login, otherwise why not. */
function checkLogin(url: string, username: string, password: string): { host: string } | { reason: VaultImportSkipReason } {
  if (password === "") return { reason: "emptyPassword" };
  if (isLongerThan(password, PASSWORD_MAX)) return { reason: "passwordTooLong" };
  const site = hostOfAddress(url);
  if ("reason" in site) return site;
  if (isLongerThan(username, VAULT_LIMITS.usernameMax)) return { reason: "usernameTooLong" };
  if (/[\u0000-\u001f\u007f]/u.test(username)) return { reason: "usernameInvalid" };
  return site;
}

/** The host of a saved address. A bare host reads as the https site. Stricter than `normalizeVaultHost`: nothing is turned into punycode. */
export function hostOfAddress(address: string): { host: string } | { reason: "notHTTPS" | "invalidHost" } {
  let text = trimmed(address);
  const scheme = text.indexOf("://");
  if (scheme >= 0) {
    if (text.slice(0, scheme).toLowerCase() !== "https") return { reason: "notHTTPS" };
    text = text.slice(scheme + 3);
  }
  const host = text.split(/[/?#]/u, 1)[0]!.toLowerCase().replace(/\.$/u, "");
  const labels = host.split(".");
  const isHostName = host.length <= VAULT_LIMITS.hostMax && labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label));
  // `192.168.0.1` reads as a name; no top-level domain is all digits.
  if (!isHostName || labels.length < 2 || /^\d+$/u.test(labels.at(-1)!)) return { reason: "invalidHost" };
  return { host };
}

// MARK: Names of new items

/** Letter by letter: JavaScript writes a final sigma at the end of a word, Swift does not. */
const lowercased = (text: string): string => Array.from(text, (letter) => letter.toLowerCase()).join("");
const nameKey = (name: string): string => lowercased(trimmed(name.normalize("NFC"))).normalize("NFC");

/** The file's name or the host; when taken, `host (username)`; when that is taken too, or there is no user name, a number after it. */
function newItemName({ name, host, username }: Line, taken: ReadonlySet<string>): string {
  const isTaken = (candidate: string): boolean => taken.has(nameKey(candidate));
  const base = fitName(trimmed((name || host).normalize("NFC")), VAULT_LIMITS.nameMax);
  if (!isTaken(base)) return base;
  const withUser = username === "" ? base : fitName(trimmed(`${host} (${username})`.normalize("NFC")), VAULT_LIMITS.nameMax);
  if (!isTaken(withUser)) return withUser;
  for (let number = 2; ; number += 1) {
    const suffix = ` ${number}`;
    const candidate = fitName(withUser, VAULT_LIMITS.nameMax - suffix.length) + suffix;
    if (!isTaken(candidate)) return candidate;
  }
}
const fitName = (text: string, limit: number): string => (isLongerThan(text, limit) ? trimmed(characters(text).slice(0, limit).join("")) : text);
