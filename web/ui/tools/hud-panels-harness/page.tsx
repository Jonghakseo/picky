/**
 * The HUD's panels on fixture data. `?scene=` picks one; without it the page lists them. The page stands in for the hosting page:
 * it keeps the state, answers from scenes.ts, records what a panel asked for in `harness.calls`, and marks what is under the pointer
 * with `data-hover`, as the shell's pointer feed does.
 */
import { render, type JSX } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import "../../src/styles/tokens.css";
import "../../src/styles/desktop-tokens.css";
import "../../src/styles/desktop-fonts.css";
import "../../src/room/styles/room.css";
import "../../src/hud-panels/hud-panels.css";
import "./page.css";
import { usePlatformStrings } from "../../src/desktop/platform-strings";
import { setLocale, type Locale } from "../../src/i18n";
import { ArchiveDialogs, ArchivedList, ArtifactList } from "../../src/hud-panels/components/Lists";
import { HandoffSheet, MeetingActionList, MeetingCard, type MeetingCardActions } from "../../src/hud-panels/components/MeetingCard";
import { AlarmCardView, HudToastView, NoRoomNotice, ServiceCard, VaultCards } from "../../src/hud-panels/components/Notices";
import type { PanelActions } from "../../src/hud-panels/components/parts";
import { ReportPanel, ReportWindow, type Reading, type ReportPreferences } from "../../src/hud-panels/components/ReportViewer";
import { SidePanel } from "../../src/hud-panels/components/SidePanel";
import { ToolCallPanel } from "../../src/hud-panels/components/ToolCallPanel";
import { ToolHistoryWindow } from "../../src/hud-panels/components/ToolHistoryWindow";
import { WorkProcessPanel } from "../../src/hud-panels/components/WorkProcessPanel";
import { ArchiveQueue } from "../../src/hud-panels/model/archive";
import { ToastSlot, type HudToast } from "../../src/hud-panels/model/notices";
import { closeTab, documentId, openPage, type PanelPage, type ReportTabs } from "../../src/hud-panels/model/report";
import { ToolDetails } from "../../src/hud-panels/model/tool-detail";
import type { WorkInput } from "../../src/hud-panels/model/work-process";
import { loadMarkdownRenderer } from "../../src/room/markdown/Markdown";
import * as data from "./scenes";

const query = new URLSearchParams(location.search);
usePlatformStrings();
setLocale((query.get("lang") ?? "ko") as Locale);
document.documentElement.lang = query.get("lang") ?? "ko";
document.documentElement.dataset.theme = query.get("theme") ?? "light";
document.documentElement.style.setProperty("--hud-font-scale", query.get("scale") ?? "1");

interface Harness { calls: [name: string, ...values: unknown[]][]; answers: Record<string, unknown>; work?: WorkInput; set(change: Record<string, unknown>): void; [name: string]: unknown }
const harness = { calls: [], answers: {}, recordedWork: data.recordedWork, data } as unknown as Harness;
Object.assign(globalThis, { harness });
const record = (name: string, ...values: unknown[]): void => void harness.calls.push([name, ...values]);
/** Records a call and answers with `harness.answers[name]`, or with `fallback`. */
const ask = async <T,>(name: string, fallback: T, ...values: unknown[]): Promise<T> => { record(name, ...values); return (name in harness.answers ? harness.answers[name] : fallback) as T; };
const recorder = <T extends object>(): T => new Proxy({}, { get: (_, name: string) => (...values: unknown[]) => record(name, ...values) }) as T;

/** Two people in a chat window, drawn here: a picture a read call looked at. */
const PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270"><rect width="480" height="270" fill="#dbeafe"/><rect x="120" y="60" width="240" height="150" rx="10" fill="#fff"/><rect x="150" y="150" width="180" height="30" rx="6" fill="#2563eb"/></svg>')}`;
const actions: PanelActions = {
  copyText: (text) => { record("copyText", text); void navigator.clipboard.writeText(text).catch(() => undefined); },
  openFile: (path) => ask("openFile", true, path), revealFile: (path) => ask("revealFile", true, path), readImage: (path) => ask<string | undefined>("readImage", PICTURE, path), openUrl: (url) => record("openUrl", url),
};

function startHover(): void {
  let marked: Element[] = [];
  const mark = (x: number, y: number): void => {
    const next: Element[] = [];
    for (let node = document.elementFromPoint(x, y); node; node = node.parentElement) next.push(node);
    for (const node of marked) if (!next.includes(node)) node.removeAttribute("data-hover");
    for (const node of next) node.setAttribute("data-hover", "");
    marked = next;
  };
  addEventListener("mousemove", (event) => mark(event.clientX, event.clientY));
}

/* Scenes ----------------------------------------------------------------------------------------------------------------------- */

const page = (kind: "workProcess" | "report", id = "s"): PanelPage => (kind === "report" ? { kind, id: data.reports[0]!.id, sessionId: id, document: data.reports[0]! } : { kind, id: documentId.workProcess(id), sessionId: id });
const callPage = (id: string): PanelPage => ({ kind: "toolCalls", id: documentId.toolCall("s", id), sessionId: "s", backTitle: "bash" });

/** The side panel as the HUD page hosts it, beside a stand-in for the control that opened it. */
function Panel({ first }: { first: PanelPage }): JSX.Element {
  const [state, setState] = useState<Record<string, unknown>>({});
  harness.set = (change) => setState((held) => ({ ...held, ...change }));
  const [path, setPath] = useState<PanelPage[]>(query.has("closed") ? [] : [first]);
  const [selected, setSelected] = useState((query.get("scene") ?? "").startsWith("call:") ? query.get("scene")!.slice(5) : "read");
  const [preferences, setPreferences] = useState<ReportPreferences>({ zoom: 1, showsOutline: false });
  const tools = (state.tools as typeof data.tools | undefined) ?? data.tools;
  const entries = useMemo(() => data.entriesOf(tools), [tools]);
  const details = useMemo(() => new ToolDetails((id, part) => ask("load", data.original(id, part), id, part), "s.jsonl"), []);
  const report = (state.report as (typeof data.reports)[number] | undefined) ?? data.reports[0]!;
  const reading = useRef<Reading>({});
  const close = (): void => { record("close"); setPath([]); };
  const detach = (): void => record("detach", path.at(-1)!.kind);
  harness.back = () => setPath((held) => openPage(held, page("report"), "panel"));
  harness.open = (id: string) => { setSelected(id); setPath((held) => openPage(held, callPage(id), "outside")); };
  return (
    <>
      <button id="opener" type="button" style={{ position: "absolute", top: "-40px" }} onClick={() => setPath((held) => openPage(held, first, "outside"))}>open</button>
      {path.length === 0 ? null : (
        <SidePanel path={path} onPath={setPath} onClose={close}>
          {(top, back) => (top.kind === "workProcess"
            ? <WorkProcessPanel work={(state.work as WorkInput | undefined) ?? harness.work ?? data.work} back={back} actions={actions} onOpenCall={(id) => { record("openCall", id); setSelected(id); setPath(openPage(path, callPage(id), "panel")); }} onDetach={detach} onClose={close} />
            : top.kind === "report"
              ? <ReportPanel document={report} reading={reading.current} back={back} preferences={preferences} onPreferences={(next) => { record("preferences", next); setPreferences(next); }} actions={actions} onRevealFile={() => record("revealReport")} onOpenPath={(name) => record("openPath", name)} onDetach={detach} onClose={close} />
              : <ToolCallPanel tools={tools} entries={entries} selectedId={selected} details={details} place={data.place} back={back} actions={actions} onSelect={(id) => { record("select", id); setSelected(id); }} onDetach={detach} onClose={close} />)}
        </SidePanel>
      )}
    </>
  );
}

function History(): JSX.Element {
  const [tools, setTools] = useState(data.tools);
  harness.set = (change) => { if (change.tools) setTools(change.tools as typeof tools); };
  const details = useMemo(() => new ToolDetails((id, part) => ask("load", id.startsWith("many") ? { status: "ready", text: id } : data.original(id, part), id, part), "s.jsonl"), []);
  return <ToolHistoryWindow title="로그인 테스트가 실패하는 원인 찾기" tools={tools} range={query.has("whole") ? {} : { start: data.at(12) }} details={details} place={data.place} actions={actions} onRefresh={() => record("refresh")} onClose={() => record("close")} />;
}

function Window(): JSX.Element | null {
  const [state, setState] = useState<ReportTabs | undefined>({ tabs: data.reports, selected: data.reports[0]!.id });
  const [preferences, setPreferences] = useState<ReportPreferences>({ zoom: 1, showsOutline: !query.has("plain") });
  // `quiet`: nothing opened for want of room yet.
  const [noRoom, setNoRoom] = useState(query.has("quiet") ? 0 : 1);
  harness.noRoom = () => setNoRoom((count) => count + 1);
  harness.set = (change) => setState((held) => ({ ...held!, ...change }));
  const [openings, setOpenings] = useState(1);
  harness.again = () => setOpenings((count) => count + 1);
  if (!state) return null;
  return (
    <>
      <ReportWindow pickle={{ title: "로그인 테스트가 실패하는 원인 찾기", groupName: "쇼핑몰", color: "var(--ds-group-purple)" }} tabs={state.tabs} selectedId={state.selected} openings={openings} preferences={preferences} onPreferences={setPreferences} actions={actions}
        onSelectTab={(selected) => setState({ ...state, selected })} onCloseTab={(id) => { const next = closeTab(state, id); if (!next) record("close"); setState(next); }} onOpenPickle={() => record("openPickle")} onRevealFile={() => record("revealReport")} onOpenPath={(name) => record("openPath", name)} onClose={() => record("close")} />
      <NoRoomNotice asked={noRoom} class="stage-notice" />
    </>
  );
}

function Toasts(): JSX.Element {
  const [toast, setToast] = useState<HudToast | undefined>(undefined);
  const slot = useMemo(() => new ToastSlot(setToast), []);
  Object.assign(harness, { slot });
  return <div style={{ position: "fixed", right: "18px", bottom: "18px" }}>{toast ? <HudToastView toast={toast} onAction={() => { const acted = slot.act(toast.id); if (acted) record("undo", acted.id); }} onDismiss={() => slot.close(toast.id)} /> : null}</div>;
}

function Archived(): JSX.Element {
  const [rows, setRows] = useState(data.archived);
  const drop = (id: string): void => setRows((held) => held.filter((row) => row.id !== id));
  const change = (name: string, ids: string[]) => async (): Promise<string | undefined> => { const reason = await ask<string | undefined>(name, undefined, ...ids); if (reason === undefined) ids.forEach(drop); return reason; };
  return <div style={{ width: "380px" }}><ArchivedList rows={rows} count={rows.length} place={data.place} onMore={() => record("more")} onRestore={(id) => change("restore", [id])()} onDelete={(id) => change("delete", [id])()} onDeleteAll={change("deleteAll", rows.map((row) => row.id))} /></div>;
}

function Archiving(): JSX.Element {
  const [, draw] = useState(0);
  const queue = useMemo(() => new ArchiveQueue(async (id, mode) => ask("archive", mode === undefined ? { ok: false, kind: "choiceRequired" } : { ok: false, kind: "outcome", outcome: "blocked_cleanup", reason: "Unknown async provider owner" }, id, mode), (id) => record("archived", id), () => draw((count) => count + 1)), []);
  return <><button type="button" id="opener" onClick={() => queue.request("s")}>archive</button><ArchiveDialogs choice={queue.choice === undefined ? undefined : { title: "로그인 고치기" }} error={queue.error} onChoose={(mode) => void queue.choose(mode)} onCancel={() => queue.cancelChoice()} onDismissError={() => queue.dismissError()} copyText={actions.copyText} /></>;
}

const Handoff = (): JSX.Element => <HandoffSheet actions={data.meetingActions} folder={query.has("folder") ? "C:\\Users\\kim\\work\\shop" : undefined} place={data.place} onPickFolder={() => record("pickFolder")} onConfirm={(numbers, folder) => record("confirm", numbers, folder)} onCancel={() => record("cancel")} />;

interface Scene { title: string; fit: "content" | "fill"; draw(): JSX.Element }
const scenes: Record<string, Scene> = {
  "work": { title: "Work process", fit: "fill", draw: () => <Panel first={page("workProcess")} /> },
  "work-empty": { title: "Work process, nothing yet", fit: "fill", draw: () => { harness.work = { ...data.work, messages: [], entries: [] }; return <Panel first={page("workProcess")} />; } },
  "report": { title: "Report in the panel", fit: "fill", draw: () => <Panel first={page("report")} /> },
  "report-window": { title: "Report window with tabs", fit: "fill", draw: () => <Window /> },
  "history": { title: "Tool history of a turn", fit: "fill", draw: () => <History /> },
  ...Object.fromEntries(data.CALLS.map((call) => [`call:${call.id}`, { title: `Call: ${call.name} (${call.id})`, fit: "fill", draw: () => <Panel first={callPage(call.id)} /> } satisfies Scene])),
  "toast": { title: "Toast slot", fit: "fill", draw: () => <Toasts /> },
  ...Object.fromEntries(Object.entries(data.toasts).map(([name, toast]) => [`toast:${name}`, { title: `Toast: ${name}`, fit: "content", draw: () => <HudToastView toast={toast} onAction={() => record("action")} onDismiss={() => record("dismiss")} /> } satisfies Scene])),
  ...Object.fromEntries(Object.entries(data.services).map(([name, notice]) => [`service:${name}`, { title: `Service: ${name}`, fit: "content", draw: () => <ServiceCard notice={notice} onAction={(id) => record("action", id)} onDetails={() => record("details")} onDismiss={() => record("dismiss")} /> } satisfies Scene])),
  ...Object.fromEntries(Object.entries(data.alarms).map(([name, alarm]) => [`alarm:${name}`, { title: `Alarm: ${name}`, fit: "content", draw: () => <AlarmCardView alarm={alarm} now={new Date(data.at(60))} onSnooze={(id) => record("snooze", id)} onDismiss={(id) => record("dismiss", id)} /> } satisfies Scene])),
  "vault": { title: "Waiting credentials", fit: "content", draw: () => <VaultCards notices={data.vault} resolutions={query.has("failed") ? { v1: "cancelFailed", v2: "resolving" } : {}} clock={() => Date.parse(data.at(2.5))} onCancel={(id) => record("cancel", id)} onUseNow={(id) => record("useNow", id)} /> },
  "files": { title: "Files", fit: "content", draw: () => <ArtifactList artifacts={data.artifacts.filter((artifact) => artifact.kind === "file").map((artifact) => ({ ...artifact, kind: "report" }))} place={data.place} exists={(path) => !path.includes("gone")} actions={actions} /> },
  "links": { title: "Links and reports", fit: "content", draw: () => <ArtifactList artifacts={data.artifacts} place={data.place} exists={() => true} actions={actions} /> },
  "archived": { title: "Archived Pickles", fit: "content", draw: () => <Archived /> },
  "archiving": { title: "Archive question and error", fit: "content", draw: () => <Archiving /> },
  ...Object.fromEntries(Object.keys(data.phases).map((name) => [`meeting:${name}`, { title: `Meeting: ${name}`, fit: "content", draw: () => <MeetingCard meeting={data.meeting(name)} place={data.place} actions={recorder<MeetingCardActions>()} onClose={() => record("close")} /> } satisfies Scene])),
  "actions-hub": { title: "Actions, stacked in the Hub's look", fit: "content", draw: () => <div class="pn" style={{ width: "300px" }}><MeetingActionList items={data.meetingActions} look="hub" isStacked place={data.place} actions={recorder<MeetingCardActions>()} /></div> },
  "handoff": { title: "Hand to a Pickle", fit: "content", draw: () => <Handoff /> },
};

function List(): JSX.Element {
  useEffect(() => { document.documentElement.dataset.ready = "yes"; }, []);
  return <ul class="scenes">{Object.entries(scenes).map(([name, { title }]) => <li key={name}><a href={`?scene=${name}`}>{title}</a> <a href={`?scene=${name}&theme=dark`}>dark</a> <a href={`?scene=${name}&lang=en`}>en</a></li>)}</ul>;
}

const name = query.get("scene");
const root = document.getElementById("root")!;
startHover();
harness.names = Object.keys(scenes);
const isReady = (): void => void requestAnimationFrame(() => requestAnimationFrame(() => { document.documentElement.dataset.ready = "yes"; }));
/** Draws a scene with work the caller made, for the comparison with the reference pictures. */
harness.draw = (work: WorkInput) => { harness.work = work; render(<div class="stage" data-fit="fill">{scenes.work!.draw()}</div>, root); isReady(); };
if (name === null) render(<List />, root);
else {
  const scene = scenes[name];
  void Promise.all([loadMarkdownRenderer(), ...["400 12px D2Coding", "600 12px D2Coding", "400 12px 'Pretendard Variable'"].map((font) => document.fonts.load(font))]).then(() => {
    if (scene) render(<div class="stage" data-fit={scene.fit}>{scene.draw()}</div>, root);
    isReady();
  });
}
