/** What every page of the Hub is given (README.md): client-core, the shell, and the ways from one page to another. */
import { computed, type ReadonlySignal } from "@preact/signals";
import { t } from "@ui/i18n";
import { isPickyLink, parseHubLink, type HubLink } from "@ui/hub/model/deep-link";
import type { ModalHost } from "@ui/hub/model/modal-host";
import type { HubNavigator } from "@ui/hub/model/navigator";
import { HUB_PAGES, type HubPageId } from "@ui/hub/model/pages";
import type { HubPageEntry } from "@ui/hub/shell/registry";
import type { ConnectionState, DockState, SettingsState, ShellCommandState, Topic, TopicState } from "../../../client-core/src/page/protocol";
import type { HubOpening, HubShell } from "../page/shell";
import { topicSignal, type PageSource } from "../page/source";
import { openFeedback } from "./shared/feedback";
import { integrations } from "./shared/integrations";
import { mainDraft } from "./shared/main-draft";

export interface HubHost {
  readonly source: PageSource;
  readonly shell: HubShell;
  readonly navigator: HubNavigator;
  readonly modals: ModalHost;
  /** Undefined until client-core sent them; `app` and `core` inside are null until the Host did. */
  readonly settings: ReadonlySignal<SettingsState | undefined>;
  readonly connection: ReadonlySignal<ConnectionState | undefined>;
  /** The whole way to the Host is there. The window itself says when it is not. */
  readonly isConnected: ReadonlySignal<boolean>;
  /** A line at the foot of the window for a few seconds, for what no page has a place for. */
  say(text: string): void;
  /** `picky://` goes to its page, http(s) to the browser. */
  openLink(url: string): void;
  /** Shows a Pickle's card, an archived one after it is back in the dock. Says so and resolves to false when it is gone. */
  openPickle(sessionId: string): Promise<boolean>;
  /** Puts a request under what is typed in the conversation and opens that page. Nothing is sent. */
  fillConversation(text: string): void;
  /** What several pages use, made on first use and kept with the window: always pass the same function. */
  shared<Value>(create: (host: HubHost) => Value): Value;
}

/** What a file in `pages/` exports as `page`. It is called once, before the page is shown, and starts nothing. */
export type HubPageModule<Parts = void> = (host: HubHost, parts: Parts) => HubPageEntry;

export function createHubHost({ source, shell, navigator, modals, say }: Pick<HubHost, "source" | "shell" | "navigator" | "modals" | "say">): HubHost {
  const connection = topicSignal(source, "connection").value;
  const kept = new Map<unknown, unknown>();
  const host: HubHost = {
    source, shell, navigator, modals, say, connection,
    settings: topicSignal(source, "settings").value,
    isConnected: computed(() => source.linked.value && connection.value?.status === "connected"),
    openLink(url) {
      const link = parseHubLink(url);
      if (link) navigator.send({ type: "open", link });
      else if (isPickyLink(url) || !/^https?:/i.test(url)) say(t("desktop.hub.linkUnknown"));
      else shell.openExternal(url);
    },
    async openPickle(sessionId) {
      const { rows } = await firstState(source, "dock");
      const restored = rows[sessionId] ? undefined : await source.command("session.restore", { sessionId });
      const opened = restored?.ok === false ? restored : await source.command("ui.openCard", { sessionId });
      if (!opened.ok) say(opened.error.code === "notFound" ? t("desktop.hub.pickleMissing") : t("desktop.action.failed", opened.error.message));
      return opened.ok;
    },
    fillConversation(text) {
      host.shared(mainDraft).insertExample(text);
      navigator.send({ type: "showConversation" });
    },
    shared<Value>(create: (host: HubHost) => Value): Value {
      if (!kept.has(create)) kept.set(create, create(host));
      return kept.get(create) as Value;
    },
  };
  return host;
}

/** Follows a request of the shell or of client-core. */
export function openHub(host: HubHost, opening: HubOpening): void {
  if ("url" in opening) return host.openLink(opening.url);
  if (opening.dialog === "feedback") openFeedback(host);
  // A pull request's popover asks for the editor of a response style; the GitHub card opens it.
  if (opening.page === "integrations" && opening.itemId !== undefined) host.shared(integrations).github.requestEditor(opening.itemId);
  const link = linkOf(opening);
  if (link) host.navigator.send({ type: "open", link });
}

/** `section` is a word of a `picky://settings/` address, so that parser reads it. */
function linkOf({ page, itemId, section, atMs }: Extract<HubOpening, { kind: "hub" }>): HubLink | undefined {
  if (page === "settings") return parseHubLink(`picky://settings/${encodeURIComponent(section ?? "")}`);
  if (page === "inbox") return { kind: "inbox", ...(itemId === undefined ? {} : { itemId }) };
  if (page === "meetings") return { kind: "meeting", ...(itemId === undefined ? {} : { target: { meetingId: itemId, ...(atMs === undefined ? {} : { atMs }) } }) };
  return (HUB_PAGES as readonly string[]).includes(page ?? "") ? { kind: "page", page: page as HubPageId } : undefined;
}

/** A topic once, for an action that needs what is there now. */
export function firstState<T extends Extract<Topic, keyof KnownStates>>(source: PageSource, topic: T): Promise<TopicState<T>> {
  return new Promise((resolve) => {
    let stop: (() => void) | undefined;
    let isDone = false;
    stop = source.subscribe(topic, (state) => {
      isDone = true;
      resolve(state);
      stop?.();
    });
    // The state was known: the listener ran before there was anything to stop.
    if (isDone) stop();
  });
}
interface KnownStates { dock: DockState; settings: SettingsState; connection: ConnectionState; shellCommand: ShellCommandState }
