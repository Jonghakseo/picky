/**
 * The `picky://` links the composer appends to a message, drawn as reference lines.
 *
 * Port of `PickyMessageReferenceText.split` and `PickyComposerReference(link:)`
 * (Picky/HUD/Conversation/PickyComposerReference.swift) with the deep-link routes of
 * Picky/App/PickyDeepLink.swift. The Mac resolves a meeting or inbox title from its own lists;
 * the phone has no such data, so a line names the kind (the page's own name) and, for a meeting,
 * the position the link points at.
 */
import { t } from "../i18n";

export type ReferenceKind = "meeting" | "inboxItem" | "hubPage" | "settings";

export interface ReferenceLink {
  /** Position in the message's trailing block; stable for a given text. */
  id: number;
  link: string;
  kind: ReferenceKind;
  /** "Hub" or the settings page's name, for a page or settings link. */
  prefix?: string;
  /** What the line reads: the page's name or the group's name. */
  title: string;
  /** `1:23` for a meeting link that points into the recording. */
  detail?: string;
}

/** The hub page names (`PickyHubPage.title`); literal keys so the build ships them. */
function hubPageTitle(page: HubPage): string {
  switch (page) {
    case "dashboard":
      return t("hub.nav.dashboard");
    case "statistics":
      return t("hub.nav.statistics");
    case "guides":
      return t("hub.nav.guides");
    case "quickStart":
      return t("hub.nav.quickStart");
    case "calendar":
      return t("hub.nav.calendar");
    case "plugins":
      return t("hub.nav.plugins");
    case "integrations":
      return t("hub.nav.integrations");
    case "memory":
      return t("hub.nav.memory");
    case "conversation":
      return t("hub.nav.conversation");
    case "inbox":
      return t("hub.nav.inbox");
    case "meetings":
      return t("hub.nav.meetings");
    case "remote":
      return t("hub.nav.remote");
    case "settings":
      return t("hub.nav.settings");
  }
}

type HubPage =
  | "dashboard"
  | "statistics"
  | "guides"
  | "quickStart"
  | "calendar"
  | "plugins"
  | "integrations"
  | "memory"
  | "conversation"
  | "inbox"
  | "meetings"
  | "remote"
  | "settings";

/** `PickyHubPage.fromDeepLinkPath`. */
function hubPageForPath(path: string): HubPage | null {
  switch (path.toLowerCase()) {
    case "dashboard":
    case "home":
    case "":
      return "dashboard";
    case "statistics":
    case "stats":
      return "statistics";
    case "guides":
    case "updates":
      return "guides";
    case "quickstart":
    case "quick-start":
      return "quickStart";
    case "calendar":
    case "cron":
      return "calendar";
    case "plugins":
    case "extensions":
      return "plugins";
    case "integrations":
    case "services":
    case "mcp":
      return "integrations";
    case "memory":
    case "memories":
      return "memory";
    case "conversation":
    case "messages":
      return "conversation";
    case "inbox":
    case "mail":
    case "reminders":
    case "reminder":
      return "inbox";
    case "meetings":
    case "meeting":
      return "meetings";
    case "remote":
    case "remote-access":
      return "remote";
    case "settings":
      return "settings";
    default:
      return null;
  }
}

type SettingsGroup = "general" | "agents" | "voice" | "overlay" | "workspace" | "advanced";

/** `CompanionPanelSettingsRoute.fromDeepLinkPath` followed by `PickyHubSettingsGroup.hosting`. */
function settingsGroupForPath(path: string): SettingsGroup | "index" | null {
  switch (path) {
    case "general":
      return "general";
    case "accounts":
    case "oauth":
    case "mainAgent":
      return "agents";
    case "pickle":
      return "workspace";
    case "overlayAndNotifications":
    case "notification":
    case "cursorBubbles":
      return "overlay";
    case "voice":
    case "shortcuts":
      return "voice";
    case "tools":
    case "builtinTools":
      return "advanced";
    case "index":
    case "":
      return "index";
    default:
      return null;
  }
}

function settingsGroupTitle(group: SettingsGroup): string {
  switch (group) {
    case "general":
      return t("hub.settings.group.general.title");
    case "agents":
      return t("hub.settings.group.agents.title");
    case "voice":
      return t("hub.settings.group.voice.title");
    case "overlay":
      return t("hub.settings.group.overlay.title");
    case "workspace":
      return t("hub.settings.group.workspace.title");
    case "advanced":
      return t("hub.settings.group.advanced.title");
  }
}

/** `mm:ss` or `h:mm:ss` as milliseconds; `null` for anything else (`PickyDeepLink.offsetMs`). */
function offsetMs(value: string): number | null {
  const parts = value.split(":");
  if (parts.length !== 2 && parts.length !== 3) return null;
  if (!parts.every((part) => /^\d+$/.test(part))) return null;
  const numbers = parts.map(Number);
  const [hours, minutes, seconds] = numbers.length === 2 ? [0, numbers[0]!, numbers[1]!] : [numbers[0]!, numbers[1]!, numbers[2]!];
  if (seconds >= 60 || (numbers.length === 3 && minutes >= 60)) return null;
  return ((hours * 60 + minutes) * 60 + seconds) * 1000;
}

function clock(milliseconds: number): string {
  const total = Math.floor(milliseconds / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

/**
 * The reference `text` names when it is exactly one `picky://` link the app opens. A link
 * inside a sentence, a legacy `picky://panel/...` link, and any path the app does not know
 * stay text.
 */
export function referenceForLink(text: string): Omit<ReferenceLink, "id" | "link"> | null {
  const trimmed = text.trim();
  if (!/^picky:\/\//i.test(trimmed) || /\s/.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  // `new URL("picky://meeting/abc")` keeps `meeting` as the host and `/abc` as the path.
  const host = url.hostname.toLowerCase();
  const first = decodeSegment(url.pathname.split("/").find((segment) => segment.length > 0) ?? "");
  switch (host) {
    case "inbox":
    case "reminder":
      // Without an id the link names the page, as `PickyDeepLink` does.
      return first.length > 0
        ? { kind: "inboxItem", title: t("hub.nav.inbox") }
        : { kind: "hubPage", prefix: "Hub", title: hubPageTitle("inbox") };
    case "meeting": {
      if (first.length === 0) return { kind: "hubPage", prefix: "Hub", title: hubPageTitle("meetings") };
      const at = url.searchParams.get("t");
      const ms = at === null ? null : offsetMs(at);
      return { kind: "meeting", title: t("hub.nav.meetings"), ...(ms !== null ? { detail: clock(ms) } : {}) };
    }
    case "hub": {
      const page = hubPageForPath(first);
      return page === null ? null : { kind: "hubPage", prefix: "Hub", title: hubPageTitle(page) };
    }
    case "settings": {
      const group = settingsGroupForPath(first);
      if (group === null) return null;
      // `picky://settings` alone names the Hub's settings page, not one of its groups.
      return group === "index"
        ? { kind: "hubPage", prefix: "Hub", title: hubPageTitle("settings") }
        : { kind: "settings", prefix: t("hub.nav.settings"), title: settingsGroupTitle(group) };
    }
    default:
      return null;
  }
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** One line for the label and accessibility name: `Hub › 설정`, `회의 1:23`. */
export function referenceLabel(reference: Pick<ReferenceLink, "prefix" | "title" | "detail">): string {
  return [reference.prefix ? `${reference.prefix} \u203A` : undefined, reference.title, reference.detail]
    .filter((part): part is string => part !== undefined)
    .join(" ");
}

/**
 * The text a user bubble shows and the reference links the composer appended after it.
 *
 * The composer appends attachments one per line after the draft, files and references in the
 * order they were added. Only that trailing block is read: each line is a recognized link or
 * an absolute file path. Link lines leave the text; path lines stay, as they always have. A
 * link the user typed inside the text is never taken out.
 */
export function splitReferenceText(text: string): { body: string; links: ReferenceLink[] } {
  if (!/picky:\/\//i.test(text)) return { body: text, links: [] };
  const lines = text.split("\n");
  while (lines.length > 0 && lines[lines.length - 1]!.trim().length === 0) lines.pop();
  let start = lines.length;
  while (start > 0) {
    const line = lines[start - 1]!.trim();
    if (referenceForLink(line) === null && !line.startsWith("/")) break;
    start -= 1;
  }
  const links: ReferenceLink[] = [];
  const kept = lines.slice(0, start);
  for (const line of lines.slice(start)) {
    const trimmed = line.trim();
    const reference = referenceForLink(trimmed);
    if (reference) links.push({ id: links.length, link: trimmed, ...reference });
    else kept.push(line);
  }
  if (links.length === 0) return { body: text, links: [] };
  return { body: kept.join("\n").trim(), links };
}
