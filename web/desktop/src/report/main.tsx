/** The report window's page, `report.html`: one window for a Pickle, a tab for each message (Picky/HUD/Artifacts/PickyReportViewer.swift). */
import { signal } from "@preact/signals";
import type { JSX } from "preact";
import "@ui/styles/tokens.css";
import "@ui/styles/desktop-tokens.css";
import "@ui/styles/desktop-fonts.css";
import "@ui/room/styles/room.css";
import "@ui/hud-panels/hud-panels.css";
import "./report.css";
import { NoRoomNotice } from "@ui/hud-panels/components/Notices";
import { ReportWindow } from "@ui/hud-panels/components/ReportViewer";
import { closeTab, openTab, type ReportTabs } from "@ui/hud-panels/model/report";
import { currentLocale, t } from "@ui/i18n";
import type { PickySessionMessage } from "@src/protocol";
import { sessionFeed } from "../card/session-feed";
import { currentReport } from "../card/SidePanelHost";
import { isCloseKey } from "../page/close-key";
import { startDocument, type DocumentPage } from "../page/document";
import { NO_GROUP_ACCENT } from "../dock/text";
import { panelActions, pickleLook, type PickleLook } from "../page/panel-window";
import { topicSignal } from "../page/source";
import { readReport, type OpenReport } from "./documents";
import { preferenceStore } from "./preferences";

function open(page: DocumentPage<"report">): () => JSX.Element | null {
  const { source, sessionId, shell } = page;
  const dock = topicSignal(source, "dock").value;
  const feed = sessionFeed(source, sessionId);
  const preferences = preferenceStore(source, page.settings);
  const actions = panelActions(page);
  const tabs = signal<ReportTabs | undefined>(undefined);
  const opened = new Map<string, OpenReport>();
  /** Name, group and color as they were when the last report was opened. */
  const look = signal<PickleLook>({ title: "", color: NO_GROUP_ACCENT });
  /** How often a report came here for want of room beside its card. */
  const noRoom = signal(0);
  const isMissing = signal(false);
  /** Every report that opens, one that is open already too, is searched from its start. */
  const openings = signal(0);

  // Ctrl+W, wherever the keyboard is, and before the first tab is there.
  addEventListener("keydown", (event) => {
    if (!isCloseKey(event)) return;
    event.preventDefault();
    shell.close();
  }, { capture: true });

  // One after another: the tabs stand in the order they were asked for.
  let opening: Promise<void> = Promise.resolve();
  page.onRequest((request) => {
    opening = opening.then(async () => {
      const report = await readReport(source, request, currentLocale());
      look.value = pickleLook(sessionId, page.window.peek()?.pickle, dock.peek());
      document.title = t("hud.report.windowTitle", look.value.title);
      if (request.noRoom) noRoom.value += 1;
      if (!report) {
        isMissing.value = tabs.peek() === undefined;
        if (!isMissing.value) page.say(t("desktop.report.missing"));
        return;
      }
      isMissing.value = false;
      // The tab does not wait for the disk, and is there without the copy as well.
      void source.command("report.keep", report.copy);
      opened.set(report.document.id, report);
      openings.value += 1;
      tabs.value = openTab(tabs.peek() ?? { tabs: [] }, report.document);
    });
  });

  return function Reports(): JSX.Element | null {
    const held = tabs.value;
    const state = feed.state.value;
    const messages = (state?.availability === "ready" ? state.session.messages?.items ?? [] : []) as readonly PickySessionMessage[];
    const close = (): void => shell.close();
    if (!held) return isMissing.value ? <EmptyWindow /> : null;
    // A message that is cut in the topic is read whole by the feed; until then the tab keeps the text it was opened with.
    const shown = held.tabs.map((tab) => currentReport(tab, messages.filter((message) => !("cut" in message && message.cut)), currentLocale()));
    return (
      <>
        <ReportWindow
          pickle={look.value} tabs={shown} selectedId={held.selected} openings={openings.value} preferences={preferences.value.value} onPreferences={(next) => preferences.set(next)} actions={actions} onOpenPath={actions.openPath}
          onSelectTab={(selected) => { tabs.value = { ...held, selected }; }}
          onCloseTab={(id) => {
            const request = opened.get(id)?.request;
            if (request) page.done(request);
            opened.delete(id);
            const next = closeTab(held, id);
            if (next) tabs.value = next;
            else close();
          }}
          onOpenPickle={() => void source.command("ui.openCard", { sessionId })}
          onRevealFile={() => {
            const copy = opened.get(held.selected)?.copy;
            if (copy) void source.command("report.reveal", copy).then((outcome) => { if (!outcome.ok) page.say(`${t("hud.markdownLink.cannotOpen")} ${outcome.error.message}`); });
          }}
        />
        <NoRoomNotice asked={noRoom.value} class="dw-toast" />
      </>
    );
  };
}

/** Without a title row the window could not be moved. */
const EmptyWindow = (): JSX.Element => <p class="dw-missing" data-window-drag>{t("desktop.report.missing")}</p>;

void startDocument("report", open);
