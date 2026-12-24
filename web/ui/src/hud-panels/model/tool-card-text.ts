/** The words of a tool call's card (Picky/HUD/ToolHistory/PickyToolCallCardText.swift). */
import type { SymbolName } from "../../icon/Icon";
import { counted, t } from "../copy";
import type { ToolCard, ToolCardFact, ToolCardIcon, ToolCardNote, ToolCardPlaceholder, ToolCardTitle } from "./tool-card";

export function titleText(title: ToolCardTitle): string {
  switch (title.kind) {
    case "text": return title.text;
    case "todoUpdated": return t("hud.toolCall.title.todoUpdated");
    case "question": return t("hud.toolCall.title.question");
    case "script": {
      const [first] = title.calls;
      if (first === undefined) return t("hud.toolCall.title.script");
      return title.calls.length === 1 ? t("hud.toolCall.title.scriptCall", first) : t("hud.toolCall.title.scriptCalls", first, title.calls.length - 1);
    }
  }
}

export type FactTone = "secondary" | "destructive" | "info" | "added" | "removed";
export interface FactMark { text: string; tone: FactTone }

/** One fact can read as two marks (`+3` and `−1`), each in its own color. */
export function factMarks(fact: ToolCardFact): FactMark[] {
  const mark = (text: string, tone: FactTone = "secondary"): FactMark[] => [{ text, tone }];
  switch (fact.kind) {
    case "exitCode": return mark(t("hud.toolCall.fact.exitCode", fact.code), "destructive");
    case "aborted": return mark(t("hud.toolCall.fact.aborted"), "destructive");
    case "timedOut": return mark(fact.seconds === undefined ? t("hud.toolCall.fact.timedOut") : t("hud.toolCall.fact.timedOutAfter", fact.seconds), "destructive");
    case "failed": return mark(t("hud.conversation.status.failed"), "destructive");
    case "lines": return mark(counted.lines(fact.count));
    case "readRange": return mark(fact.total === undefined ? t("hud.toolCall.fact.readRange", fact.start, fact.end) : t("hud.toolCall.fact.readRangeOfTotal", fact.start, fact.end, fact.total));
    case "image": return mark(fact.type === "" ? t("hud.toolCall.fact.imageUnknown") : t("hud.toolCall.fact.image", fact.type));
    case "background": return mark(fact.run === undefined ? t("hud.toolCall.fact.background") : t("hud.toolCall.fact.backgroundRun", fact.run), "info");
    case "matches": return mark(counted.matches(fact.count));
    case "items": return mark(counted.items(fact.count));
    case "progress": return mark(t("hud.toolCall.fact.progress", fact.done, fact.total));
    case "diff": return [{ text: `+${fact.added}`, tone: "added" }, { text: `\u2212${fact.removed}`, tone: "removed" }];
    case "answers": return mark(counted.answers(fact.count));
    case "results": return mark(counted.results(fact.count));
  }
}

export function placeholderText(placeholder: ToolCardPlaceholder): string {
  switch (placeholder) {
    case "noOutput": return t("hud.toolCall.placeholder.noOutput");
    case "noMatches": return t("hud.toolCall.placeholder.noMatches");
    case "runsInBackground": return t("hud.toolCall.placeholder.runsInBackground");
    case "dismissed": return t("hud.toolCall.placeholder.dismissed");
    case "emptyFolder": return t("hud.toolCall.placeholder.emptyFolder");
  }
}

export function noteText(note: ToolCardNote): string {
  switch (note.kind) {
    case "outputTrimmed": return counted.linesLeftOut(note.skippedLines);
    case "firstMatchesOnly": return counted.firstMatches(note.count);
    case "firstItemsOnly": return counted.firstItems(note.count);
    case "lineTooLong": return t("hud.toolCall.note.lineTooLong", note.line);
  }
}

export function subjectText(card: ToolCard): string | undefined {
  return card.subject !== undefined && card.icon === "agent" ? t("hud.toolCall.subject.agent", card.subject) : card.subject;
}

export const commandSection = (card: ToolCard): string => (card.commandIsShell ? t("hud.toolCall.section.command") : t("hud.toolCall.section.code"));

export function bodySection(card: ToolCard): string | undefined {
  switch (card.body.kind) {
    case "none": return undefined;
    case "code": return card.icon === "read" ? t("hud.toolCall.section.content") : card.icon === "write" ? t("hud.toolCall.section.written") : t("hud.toolCall.section.output");
    case "prose": return card.icon === "agent" ? t("hud.toolCall.section.task") : t("hud.toolCall.section.result");
    case "diff": return t("hud.toolCall.section.changes");
    case "image": return t("hud.toolCall.section.image");
    case "checklist": return t("hud.toolCall.section.tasks");
    case "answers": return t("hud.toolCall.section.answers");
    case "list": return card.icon === "web" ? t("hud.toolCall.section.sources") : t("hud.toolCall.section.result");
    case "matches": return t("hud.toolCall.section.matches");
  }
}

export const CARD_SYMBOLS: Readonly<Record<ToolCardIcon, SymbolName>> = {
  terminal: "terminal", read: "doc.text", image: "photo", edit: "pencil", write: "square.and.pencil", search: "magnifyingglass", folder: "folder",
  checklist: "checklist", code: "curlybraces", agent: "person.2", question: "questionmark.bubble", web: "globe", memory: "brain", tool: "wrench.and.screwdriver",
};
