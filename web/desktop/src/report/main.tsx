/** The report window's page, `report.html`: one window for a Pickle, a tab for each message (Picky/HUD/Artifacts/PickyReportViewer.swift). */
import { signal } from "@preact/signals";
import type { JSX } from "preact";
import { useEffect } from "preact/hooks";
import "@ui/styles/tokens.css";
import "@ui/styles/desktop-tokens.css";
import "@ui/styles/desktop-fonts.css";
import "@ui/room/styles/room.css";
import "@ui/hud-panels/hud-panels.css";
import "./report.css";
import { NoRoomToast } from "@ui/hud-panels/components/Notices";
import { ReportWindow } from "@ui/hud-panels/components/ReportViewer";
import { TOAST_MS } from "@ui/hud-panels/model/notices";
import { closeTab, openTab, type ReportTabs } from "@ui/hud-panels/model/report";
import { currentLocale, t } from "@ui/i18n";
import type { PickySessionMessage } from "@src/protocol";
import { sessionFeed } from "../card/session-feed";
import { currentReport } from "../card/SidePanelHost";
import { startDocument, type DocumentPage } from "../page/document";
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
  const look = signal<PickleLook>({ title: "", color: "var(--ds-color-accent)" });
  const noRoom = signal(false);
  const isMissing = signal(false);

  // One after another: the tabs stand in the order they were asked for.
  let opening: Promise<void> = Promise.resolve();
  page.onRequest((request) => {
    opening = opening.then(async () => {
      const report = await readReport(source, request, currentLocale());
      look.value = pickleLook(sessionId, page.window.peek()?.pickle, dock.peek());
      document.title = t("hud.report.windowTitle", look.value.title);
      if (request.noRoom) noRoom.value = true;
      if (!report) {
        isMissing.value = tabs.peek() === undefined;
        if (!isMissing.value) page.say(t("desktop.report.missing"));
        return;
      }
      isMissing.value = false;
      // The tab does not wait for the disk, and is there without the copy as well.
      void source.command("report.keep", { fileName: report.fileName, markdown: report.document.markdown });
      opened.set(report.document.id, report);
      tabs.value = openTab(tabs.peek() ?? { tabs: [] }, report.document);
    });
  });

  return function Reports(): JSX.Element | null {
    const held = tabs.value;
    const state = feed.state.value;
    const messages = (state?.availability === "ready" ? state.session.messages?.items ?? [] : []) as readonly PickySessionMessage[];
    const showsNotice = noRoom.value;
    useEffect(() => {
      if (!showsNotice) return;
      const timer = setTimeout(() => { noRoom.value = false; }, TOAST_MS);
      return () => clearTimeout(timer);
    }, [showsNotice]);
    const close = (): void => shell.close();
    if (!held) return isMissing.value ? <EmptyWindow onClose={close} /> : null;
    // A message that is cut in the topic is read whole by the feed; until then the tab keeps the text it was opened with.
    const shown = held.tabs.map((tab) => currentReport(tab, messages.filter((message) => !("cut" in message && message.cut)), currentLocale()));
    return (
      <>
        <ReportWindow
          pickle={look.value} tabs={shown} selectedId={held.selected} preferences={preferences.value.value} onPreferences={(next) => preferences.set(next)} actions={actions} onOpenPath={actions.openPath}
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
            const report = shown.find(({ id }) => id === held.selected);
            const fileName = opened.get(held.selected)?.fileName;
            if (report && fileName) void source.command("report.reveal", { fileName, markdown: report.markdown }).then((outcome) => { if (!outcome.ok) page.say(`${t("hud.markdownLink.cannotOpen")} ${outcome.error.message}`); });
          }}
          onClose={close}
        />
        {showsNotice ? <div class="dw-toast"><NoRoomToast onDismiss={() => { noRoom.value = false; }} /></div> : null}
      </>
    );
  };
}

function EmptyWindow({ onClose }: { onClose: () => void }): JSX.Element {
  useEffect(() => {
    const typed = (event: KeyboardEvent): void => { if (event.ctrlKey && event.key.toLowerCase() === "w") { event.preventDefault(); onClose(); } };
    addEventListener("keydown", typed);
    return () => removeEventListener("keydown", typed);
  }, []);
  return <p class="dw-missing">{t("desktop.report.missing")}</p>;
}

void startDocument("report", open);
