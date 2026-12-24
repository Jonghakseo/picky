/**
 * Words shared by the panels. Keys are the Mac catalog's; a count picks between its two plural forms, both named here so a
 * page's build finds them. Keys whose text names the Mac (Finder, the Command key) are listed in tools/hud-panels-harness/README.md:
 * the page that hosts the panels replaces them.
 */
import { t } from "../i18n";

export { currentLocale, t } from "../i18n";

const n = (count: number, one: string, other: string, ...more: string[]): string => t(count === 1 ? one : other, count, ...more);

export const counted = {
  lines: (count: number) => n(count, "hud.toolCall.fact.lines.one", "hud.toolCall.fact.lines.other"),
  matches: (count: number) => n(count, "hud.toolCall.fact.matches.one", "hud.toolCall.fact.matches.other"),
  items: (count: number) => n(count, "hud.toolCall.fact.items.one", "hud.toolCall.fact.items.other"),
  answers: (count: number) => n(count, "hud.toolCall.fact.answers.one", "hud.toolCall.fact.answers.other"),
  results: (count: number) => n(count, "hud.toolCall.fact.results.one", "hud.toolCall.fact.results.other"),
  firstMatches: (count: number) => n(count, "hud.toolCall.note.firstMatchesOnly.one", "hud.toolCall.note.firstMatchesOnly.other"),
  firstItems: (count: number) => n(count, "hud.toolCall.note.firstItemsOnly.one", "hud.toolCall.note.firstItemsOnly.other"),
  linesLeftOut: (count: number) => n(count, "hud.toolCall.note.outputTrimmed.one", "hud.toolCall.note.outputTrimmed.other"),
  moreCommandLines: (count: number) => n(count, "hud.toolCall.panel.commandMore.one", "hud.toolCall.panel.commandMore.other"),
  thoughts: (count: number) => n(count, "hud.workProcess.thoughtCount.one", "hud.workProcess.thoughtCount.other"),
  toolCalls: (count: number) => n(count, "hud.activity.summary.toolCount.one", "hud.activity.summary.toolCount.other"),
  moreTools: (count: number) => n(count, "hud.workProcess.moreTools.one", "hud.workProcess.moreTools.other"),
  usedIn: (seconds: number) => n(seconds, "vault.notice.countdown.one", "vault.notice.countdown.other"),
};
