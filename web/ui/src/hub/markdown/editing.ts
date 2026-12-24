/** Edits of the Markdown editor (`PickyMarkdownEditing.swift`). Each is one replacement and the selection after it. */
import { markerText, parseLine, type ListMarker } from "./document";

export interface Selection {
  start: number;
  end: number;
}

export interface MarkdownEdit {
  /** The part of the old text to replace. */
  range: Selection;
  replacement: string;
  /** In the new text. */
  selection: Selection;
}

export type LineStyle = "heading" | "bullet" | "task";

export const applyEdit = (text: string, { range, replacement }: MarkdownEdit): string => text.slice(0, range.start) + replacement + text.slice(range.end);

const caret = (at: number): Selection => ({ start: at, end: at });

/** Makes the selection bold, or plain when it is bold. Without one the caret goes between `****`. */
export function toggleBold(text: string, selection: Selection): MarkdownEdit {
  const { start, end } = selection;
  if (start === end) return { range: selection, replacement: "****", selection: caret(start + 2) };
  const selected = text.slice(start, end);
  if (start >= 2 && text.slice(start - 2, start) === "**" && text.slice(end, end + 2) === "**") {
    return { range: { start: start - 2, end: end + 2 }, replacement: selected, selection: { start: start - 2, end: end - 2 } };
  }
  if (selected.length >= 4 && selected.startsWith("**") && selected.endsWith("**")) {
    return { range: selection, replacement: selected.slice(2, -2), selection: { start, end: end - 4 } };
  }
  return { range: selection, replacement: `**${selected}**`, selection: { start: start + 2, end: end + 2 } };
}

const headingPrefix = (line: string): string | undefined => /^#{1,6} +/.exec(line)?.[0];
const words = (line: string): string => line.slice(prefixOf(line).length);

/** Everything before the words: the indent and the marker, or the hashes. */
function prefixOf(line: string): string {
  const heading = headingPrefix(line);
  if (heading !== undefined) return heading;
  const parsed = parseLine(line);
  return parsed.marker ? line.slice(0, line.length - parsed.content.length) : parsed.indent;
}

function hasStyle(style: LineStyle, line: string): boolean {
  return style === "heading" ? headingPrefix(line) !== undefined : parseLine(line).marker?.kind === style;
}

function styled(style: LineStyle, line: string): string {
  if (style === "heading") return `## ${words(line)}`;
  const { indent, marker, symbol } = parseLine(line);
  const kept = marker && marker.kind !== "ordered" ? symbol : "-";
  return indent + markerText(style === "bullet" ? { kind: "bullet" } : { kind: "task", isDone: false }, kept) + words(line);
}

function plain(line: string): string {
  return headingPrefix(line) === undefined ? parseLine(line).indent + words(line) : words(line);
}

/** The whole lines a selection touches, without the last line break. One that ends right after a break does not take the next line. */
function lineBlock(text: string, { start, end }: Selection): Selection {
  const last = end > start && text[end - 1] === "\n" ? end - 1 : end;
  const stop = text.indexOf("\n", last);
  return { start: text.lastIndexOf("\n", start - 1) + 1, end: stop < 0 ? text.length : stop };
}

/** Turns the selected lines into headings, bullets or check boxes, and back when all of them already are. */
export function toggleStyle(style: LineStyle, text: string, selection: Selection): MarkdownEdit {
  const range = lineBlock(text, selection);
  const lines = text.slice(range.start, range.end).split("\n");
  const isAlone = lines.length === 1;
  const counted = isAlone ? lines : lines.filter((line) => line.trim() !== "");
  const isRemoving = counted.length > 0 && counted.every((line) => hasStyle(style, line));
  const changed = lines.map((line) => (!isAlone && line.trim() === "" ? line : isRemoving ? plain(line) : styled(style, line)));
  const replacement = changed.join("\n");
  if (selection.start !== selection.end || !isAlone) return { range, replacement, selection: { start: range.start, end: range.start + replacement.length } };
  // The caret keeps its place in the words; one inside the old marker lands after the new one.
  const inWords = Math.max(0, selection.start - range.start - prefixOf(lines[0]!).length);
  return { range, replacement, selection: caret(range.start + prefixOf(changed[0]!).length + inWords) };
}

const outdented = (line: string): string => line.replace(/^(?:\t| {1,2})/, "");

/**
 * Return in a list item starts the next one; on an empty item it ends the list: a nested item moves out a level, a top one loses
 * its marker. Undefined lets the browser break the line.
 */
export function newline(text: string, selection: Selection): MarkdownEdit | undefined {
  const { start } = lineBlock(text, caret(selection.start));
  const { end } = lineBlock(text, caret(selection.start));
  const line = text.slice(start, end);
  const { indent, level, marker, symbol, content } = parseLine(line);
  if (!marker || selection.start - start < prefixOf(line).length) return undefined;
  if (content.trim() === "" && selection.start === selection.end) {
    const replacement = level > 0 ? outdented(line) : "";
    return { range: { start, end }, replacement, selection: caret(start + replacement.length) };
  }
  const next: ListMarker = marker.kind === "ordered" ? { kind: "ordered", number: marker.number + 1 } : marker.kind === "task" ? { kind: "task", isDone: false } : marker;
  const inserted = `\n${indent}${markerText(next, symbol)}`;
  return { range: selection, replacement: inserted, selection: caret(selection.start + inserted.length) };
}

/** Tab moves the selected list items in a level, Shift-Tab out. Undefined when a line is no list item: Tab then moves the focus. */
export function indented(text: string, selection: Selection, isOutdent: boolean): MarkdownEdit | undefined {
  const range = lineBlock(text, selection);
  const lines = text.slice(range.start, range.end).split("\n");
  const isItem = (line: string): boolean => parseLine(line).marker !== undefined;
  if (!lines.some(isItem) || !lines.every((line) => line.trim() === "" || isItem(line))) return undefined;
  const replacement = lines.map((line) => (!isItem(line) ? line : isOutdent ? outdented(line) : `  ${line}`)).join("\n");
  if (selection.start === selection.end && lines.length === 1) {
    return { range, replacement, selection: caret(Math.max(range.start, selection.start + replacement.length - lines[0]!.length)) };
  }
  return { range, replacement, selection: { start: range.start, end: range.start + replacement.length } };
}

/** Writes a recording time: a new item on an empty line, else where the caret is. */
export function insertTime(time: string, text: string, selection: Selection): MarkdownEdit {
  const range = lineBlock(text, caret(selection.start));
  if (selection.start === selection.end && text.slice(range.start, range.end).trim() === "") {
    const replacement = `- ${time} `;
    return { range, replacement, selection: caret(range.start + replacement.length) };
  }
  return { range: selection, replacement: `${time} `, selection: caret(selection.start + time.length + 1) };
}
