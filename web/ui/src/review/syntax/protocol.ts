/** What the page and the color worker say to each other. */
import type { LineKind } from "../model/types";
import type { SyntaxLanguage } from "./languages";
import type { PackedSpans } from "./layout";

export interface ColorRequest {
  readonly id: number;
  readonly language: SyntaxLanguage;
  readonly lines: readonly string[];
  readonly kinds?: readonly LineKind[];
}

export interface ColorAnswer {
  readonly id: number;
  readonly spans: PackedSpans;
}

/** What tools/syntax/build.mjs writes beside the worker: the parsers that ship, and each grammar's queries. */
export interface SyntaxManifest {
  readonly parsers: Readonly<Record<string, string>>;
  readonly grammars: Readonly<Record<string, { readonly highlights: string; readonly injections?: string }>>;
}
