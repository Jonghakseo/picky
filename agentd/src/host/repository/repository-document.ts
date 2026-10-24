// Turns an answer into the text the Host sends and the fingerprint a client compares on its next
// look (docs/multi-platform-plan.md decision 6): two reads of an unchanged repository must give the
// same fingerprint, so the text has a fixed shape. Object keys are sorted at every depth, and arrays
// keep the order of the document, which comes from git's output and never from the order commands
// finished in.

import { createHash } from "node:crypto";
import type { RepositoryDocument } from "./repository-types.js";

/** The whole answer may not pass this many bytes of JSON (the plan's 64 MiB, twice the largest measured diff). */
export const MAX_DOCUMENT_BYTES = 64 * 1024 * 1024;

export interface SerializedRepositoryDocument {
  /** The document that was serialized: the input, or a `resultTooLarge` error in its place. */
  document: RepositoryDocument;
  text: string;
  /** sha256, in hex, of `text`. */
  fingerprint: string;
}

export function serializeRepositoryDocument(document: RepositoryDocument, maxBytes: number = MAX_DOCUMENT_BYTES): SerializedRepositoryDocument {
  const text = canonicalJson(document);
  const size = Buffer.byteLength(text);
  if (size <= maxBytes) return { document, text, fingerprint: sha256(text) };
  const tooLarge: RepositoryDocument = {
    kind: document.kind,
    error: { code: "resultTooLarge", message: `the answer is ${size} bytes, over the ${maxBytes} byte limit` },
  };
  const tooLargeText = canonicalJson(tooLarge);
  return { document: tooLarge, text: tooLargeText, fingerprint: sha256(tooLargeText) };
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** JSON with every object's keys in code-unit order and `undefined` members left out. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const members: string[] = [];
    for (const key of Object.keys(record).sort()) {
      const member = record[key];
      if (member === undefined) continue;
      members.push(`${JSON.stringify(key)}:${canonicalJson(member)}`);
    }
    return `{${members.join(",")}}`;
  }
  return JSON.stringify(value);
}
