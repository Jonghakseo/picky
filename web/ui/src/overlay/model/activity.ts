/**
 * The lines of the activity card: `PickyMainActivityConcisePolicy`, `PickyMainActivityStack` and the presentation cache. What a step
 * works on is named by the room's policy (`room/policy/main-activity.ts`), which the phone shows one line of; stacking is the card's.
 */
import type { PickyMainActivity } from "@src/protocol";
import type { MarkName } from "../../icon/Mark";
import type { SymbolName } from "../../icon/Icon";
import { t } from "../../i18n";
import { mainActivityLine, mcpServerName, type MainActivityMark } from "../../room/policy/main-activity";
import { recoverStringValue } from "../../room/policy/presence";

/** An installed app's own icon (the shell finds it), another company's mark, or a symbol. */
export type ActivityIcon = { readonly app: string } | { readonly mark: MarkName; readonly isTinted: boolean } | { readonly symbol: SymbolName };

export interface ActivityLine {
  readonly kind: "step" | "pickle";
  readonly label: string;
  readonly detail?: string;
  readonly isRunning: boolean;
  readonly icon?: ActivityIcon;
  /** When the card first saw the call run, in the clock's seconds. */
  readonly since?: number;
}

const ICONS: Readonly<Record<MainActivityMark, ActivityIcon>> = {
  chrome: { app: "Google Chrome" },
  xcode: { app: "Xcode" },
  github: { mark: "github-logo", isTinted: true },
  sentry: { mark: "sentry-logo", isTinted: true },
  google: { mark: "google-logo", isTinted: false },
  gmail: { mark: "gmail-logo", isTinted: false },
  googleDocs: { mark: "google-docs-logo", isTinted: false },
  googleSheets: { mark: "google-sheets-logo", isTinted: false },
  googleDrive: { mark: "google-drive-logo", isTinted: false },
  notion: { mark: "notion-logo", isTinted: false },
  slack: { mark: "slack-logo", isTinted: false },
  jira: { mark: "jira-logo", isTinted: false },
  figma: { mark: "figma-logo", isTinted: false },
  docText: { symbol: "doc.text" },
  pencil: { symbol: "pencil" },
  globe: { symbol: "globe" },
  magnifyingGlass: { symbol: "magnifyingglass" },
  brain: { symbol: "brain" },
};

const PICKLE_TOOLS = new Set(["picky_start_pickle", "picky_steer_pickle", "picky_handoff", "picky_side_steer"]);
const DETAIL_LENGTH = 44;

const oneLine = (text: string): string => text.split(/\r?\n/).join(" ").trim();
const cut = (text: string): string => ([...text].length > DETAIL_LENGTH ? `${[...text].slice(0, DETAIL_LENGTH).join("")}…` : text);

/** Undefined for a step whose target says nothing to the user (git, pnpm, unknown tools). */
function lineOf(activity: PickyMainActivity): ActivityLine | undefined {
  const { kind, toolName, status, argsPreview } = activity;
  // Never the reasoning itself.
  if (kind === "thinking") return { kind: "step", label: t("overlay.activity.thinking"), isRunning: true };
  if (!toolName) return undefined;
  const isRunning = status === "running";
  if (PICKLE_TOOLS.has(toolName)) {
    const title = oneLine(recoverStringValue(argsPreview, "title") ?? "");
    return { kind: "pickle", label: toolName, detail: title === "" ? undefined : cut(title), isRunning };
  }
  const line = mainActivityLine(activity, true);
  if (!line || (line.label === t("hud.liveStep.working") && !line.mark)) return undefined;
  const linear = !line.mark && mcpServerName(toolName, argsPreview)?.toLowerCase().includes("linear") ? { mark: "linear-logo", isTinted: false } as const : undefined;
  return { kind: "step", label: line.label, detail: line.detail, isRunning, icon: line.mark ? ICONS[line.mark] : linear };
}

const sameIcon = (a: ActivityIcon | undefined, b: ActivityIcon | undefined): boolean => JSON.stringify(a) === JSON.stringify(b);
const working = (): ActivityLine => ({ kind: "step", label: t("hud.liveStep.working"), isRunning: true });

/** `since`: when each running call was first seen. */
export function activityLines(activities: readonly PickyMainActivity[], since: ReadonlyMap<string, number> = new Map()): ActivityLine[] {
  const lines: ActivityLine[] = [];
  let hidesRunning = false;
  for (const activity of activities) {
    const line = lineOf(activity);
    if (!line) {
      hidesRunning ||= activity.kind === "tool" && activity.status === "running";
      continue;
    }
    const last = lines.at(-1);
    // Two steps in a row on one target are one line, the later. Parallel calls: the one still running stays.
    if (last && last.label === line.label && last.kind === line.kind && sameIcon(last.icon, line.icon)) {
      if (last.isRunning && !line.isRunning) continue;
      lines.pop();
    }
    lines.push(line.isRunning && activity.toolCallId ? { ...line, since: since.get(activity.toolCallId) } : line);
  }
  // A finished line alone would read as done while a hidden step still runs. The stack is emptied when the turn ends, so any
  // tool in it means that Picky works, and the card does not blink between calls.
  if (lines.length > 0) return hidesRunning && !lines.some(({ isRunning }) => isRunning) ? [...lines, working()] : lines;
  return activities.some(({ kind }) => kind === "tool") ? [working()] : [];
}

/** The last tool and the one before it; a thought replaces them. */
export function stackActivity(next: PickyMainActivity, current: readonly PickyMainActivity[]): PickyMainActivity[] {
  if (next.kind !== "tool") return [next];
  const known = next.toolCallId === undefined ? -1 : current.findIndex(({ toolCallId }) => toolCallId === next.toolCallId);
  if (known >= 0) return current.map((activity, index) => (index === known ? { ...activity, status: next.status } : activity));
  if (next.status !== "running") return [...current];
  const last = current.at(-1);
  return last?.kind === "tool" ? [last, next] : [next];
}

/** Picky at work in an app, as the device control run reports it. */
export interface DeviceControlLine {
  readonly app: string;
  readonly label: string;
}

export interface ActivityCardState {
  readonly lines: readonly ActivityLine[];
  readonly since: ReadonlyMap<string, number>;
}

/** The card after a change. A call keeps the time it was first seen, and is forgotten when it stops running. */
export function activityCard(before: ActivityCardState | undefined, activities: readonly PickyMainActivity[], device: DeviceControlLine | undefined, now: number): ActivityCardState {
  const running = activities.flatMap(({ status, toolCallId }) => (status === "running" && toolCallId ? [toolCallId] : []));
  const since = new Map(running.map((id) => [id, before?.since.get(id) ?? now]));
  const lines = activityLines(activities, since);
  if (!device) return { lines, since };
  const line: ActivityLine = { kind: "step", label: device.label, isRunning: true, icon: { app: device.app } };
  const same = lines.map(({ label, icon }) => label === line.label && sameIcon(icon, line.icon)).lastIndexOf(true);
  if (same < 0) return { lines: [...lines, line], since };
  return { lines: lines.map((shown, index) => (index === same && !shown.isRunning ? line : shown)), since };
}

/** `m:ss`, once a step has run for a while; short ones would only flash a number. */
export function elapsedLabel(since: number | undefined, now: number, after: number): string | undefined {
  if (since === undefined || now - since < after) return undefined;
  const seconds = Math.floor(now - since);
  const [hours, minutes] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60)];
  const tail = String(seconds % 60).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${tail}` : `${minutes}:${tail}`;
}
