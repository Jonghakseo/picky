/** The review window's page, `review.html` (Picky/HUD/Review/PickyReviewWindowPresenter.swift, PickyReviewOpening.swift). */
import { effect, signal } from "@preact/signals";
import type { JSX } from "preact";
import { useLayoutEffect } from "preact/hooks";
import "@ui/styles/tokens.css";
import "@ui/styles/desktop-tokens.css";
import "@ui/styles/desktop-fonts.css";
import "@ui/room/styles/room.css";
import "@ui/review/review.css";
import { t } from "@ui/i18n";
import { reviewWaitsForPickle } from "@ui/review/model/policies";
import type { PickleFolder } from "@ui/review/model/timeline";
import { ReviewWindow } from "@ui/review/ReviewWindow";
import { SyntaxService } from "@ui/review/syntax/service";
import { Markdown } from "@ui/room/markdown/Markdown";
import type { DockState, SettingsState } from "../../../client-core/src/page/protocol";
import { pickleName } from "../dock/text";
import { startDocument, type DocumentPage } from "../page/document";
import { topicSignal } from "../page/source";
import { filesRevision, ReviewController, type ReviewLayout } from "./controller";

const markdown = (text: string): JSX.Element => <Markdown text={text} class="md md--report" />;

/** The settings a window starts with; dragged sizes and choices go back there for the next one. */
function layoutOf(settings: SettingsState | undefined): ReviewLayout {
  const { reviewDiffLayout, reviewWrapsLines, reviewSidebarWidth, reviewTimelineHeight } = settings?.app?.values ?? {};
  return {
    layout: reviewDiffLayout === "split" ? "split" : "unified", wrapsLines: reviewWrapsLines === true,
    ...(typeof reviewSidebarWidth === "number" ? { sidebarWidth: reviewSidebarWidth } : {}), ...(typeof reviewTimelineHeight === "number" ? { timelineHeight: reviewTimelineHeight } : {}),
  };
}

const folderKey = (cwd: string): string => cwd.replaceAll("\\", "/").replace(/\/+$/, "");

/** Pickles in other folders, for the branches they have checked out. */
export function otherPickles(dock: DockState | undefined, sessionId: string, cwd: string | undefined): PickleFolder[] {
  const own = cwd === undefined ? undefined : folderKey(cwd);
  return Object.values(dock?.rows ?? {}).flatMap((row) => (row.id === sessionId || !row.cwd || folderKey(row.cwd) === own ? [] : [{ title: pickleName(row), cwd: row.cwd }]));
}

async function open(page: DocumentPage<"review">): Promise<() => JSX.Element> {
  const { source, sessionId, shell } = page;
  const dock = topicSignal(source, "dock").value;
  /** As it was when the window was asked for: a rename shows the next time. */
  const title = signal("");
  const beep = (): void => void source.command("shell.beep", {});
  const review = new ReviewController({ source, sessionId, layout: layoutOf(page.settings.peek()), copyText: page.copyText, beep, say: page.say });
  const syntax = new SyntaxService(new Worker("./syntax/worker.js", { type: "module" }));
  await review.restore();

  page.onRequest(({ show }) => {
    // Its folder is known once the Host listed the Pickle.
    let isOpened = false;
    let stop: (() => void) | undefined;
    stop = page.window.subscribe((state) => {
      if (isOpened || !state?.pickle) return;
      isOpened = true;
      title.value = pickleName(state.pickle as Parameters<typeof pickleName>[0]);
      void review.open(state.pickle.cwd, show);
      stop?.();
    });
    if (isOpened) stop();
  });
  effect(() => {
    const status = page.connection.value?.status;
    if (!source.linked.value || (status !== undefined && status !== "connected")) review.unreachable();
    else void review.save();
  });
  effect(() => review.setActive(page.isActive.value));
  effect(() => {
    if (page.window.value?.availability !== "missing") return;
    review.discard();
    shell.close();
  });
  page.onLeave(() => review.flush());
  // Ctrl+W, wherever the keyboard is.
  addEventListener("keydown", (event) => {
    if (!event.ctrlKey || event.altKey || event.shiftKey || event.isComposing || event.key.toLowerCase() !== "w") return;
    event.preventDefault();
    shell.close();
  }, { capture: true });
  if (Object.hasOwn(globalThis, "__document")) Object.assign((globalThis as unknown as { __document: object }).__document, { review });

  return function Review(): JSX.Element {
    const { repository, review: state, diff, commits, branches, workingTree, viewedBranch, listing, pinned, hasNewChanges, overallNote, sendState, sidebarWidth, timelineHeight } = review.state.value;
    const pickle = page.window.value?.pickle;
    const name = title.value;
    const windowTitle = t("hud.review.window.title", name);
    useLayoutEffect(() => { document.title = windowTitle; }, [windowTitle]);
    return (
      <ReviewWindow
        title={name} {...(pickle?.cwd === undefined ? {} : { cwd: pickle.cwd })} repository={repository} state={state} diffState={diff} commits={commits} branches={branches} filesRevision={filesRevision(review.state.value)}
        listing={listing} pinnedBranches={pinned} otherPickles={otherPickles(dock.value, sessionId, pickle?.cwd)} hasNewChanges={hasNewChanges} overallNote={overallNote} sendState={sendState}
        isPickleRunning={reviewWaitsForPickle(pickle?.status)} fontScale={page.fontScale.value} syntax={syntax} renderMarkdown={markdown} actions={review.actions}
        {...(workingTree ? { workingTree } : {})} {...(viewedBranch === undefined ? {} : { viewedBranch })} {...(sidebarWidth === undefined ? {} : { sidebarWidth })} {...(timelineHeight === undefined ? {} : { timelineHeight })}
      />
    );
  };
}

void startDocument("review", open);
