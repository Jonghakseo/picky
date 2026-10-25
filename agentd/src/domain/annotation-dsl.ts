import { ANNOTATION_STEP_PATTERN, ANNOTATION_TEXT_MAX_LENGTH, type AnnotationInput } from "./annotation-validation.js";
import { parseAnnotationSvgPath } from "./annotation-svg-path.js";

const KNOWN_VERBS = ["RECT", "LINE", "PATH", "TARGET", "HOVER", "STEP", "SCREEN"] as const;
/**
 * Verbs Picky no longer renders. They stay recognizable so a stale tag from an older
 * transcript is dropped instead of leaking raw DSL into the spoken reply.
 */
const RETIRED_VERBS = ["TEXT"] as const;
type KnownVerb = typeof KNOWN_VERBS[number];
export type AnnotationDslVisualVerb = Exclude<KnownVerb, "SCREEN">;

/** Matches a complete DSL opener; partial openers are handled incrementally below. */
export const ANNOTATION_DSL_TAG_OPEN_PATTERN = /^\[\s*([A-Za-z]+)\s*:/;
/** A `STEP` has no spot to point at, so any geometry or decoration means the model meant another verb. */
const STEP_FORBIDDEN_KEYS = ["x", "y", "w", "h", "x1", "y1", "x2", "y2", "d", "text", "replaceText", "spotlight"] as const;
const knownVerbSet = new Set<string>(KNOWN_VERBS);
const retiredVerbSet = new Set<string>(RETIRED_VERBS);
const HEAL_ORDER = [
  "verb case/whitespace",
  "argument spacing/separator",
  "smart quotes",
  "unquoted single-token label",
  "numeric px unit",
  "rounded float",
  "SVG path normalized",
  "boolean value",
  "duplicate key last-wins",
  "unknown key ignored",
  "invalid step ignored",
] as const;
type HealReason = typeof HEAL_ORDER[number];

export interface AnnotationDslAnnotationTag {
  kind: "annotation";
  annotation: AnnotationInput;
  screenId?: string;
}

export interface AnnotationDslScreenTag {
  kind: "screen";
  screenId: string;
}

export type AnnotationDslTag = AnnotationDslAnnotationTag | AnnotationDslScreenTag;

export type AnnotationDslStreamItem =
  | { kind: "text"; text: string }
  | { kind: "visualBoundary"; verb: AnnotationDslVisualVerb }
  | { kind: "tag"; tag: AnnotationDslTag };

export interface AnnotationDslParseResult {
  cleanText: string;
  completedTags: AnnotationDslTag[];
  streamItems: AnnotationDslStreamItem[];
  droppedTags: string[];
  /** Deterministic per-tag healing summaries for the caller's debug log. */
  healedTags: string[];
}

interface ParsedValue {
  value: string;
  quoted: boolean;
  bare?: boolean;
}

interface ParsedArguments {
  values: Record<string, ParsedValue>;
  heals: Set<HealReason>;
}

/**
 * Incrementally removes Picky visual-overlay DSL tags from assistant text. It intentionally
 * retains only a possible tag prefix between feeds, so normal prose is forwarded immediately.
 */
export class AnnotationDslParser {
  private pending = "";
  private pendingVisualBoundaryVerb?: AnnotationDslVisualVerb;
  private screenId?: string;
  private tagSequence = 0;
  /** A guide reply carries one `TARGET`, `HOVER`, or `STEP`; later ones in the same reply are dropped. */
  private guideTagAccepted = false;

  // eslint-disable-next-line complexity -- Incremental opener ownership and tag healing must share one ordered parser loop.
  feed(delta: string): AnnotationDslParseResult {
    const source = this.pending + delta;
    const previouslyEmittedBoundaryVerb = this.pendingVisualBoundaryVerb;
    this.pending = "";
    this.pendingVisualBoundaryVerb = undefined;
    const completedTags: AnnotationDslTag[] = [];
    const streamItems: AnnotationDslStreamItem[] = [];
    const droppedTags: string[] = [];
    const healedTags: string[] = [];
    let cleanText = "";
    let cursor = 0;
    const appendText = (text: string): void => {
      if (!text) return;
      cleanText += text;
      const previous = streamItems.at(-1);
      if (previous?.kind === "text") previous.text += text;
      else streamItems.push({ kind: "text", text });
    };

    while (cursor < source.length) {
      const open = source.indexOf("[", cursor);
      if (open < 0) {
        appendText(source.slice(cursor));
        break;
      }
      appendText(source.slice(cursor, open));
      const remainder = source.slice(open);
      const opener = remainder.match(ANNOTATION_DSL_TAG_OPEN_PATTERN);
      if (!opener) {
        if (isPartialKnownOpener(remainder)) {
          this.pending = remainder;
          break;
        }
        appendText("[");
        cursor = open + 1;
        continue;
      }

      const rawVerb = opener[1]!;
      const verb = rawVerb.toUpperCase();
      const visualVerb = isVisualVerb(verb) ? verb : undefined;
      const boundaryAlreadyEmitted = open === 0 && visualVerb === previouslyEmittedBoundaryVerb;
      if (visualVerb && !boundaryAlreadyEmitted) {
        streamItems.push({ kind: "visualBoundary", verb: visualVerb });
      }

      const close = findTagClose(source, open + opener[0].length);
      if (close === undefined) {
        this.pending = remainder;
        this.pendingVisualBoundaryVerb = visualVerb;
        break;
      }

      const body = source.slice(open + opener[0].length, close);
      if (retiredVerbSet.has(verb)) {
        droppedTags.push(`retired verb ${verb}`);
      } else if (!knownVerbSet.has(verb)) {
        droppedTags.push(`unknown verb ${verb}`);
      } else if (hasNestedUnquotedBracket(body)) {
        droppedTags.push(`nested tag in ${verb}`);
      } else {
        const knownVerb = verb as KnownVerb;
        const heals = new Set<HealReason>();
        if (opener[0] !== `[${verb}:` || /\s$/.test(body)) heals.add("verb case/whitespace");
        const parsed = this.parseTag(knownVerb, body, heals);
        if (parsed.tag && isGuideVerb(knownVerb) && this.guideTagAccepted) {
          droppedTags.push(`extra ${verb} tag: only one TARGET, HOVER, or STEP per reply`);
        } else if (parsed.tag) {
          if (isGuideVerb(knownVerb)) this.guideTagAccepted = true;
          completedTags.push(parsed.tag);
          streamItems.push({ kind: "tag", tag: parsed.tag });
          const summary = healingSummary(knownVerb, heals);
          if (summary) healedTags.push(summary);
        } else {
          droppedTags.push(parsed.error ?? `malformed ${verb} tag`);
        }
      }
      cursor = close + 1;
    }

    // Removing an inline tag between prose tokens must not leave a visibly doubled space.
    // Preserve a separator when this delta ends after a tag and its trailing space: the next
    // streamed delta may begin with the next word, so trimEnd would join those words.
    if (completedTags.length > 0 || droppedTags.length > 0) {
      cleanText = cleanText.replace(/[ \t]{2,}/g, " ");
      if (!cleanText.trim()) cleanText = "";
      else if (/\]$/.test(source)) cleanText = cleanText.trimEnd();
    }
    return { cleanText, completedTags, streamItems, droppedTags, healedTags };
  }

  finish(): AnnotationDslParseResult {
    if (!this.pending) return emptyResult();
    this.pending = "";
    this.pendingVisualBoundaryVerb = undefined;
    return { cleanText: "", completedTags: [], streamItems: [], droppedTags: ["unclosed DSL tag at turn end"], healedTags: [] };
  }

  reset(): void {
    this.pending = "";
    this.pendingVisualBoundaryVerb = undefined;
    this.screenId = undefined;
    this.tagSequence = 0;
    this.guideTagAccepted = false;
  }

  // eslint-disable-next-line complexity -- The parser keeps grammar validation and healing decisions together so malformed tags cannot be partially accepted.
  private parseTag(verb: KnownVerb, body: string, heals: Set<HealReason>): { tag?: AnnotationDslTag; error?: string } {
    const parsedArgs = parseNamedArguments(body);
    if (!parsedArgs) return { error: `malformed ${verb} arguments` };
    for (const heal of parsedArgs.heals) heals.add(heal);
    const args = parsedArgs.values;
    for (const [key, value] of Object.entries(args)) {
      if (value.bare && key !== "spotlight") {
        delete args[key];
        heals.add("unknown key ignored");
      } else if (!allowedKeysFor(verb).has(key)) {
        heals.add("unknown key ignored");
      }
    }

    if (verb === "SCREEN") {
      const screenId = args.id?.value.trim();
      if (!screenId) return { error: "SCREEN requires id" };
      this.screenId = screenId;
      return { tag: { kind: "screen", screenId } };
    }

    const label = optionalText(args, "label", heals);
    if (label === null) return { error: `${verb} has invalid label` };
    const screenId = this.screenId;
    const coordinate = (key: string): number | undefined => finiteNumber(args[key], heals);
    const required = (...keys: string[]): Record<string, number> | undefined => {
      const fields: Record<string, number> = {};
      for (const key of keys) {
        const value = coordinate(key);
        if (value === undefined) return undefined;
        fields[key] = value;
      }
      return fields;
    };

    const spotlight = verb === "RECT" || verb === "LINE"
      ? optionalBoolean(args, "spotlight", heals)
      : undefined;
    if (spotlight === null) return { error: `${verb} has invalid spotlight` };

    let annotation: AnnotationInput | undefined;
    switch (verb) {
      case "RECT": {
        const fields = required("x", "y", "w", "h");
        if (!fields) return { error: "RECT requires x, y, w, and h" };
        const hasText = "text" in args;
        const text = hasText ? calloutText(args.text, heals) : undefined;
        // A provided body that fails validation drops the whole tag: a bare rectangle would
        // silently lose the translation the agent meant to show.
        if (hasText && !text) return { error: `RECT text must be 1 to ${ANNOTATION_TEXT_MAX_LENGTH} characters` };
        const hasReplaceText = "replaceText" in args;
        const replaceText = hasReplaceText ? calloutText(args.replaceText, heals) : undefined;
        if (hasReplaceText && !replaceText) {
          return { error: `RECT replaceText must be 1 to ${ANNOTATION_TEXT_MAX_LENGTH} characters` };
        }
        annotation = {
          ...this.annotationBase("rect", label),
          ...fields,
          ...(spotlight === undefined ? {} : { spotlight }),
          ...(text === undefined ? {} : { text }),
          ...(replaceText === undefined ? {} : { replaceText }),
        };
        break;
      }
      case "TARGET":
      case "HOVER": {
        const fields = required("x", "y", "w", "h");
        if (!fields) return { error: `${verb} requires x, y, w, and h` };
        const step = optionalStep(args, heals);
        annotation = {
          ...this.annotationBase(verb === "TARGET" ? "target" : "hover", label),
          ...fields,
          ...(step === undefined ? {} : { step }),
        };
        break;
      }
      case "STEP": {
        // A step with no spot to click (scroll, type, switch apps): only the pill is shown.
        const forbidden = STEP_FORBIDDEN_KEYS.find((key) => key in args);
        if (forbidden) return { error: `STEP does not support ${forbidden}` };
        const step = optionalStep(args, heals);
        annotation = { ...this.annotationBase("step", label), ...(step === undefined ? {} : { step }) };
        break;
      }
      case "LINE": {
        const fields = required("x1", "y1", "x2", "y2");
        if (!fields) return { error: "LINE requires x1, y1, x2, and y2" };
        annotation = { ...this.annotationBase("line", label), ...fields, ...(spotlight === undefined ? {} : { spotlight }) };
        break;
      }
      case "PATH": {
        const pathData = args.d;
        if (!pathData?.quoted || !pathData.value.trim() || pathData.value.length > 4_096) {
          return { error: "PATH requires quoted d data" };
        }
        const parsedPath = parseAnnotationSvgPath(pathData.value);
        if (!parsedPath) return { error: "PATH has invalid or unsupported path data" };
        if (parsedPath.normalized) heals.add("SVG path normalized");
        if (parsedPath.rounded) heals.add("rounded float");
        annotation = { ...this.annotationBase("path", label), commands: parsedPath.commands };
        break;
      }
      default:
        return { error: `unsupported ${verb} tag` };
    }
    return { tag: { kind: "annotation", annotation, ...(screenId ? { screenId } : {}) } };
  }

  private annotationBase(shape: AnnotationInput["shape"], label: string | undefined): Pick<AnnotationInput, "id" | "shape" | "label"> {
    this.tagSequence += 1;
    return { id: `dsl-${this.tagSequence}`, shape, ...(label === undefined ? {} : { label }) };
  }
}

function emptyResult(): AnnotationDslParseResult {
  return { cleanText: "", completedTags: [], streamItems: [], droppedTags: [], healedTags: [] };
}

function healingSummary(verb: KnownVerb, heals: ReadonlySet<HealReason>): string | undefined {
  const reasons = HEAL_ORDER.filter((reason) => heals.has(reason));
  return reasons.length > 0 ? `${verb}: ${reasons.join(", ")}` : undefined;
}

function allowedKeysFor(verb: KnownVerb): ReadonlySet<string> {
  switch (verb) {
    case "RECT": return new Set(["x", "y", "w", "h", "label", "spotlight", "text", "replaceText"]);
    case "LINE": return new Set(["x1", "y1", "x2", "y2", "label", "spotlight"]);
    case "PATH": return new Set(["d", "label"]);
    case "TARGET":
    case "HOVER": return new Set(["x", "y", "w", "h", "label", "step"]);
    case "STEP": return new Set(["label", "step"]);
    case "SCREEN": return new Set(["id"]);
  }
}

function isVisualVerb(value: string): value is AnnotationDslVisualVerb {
  return value === "RECT" || value === "LINE" || value === "PATH" || isGuideVerb(value);
}

function isGuideVerb(value: string): value is "TARGET" | "HOVER" | "STEP" {
  return value === "TARGET" || value === "HOVER" || value === "STEP";
}

function isPartialKnownOpener(value: string): boolean {
  const partial = value.match(/^\[\s*([A-Za-z]*)\s*$/)?.[1];
  if (partial === undefined) return false;
  const upper = partial.toUpperCase();
  return [...KNOWN_VERBS, ...RETIRED_VERBS].some((verb) => verb.startsWith(upper));
}

function findTagClose(source: string, start: number): number | undefined {
  let quoteEnd: string | undefined;
  let escaped = false;
  let nestedDepth = 0;
  for (let index = start; index < source.length; index += 1) {
    const character = source[index]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (quoteEnd) {
      if (character === quoteEnd) quoteEnd = undefined;
      continue;
    }
    quoteEnd = closingQuoteFor(character);
    if (character === "[") {
      nestedDepth += 1;
      continue;
    }
    if (character === "]") {
      if (nestedDepth === 0) return index;
      nestedDepth -= 1;
    }
  }
  return undefined;
}

function hasNestedUnquotedBracket(body: string): boolean {
  let quoteEnd: string | undefined;
  let escaped = false;
  for (const character of body) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      continue;
    }
    if (quoteEnd) {
      if (character === quoteEnd) quoteEnd = undefined;
      continue;
    }
    quoteEnd = closingQuoteFor(character);
    if (character === "[") return true;
  }
  return false;
}

function closingQuoteFor(character: string): string | undefined {
  if (character === '"') return '"';
  if (character === "“") return "”";
  if (character === "‘") return "’";
  return undefined;
}

// eslint-disable-next-line complexity -- This single-pass parser deliberately couples cursor movement with healing diagnostics for deterministic recovery.
function parseNamedArguments(body: string): ParsedArguments | undefined {
  const values: Record<string, ParsedValue> = {};
  const heals = new Set<HealReason>();
  let index = 0;
  while (index < body.length) {
    const beforeToken = index;
    while (/\s/.test(body[index] ?? "")) index += 1;
    if (index - beforeToken > 1 && index < body.length) heals.add("argument spacing/separator");
    if (index === body.length) break;

    if (body[index] === "," || body[index] === ";") {
      heals.add("argument spacing/separator");
      index += 1;
      while (/\s/.test(body[index] ?? "")) index += 1;
      if (index === body.length) break;
      if (body[index] === "," || body[index] === ";") return undefined;
    }

    const key = body.slice(index).match(/^[a-z][a-z0-9]*/i)?.[0];
    if (!key) return undefined;
    index += key.length;
    const beforeEquals = index;
    while (/\s/.test(body[index] ?? "")) index += 1;
    if (index > beforeEquals) heals.add("argument spacing/separator");
    if (body[index] !== "=") {
      if (values[key]) heals.add("duplicate key last-wins");
      values[key] = { value: "true", quoted: false, bare: true };
      continue;
    }
    index += 1;
    const afterEquals = index;
    while (/\s/.test(body[index] ?? "")) index += 1;
    if (index > afterEquals) heals.add("argument spacing/separator");

    const parsedValue = parseArgumentValue(body, index, heals);
    if (!parsedValue) return undefined;
    index = parsedValue.nextIndex;
    if (values[key]) heals.add("duplicate key last-wins");
    values[key] = parsedValue.value;
  }
  return { values, heals };
}

function parseArgumentValue(body: string, start: number, heals: Set<HealReason>): { value: ParsedValue; nextIndex: number } | undefined {
  const opener = body[start];
  const quoteEnd = opener ? closingQuoteFor(opener) : undefined;
  if (quoteEnd) {
    if (opener !== '"') heals.add("smart quotes");
    let index = start + 1;
    let value = "";
    while (index < body.length) {
      const character = body[index++]!;
      if (character === "\\") {
        const escaped = body[index++];
        if (escaped === undefined) return undefined;
        value += escaped === '"' || escaped === "\\" ? escaped : `\\${escaped}`;
        continue;
      }
      if (character === quoteEnd) {
        if (index < body.length && !/\s|,|;/.test(body[index]!)) return undefined;
        return { value: { value, quoted: true }, nextIndex: index };
      }
      value += character;
    }
    return undefined;
  }

  let index = start;
  while (index < body.length && !/\s|,|;/.test(body[index]!)) {
    if (body[index] === "[") return undefined;
    index += 1;
  }
  if (index === start) return undefined;
  return { value: { value: body.slice(start, index), quoted: false }, nextIndex: index };
}

function finiteNumber(value: ParsedValue | undefined, heals: Set<HealReason>): number | undefined {
  if (!value || value.quoted) return undefined;
  let raw = value.value;
  if (/px$/i.test(raw)) {
    raw = raw.slice(0, -2);
    heals.add("numeric px unit");
  }
  if (!/^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw)) return undefined;
  const number = Number(raw);
  if (!Number.isFinite(number)) return undefined;
  if (!Number.isInteger(number)) heals.add("rounded float");
  return Math.round(number);
}

function optionalBoolean(args: Record<string, ParsedValue>, key: string, heals: Set<HealReason>): boolean | undefined | null {
  const value = args[key];
  if (!value) return undefined;
  if (value.quoted) return null;
  const normalized = value.value.toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  if (["1", "yes", "on"].includes(normalized)) {
    heals.add("boolean value");
    return true;
  }
  if (["0", "no", "off"].includes(normalized)) {
    heals.add("boolean value");
    return false;
  }
  return null;
}

/** `step` is progress text like "2/3". Anything else is ignored; the tag still points at its target. */
function optionalStep(args: Record<string, ParsedValue>, heals: Set<HealReason>): string | undefined {
  const value = args.step;
  if (!value) return undefined;
  const step = value.value.trim();
  if (!ANNOTATION_STEP_PATTERN.test(step)) {
    heals.add("invalid step ignored");
    return undefined;
  }
  return step;
}

function optionalText(args: Record<string, ParsedValue>, key: string, heals: Set<HealReason>): string | undefined | null {
  if (!(key in args)) return undefined;
  const value = textValue(args[key], heals);
  if (value === null) return null;
  return value.trim() ? value : undefined;
}

/**
 * RECT `text` or `replaceText` body: quoted, trimmed, `\n` escapes become line breaks, never longer
 * than `ANNOTATION_TEXT_MAX_LENGTH` so the DSL and the validator agree.
 */
function calloutText(value: ParsedValue | undefined, heals: Set<HealReason>): string | undefined {
  if (!value) return undefined;
  const raw = value.quoted ? value.value.replace(/\\n/g, "\n") : textValue(value, heals);
  const text = raw?.trim();
  return text && text.length <= ANNOTATION_TEXT_MAX_LENGTH ? text : undefined;
}

function textValue(value: ParsedValue | undefined, heals: Set<HealReason>): string | null {
  if (!value) return null;
  if (!value.quoted) {
    if (!value.value || /[\s\[\]"'“”‘’]/.test(value.value)) return null;
    heals.add("unquoted single-token label");
  }
  return value.value.length <= 120 ? value.value : null;
}
