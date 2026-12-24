/** Reading the JSON a tool call was recorded with. Swift: `parseArgs`, `prettyJSON`, `firstLine` in PickyToolHistoryEntry.swift and PickyToolCallCard.swift. */

export type JsonObject = Record<string, unknown>;

export function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseJson(text: string | undefined): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** The object a JSON text holds; empty for anything else, such as a preview cut in the middle. */
export function jsonObject(text: string | undefined): JsonObject {
  const value = parseJson(text);
  return isObject(value) ? value : {};
}

/** A list of objects, or undefined when any entry is something else (`as? [[String: Any]]`). */
export function objectList(value: unknown): JsonObject[] | undefined {
  return Array.isArray(value) && value.every(isObject) ? value : undefined;
}

export const stringOf = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
export const integerOf = (value: unknown): number | undefined => (typeof value === "number" && Number.isInteger(value) ? value : undefined);

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
}

export function prettyJson(text: string | undefined): string | undefined {
  const value = parseJson(text);
  return value === undefined ? undefined : JSON.stringify(sorted(value), null, 2);
}

/** The first line with something on it, runs of blanks as one. */
export function firstLine(text: string): string {
  return text.split(/\r\n|[\n\r]/).map((line) => line.trim()).find(Boolean)?.replace(/\s+/g, " ") ?? "";
}
