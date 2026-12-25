/**
 * The review window on fixture data. `?scene=` picks what it shows; without one the page lists them. A small stand-in for the
 * hosting page answers the window's questions from the scene, so the checks can work the window as a reader would.
 */
import { render, type JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import "../../src/styles/tokens.css";
import "../../src/styles/desktop-tokens.css";
import "../../src/styles/desktop-fonts.css";
import "../../src/review/review.css";
import "./page.css";
import { usePlatformStrings } from "../../src/desktop/platform-strings";
import { setLocale, type Locale } from "../../src/i18n";
import { Markdown } from "../../src/room/markdown/Markdown";
import { receiveDiff, receiveNewSide, dropDiff, INITIAL_STATE, markDelivered, pendingComments, toggleViewed, type ReviewState } from "../../src/review/model/state";
import type { SendState } from "../../src/review/model/message";
import { reviewDiff, sameDiff } from "../../src/review/model/diff";
import { diffFromDocument } from "../../src/review/model/documents";
import { sameRevision, scopeKey, scopeRevision, type Revision } from "../../src/review/model/types";
import { ReviewIcon } from "../../src/review/components/ReviewIcon";
import type { SymbolName } from "../../src/icon/Icon";
import { STATUS_SYMBOLS } from "../../src/review/model/policies";
import { ReviewWindow, type ReviewWindowActions, type ReviewWindowProps } from "../../src/review/ReviewWindow";
import { SyntaxService } from "../../src/review/syntax/service";
import type { SyntaxSource } from "../../src/review/syntax/spans";
import type { ReviewViewport } from "../../src/review/view/viewport";
import { generatedScene, mixedScene, recordedCount, recordedName, recordedScene, referenceScene, type Scene } from "./scenes";

const query = new URLSearchParams(location.search);
const locale = (query.get("lang") ?? "ko") as Locale;
usePlatformStrings();
setLocale(locale);
document.documentElement.lang = locale;
document.documentElement.dataset.theme = query.get("theme") ?? "light";
document.documentElement.style.setProperty("--hud-font-scale", query.get("scale") ?? "1");

interface Harness {
  viewport?: ReviewViewport;
  state: ReviewState;
  /** Every action the window asked its page for. */
  calls: [name: string, ...values: unknown[]][];
  props: Partial<ReviewWindowProps>;
  /** Changes what the page hands the window. */
  set(props: Partial<ReviewWindowProps>): void;
  setState(change: (state: ReviewState) => ReviewState): void;
  scene: Scene;
}
/** How an icon of the window is drawn, to tell which one stands somewhere. */
function symbol(name: SymbolName, size = 14): string {
  const box = document.createElement("div");
  render(<ReviewIcon name={name} size={size} />, box);
  return box.querySelector("svg")!.innerHTML;
}
const harness = { calls: [] } as unknown as Harness;
Object.assign(globalThis, { harness, review: { STATUS_SYMBOLS, symbol, reviewDiff, diffFromDocument, receiveDiff, recorded: (index: number) => [...recordedScene(index).diffs.values()][0], recordedCount } });

function sceneFor(name: string): Scene {
  if (name.startsWith("recorded:")) return recordedScene(Number(name.slice("recorded:".length)));
  if (name === "generated") return generatedScene(Number(query.get("rows") ?? 50_000), Number(query.get("width") ?? 70), Number(query.get("perFile") ?? 780));
  return name === "mixed" ? mixedScene() : referenceScene(name === "reviewing");
}

const markdown = (text: string): JSX.Element => <Markdown text={text} class="md md--report" />;

function Page({ scene, syntax }: { scene: Scene; syntax?: SyntaxSource }): JSX.Element {
  const [state, setState] = useState(() => {
    const first = { ...INITIAL_STATE, layout: query.get("layout") === "split" ? "split" as const : "unified" as const, wrapsLines: query.has("wrap"), comments: scene.comments };
    const diff = scene.diffs.get(scopeKey(scene.scope));
    return scene.viewed.reduce(toggleViewed, diff ? receiveDiff(first, diff) : first);
  });
  const [props, setProps] = useState<Partial<ReviewWindowProps>>({});
  const [filesRevision, setFilesRevision] = useState<Revision>(scopeRevision(scene.scope));
  const [overallNote, setNote] = useState(scene.overallNote);
  const [sendState, setSendState] = useState<SendState>({ kind: "idle" });
  const [pinned, setPinned] = useState<string[]>([]);
  Object.assign(harness, { state, scene, props, set: (next: Partial<ReviewWindowProps>) => setProps((known) => ({ ...known, ...next })), setState });

  const open = (path: string, revision: Revision): void => {
    const isSame = state.openFile?.path === path && sameRevision(state.openFile.revision, revision) && state.openFile.content !== undefined;
    if (!isSame) setState((known) => ({ ...known, openFile: { path, revision } }));
    setTimeout(() => setState((known) => (known.openFile?.path === path ? { ...known, openFile: { path, revision, content: scene.files.get(path) ?? { state: "missing" } } } : known)), 20);
  };
  const actions: ReviewWindowActions = {
    setState,
    refresh: () => {
      const diff = scene.diffs.get(scopeKey(state.scope));
      if (diff && (!state.diff || !sameDiff(state.diff, diff))) setState((known) => receiveDiff(known, diff));
    },
    selectScope: (scope) => {
      setState((known) => dropDiff(known, scope));
      setFilesRevision(scopeRevision(scope));
      setTimeout(() => setState((known) => receiveDiff(known, scene.diffs.get(scopeKey(scope)) ?? reviewDiff(scope, []))), 20);
    },
    selectBranch: () => undefined,
    selectFilesRevision: (revision) => {
      setFilesRevision(revision);
      if (state.openFile) open(state.openFile.path, revision);
    },
    openFile: (path) => open(path, filesRevision),
    readNewSide: (path) => void setTimeout(() => setState((known) => {
      const answer = receiveNewSide(known, path, scene.files.get(path) ?? { state: "missing" });
      if (answer.isStale) setProps((held) => ({ ...held, hasNewChanges: true }));
      return answer.state;
    }), 20),
    togglePin: (branch) => setPinned((known) => (known.includes(branch) ? known.filter((name) => name !== branch) : [...known, branch])),
    setSidebarWidth: (sidebarWidth) => setProps(({ sidebarWidth: _, ...known }) => ({ ...known, ...(sidebarWidth === undefined ? {} : { sidebarWidth }) })),
    setTimelineHeight: (timelineHeight) => setProps(({ timelineHeight: _, ...known }) => ({ ...known, ...(timelineHeight === undefined ? {} : { timelineHeight }) })),
    setOverallNote: setNote,
    send: () => {
      const delivered = pendingComments(state);
      setSendState({ kind: "sending" });
      setTimeout(() => {
        if (query.has("offline")) return setSendState({ kind: "failed", message: "offline" });
        setState((known) => markDelivered(known, delivered));
        setNote("");
        setSendState({ kind: "idle" });
      }, 150);
    },
    fileAction: () => undefined,
    copyText: (text) => void navigator.clipboard.writeText(text),
    beep: () => undefined,
  };
  const recorded = new Proxy(actions, {
    get: (target, name: keyof ReviewWindowActions) => (...values: unknown[]) => {
      if (name !== "setState") harness.calls.push([name, ...values]);
      return (target[name] as (...all: unknown[]) => void)(...values);
    },
  });
  const names = ["fix/login-tests", "main", "feat/other", ...Array.from({ length: 12 }, (_, index) => `old/branch-${index + 1}`)];
  return (
    <ReviewWindow
      title="Fix login" cwd="/work/shop" repository={{ state: "loaded", value: scene.repository }} state={state} diffState={{ state: "loaded", value: undefined }}
      commits={{ state: "loaded", value: scene.commits }} workingTree={{ filesChanged: state.diff?.files.length ?? 0, additions: 4, deletions: 3 }}
      branches={{ state: "loaded", value: names.map((name, index) => ({ name, tipCommit: name, committerDate: Date.now() / 1000 - 86_400 * index, ...(name === "feat/other" ? { worktreePath: "/work/other" } : {}) })) }}
      filesRevision={filesRevision} listing={{ state: "loaded", value: { paths: scene.listing, isTruncated: false } }} pinnedBranches={pinned} otherPickles={[{ title: "Other Pickle", cwd: "/work/other" }]}
      hasNewChanges={false} overallNote={overallNote} sendState={sendState} isPickleRunning={false} fontScale={Number(query.get("scale") ?? 1)} renderMarkdown={markdown} actions={recorded}
      onViewport={(viewport) => { harness.viewport = viewport; }} {...(syntax ? { syntax } : {})} {...props}
    />
  );
}

function List(): JSX.Element {
  const scenes: [string, string][] = [["fresh", "The references' review before anything is written"], ["reviewing", "With two comments, a note and a viewed file"], ["mixed", "Every kind of file and row"], ["generated&rows=50000", "50,000 rows"], ["generated&rows=350000&width=180&perFile=790", "64 MiB"],
    ...Array.from({ length: recordedCount }, (_, index): [string, string] => [`recorded:${index}`, `Host: ${recordedName(index)}`])];
  useEffect(() => { document.documentElement.dataset.ready = "yes"; }, []);
  return <ul class="scenes">{scenes.map(([name, title]) => <li key={name}><a href={`?scene=${name}`}>{title}</a> <a href={`?scene=${name}&theme=dark`}>dark</a> <a href={`?scene=${name}&layout=split`}>split</a></li>)}</ul>;
}

const name = query.get("scene");
const root = document.getElementById("root")!;
if (name === null) render(<List />, root);
else {
  const scene = sceneFor(name);
  void document.fonts.load("400 12px D2Coding").then(() => Promise.all([document.fonts.load("600 12px D2Coding"), document.fonts.load("400 12px 'Pretendard Variable'")])).then(() => {
    render(<Page scene={scene} {...(query.has("plain") ? {} : { syntax: new SyntaxService(new Worker("./syntax/worker.js", { type: "module" })) })} />, root);
    requestAnimationFrame(() => requestAnimationFrame(() => { document.documentElement.dataset.ready = "yes"; }));
  });
}
