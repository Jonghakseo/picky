import { HiddenText } from "./vault-import-hidden.js";

/**
 * Reads the file a password manager exports (docs/vault-implementation.md 11.2), as `Picky/Vault/Import/PickyVaultCSVReader.swift`
 * does: RFC 4180, a byte order mark, and the columns found by their names in the first line, so another manager's file reads as well
 * when its columns are named alike.
 */

export interface VaultImportCandidate {
  /** The address as saved, or a bare host written without a scheme. */
  url: string;
  username: string;
  password: HiddenText;
  /** What the file calls the login. */
  name?: string;
  /** The row's place in the file. Of two rows for one site and user name the later one counts. */
  recency: number;
}

/** The space Swift trims (`CharacterSet.whitespacesAndNewlines`). `String.trim` takes a byte order mark too and leaves U+0085 and U+200B. */
const SPACE = "[\\t-\\r \\u0085\\u00a0\\u1680\\u2000-\\u200b\\u2028\\u2029\\u202f\\u205f\\u3000]+";
const AROUND = new RegExp(`^${SPACE}|${SPACE}$`, "gu");
export const trimmed = (text: string): string => text.replace(AROUND, "");

/** The logins in file order, or undefined when the file is not UTF-8 text or has no `url` or no `password` column. */
export function readVaultCsv(bytes: Uint8Array): VaultImportCandidate[] | undefined {
  let text: string;
  // The decoder drops one byte order mark, as Swift's does; a file saved twice by a careless tool has another.
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
  const [header, ...rows] = csvRecords(text.startsWith("\ufeff") ? text.slice(1) : text);
  const names = header?.map((name) => trimmed(name).toLowerCase()) ?? [];
  const column = (name: string): number | undefined => (names.includes(name) ? names.indexOf(name) : undefined);
  const url = column("url");
  const password = column("password");
  if (url === undefined || password === undefined) return undefined;
  const username = column("username");
  const name = column("name") ?? column("title");
  return rows.flatMap((row, recency): VaultImportCandidate[] => {
    // A blank line reads as one empty field.
    if (row.every((field) => field === "")) return [];
    const field = (index: number | undefined): string => (index === undefined ? undefined : row[index]) ?? "";
    const called = trimmed(field(name));
    return [{ url: trimmed(field(url)), username: field(username), password: new HiddenText(field(password)), ...(called ? { name: called } : {}), recency }];
  });
}

function csvRecords(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let isQuoted = false;
  let hasStarted = false;
  const endField = (): void => {
    record.push(field);
    field = "";
    hasStarted = false;
  };
  const endRecord = (): void => {
    endField();
    records.push(record);
    record = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (isQuoted) {
      if (character !== '"') field += character;
      else if (text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else isQuoted = false;
    } else if (character === '"' && !hasStarted) {
      isQuoted = true;
      hasStarted = true;
    } else if (character === ",") endField();
    else if (character === "\r" || character === "\n") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      endRecord();
    } else {
      field += character;
      hasStarted = true;
    }
  }
  // The last line may end without a line break.
  if (hasStarted || record.length > 0) endRecord();
  return records;
}
