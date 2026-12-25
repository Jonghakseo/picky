/** The tool history window's page, `tool-history.html` (Picky/HUD/ToolHistory/PickyToolHistoryViewer.swift). It follows its Pickle by itself. */
import { signal } from "@preact/signals";
import type { JSX } from "preact";
import { useEffect, useMemo } from "preact/hooks";
import "@ui/styles/tokens.css";
import "@ui/styles/desktop-tokens.css";
import "@ui/styles/desktop-fonts.css";
import "@ui/room/styles/room.css";
import "@ui/hud-panels/hud-panels.css";
import { ToolHistoryWindow } from "@ui/hud-panels/components/ToolHistoryWindow";
import type { PathPlace } from "@ui/hud-panels/model/paths";
import { ToolDetails } from "@ui/hud-panels/model/tool-detail";
import { t } from "@ui/i18n";
import type { ToolHistoryRange } from "@ui/room/policy/tool-history-scope";
import { allTools, detailLoader, olderTools } from "../card/tools";
import { startDocument, type DocumentPage } from "../page/document";
import { panelActions, pickleLook } from "../page/panel-window";
import { topicSignal } from "../page/source";

function open(page: DocumentPage<"toolHistory">): () => JSX.Element {
  const { source, sessionId, shell } = page;
  const topic = topicSignal(source, `session/${sessionId}`).value;
  const older = olderTools(source, sessionId);
  const actions = panelActions(page);
  const details = new ToolDetails(detailLoader(source, sessionId), undefined);
  const asked = signal<{ range: ToolHistoryRange; title: string }>({ range: {}, title: "" });
  page.onRequest(({ start, end }) => {
    const { title } = pickleLook(sessionId, page.window.peek()?.pickle, undefined);
    asked.value = { range: { ...(start === undefined ? {} : { start }), ...(end === undefined ? {} : { end }) }, title };
    document.title = t("hud.toolHistory.windowTitle", title);
  });

  return function History(): JSX.Element {
    const state = topic.value;
    const session = state?.availability === "ready" ? state.session : undefined;
    const newest = session?.tools ?? null;
    const earlier = older.items.value;
    const tools = useMemo(() => allTools(earlier, newest), [earlier, newest]);
    const sessionFile = session?.meta.piSessionFilePath;
    useMemo(() => { if (session) details.update(tools, sessionFile); }, [tools, sessionFile, session === undefined]);
    // The switch to the whole conversation is the window's own, so all of it is read.
    const isThere = newest !== null;
    useEffect(() => { if (isThere) void older.reach({}, newest); }, [isThere]);
    const cwd = session?.meta.cwd;
    const place = useMemo<PathPlace>(() => ({ home: shell.home, cwd }), [cwd]);
    const { range, title } = asked.value;
    return (
      <ToolHistoryWindow
        title={title} tools={tools} range={range} details={details} place={place} actions={actions} onClose={() => shell.close()}
        onRefresh={() => { older.forget(); void older.reach({}, newest); details.close(); }}
      />
    );
  };
}

void startDocument("toolHistory", open);
