/**
 * The Changes tab's diff, file by file, for reading on a phone or in the wide drawer. Everything comes from the diff
 * document the panel already received (policy/diff.ts); nothing more is asked of the Mac.
 *
 * - Each file folds. The files open at first follow `initiallyOpenFiles` (the Mac's large and generated rule, then a line
 *   budget from the top); a folded file draws none of its lines.
 * - The list above jumps to a file, opening it.
 * - Lines carry their old and new numbers from the hunk header, as in the Mac's review window. The numbers and the
 *   `+`/`−` markers are drawn by CSS, so copying lines copies only the code.
 * - Long lines scroll sideways, or wrap with "자동 줄바꿈" (kept on this device).
 */
import { useMemo, useState } from "preact/hooks";
import type { JSX } from "preact";
import { t } from "@ui/room/i18n";
import { ChevronDownSmall } from "./icons";
import {
  changeCounts,
  diffCollapseReason,
  diffStatusLetter,
  initiallyOpenFiles,
  numberedHunkLines,
  type DiffFile,
} from "@ui/room/policy/diff";

const WRAP_KEY = "picky.diffWrap";

function loadWrap(): boolean {
  try {
    return globalThis.localStorage?.getItem(WRAP_KEY) === "1";
  } catch {
    return false;
  }
}

function saveWrap(wrap: boolean): void {
  try {
    if (wrap) globalThis.localStorage?.setItem(WRAP_KEY, "1");
    else globalThis.localStorage?.removeItem(WRAP_KEY);
  } catch {
    // Kept for this panel only.
  }
}

/** Mounted per diff (the panel unmounts it while a scope, a commit or a refetch loads), so each starts from the first-open rule. */
export function DiffFiles({ files }: { files: readonly DiffFile[] }): JSX.Element {
  const initial = useMemo(() => initiallyOpenFiles(files), [files]);
  // What the reader opened or folded; every new diff (a scope, a commit, a refetch) mounts afresh and starts empty.
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [wrap, setWrap] = useState(loadWrap);
  const isOpen = (path: string): boolean => toggled.get(path) ?? initial.has(path);
  const setOpen = (path: string, open: boolean): void => setToggled((held) => new Map(held).set(path, open));

  const jump = (index: number): void => {
    const file = files[index];
    if (!file) return;
    setOpen(file.path, true);
    // After the opened file has drawn, so the scroll lands on its header with its lines below.
    requestAnimationFrame(() => {
      const head = document.getElementById(`diff-file-${index}`);
      head?.scrollIntoView({ block: "start" });
      head?.querySelector<HTMLElement>(".diff-file-toggle")?.focus({ preventScroll: true });
    });
  };

  return (
    <div class="diff-files">
      <div class="diff-tools">
        <button
          class={`panel-tab${wrap ? " is-selected" : ""}`}
          type="button"
          aria-pressed={wrap}
          onClick={() => {
            setWrap(!wrap);
            saveWrap(!wrap);
          }}
        >
          {t("hud.review.wrap")}
        </button>
      </div>
      {files.length > 1 ? (
        <ul class="diff-index" aria-label={t("hud.review.mode.files")}>
          {files.map((file, index) => (
            <li key={file.path}>
              <button class="diff-index-row" type="button" onClick={() => jump(index)}>
                <span class={`diff-status is-${file.status}`}>{diffStatusLetter(file.status)}</span>
                <span class="diff-index-path">
                  {/* Kept left to right inside the right-to-left ellipsis, so `.gitignore` keeps its dot in front. */}
                  <bdi dir="ltr">{file.path}</bdi>
                </span>
                <DiffCounts file={file} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {files.map((file, index) => (
        <DiffFileView key={file.path} id={`diff-file-${index}`} file={file} open={isOpen(file.path)} wrap={wrap} onToggle={() => setOpen(file.path, !isOpen(file.path))} />
      ))}
    </div>
  );
}

function DiffCounts({ file }: { file: DiffFile }): JSX.Element {
  return (
    <span class="diff-counts" aria-label={changeCounts(file.additions, file.deletions)}>
      {file.additions ? <span class="work-git-add">+{file.additions}</span> : null}
      {file.deletions ? <span class="work-git-del">-{file.deletions}</span> : null}
    </span>
  );
}

/** One file: a header that folds it, then each hunk's header and numbered lines while it is open. */
export function DiffFileView({ id, file, open, wrap, onToggle }: { id: string; file: DiffFile; open: boolean; wrap: boolean; onToggle: () => void }): JSX.Element {
  const reason = diffCollapseReason(file);
  return (
    <section class="diff-file" id={id}>
      <button class={`diff-file-toggle${open ? " is-open" : ""}`} type="button" aria-expanded={open} onClick={onToggle}>
        <ChevronDownSmall />
        <span class="panel-row-text">
          <span class="panel-row-title">{file.path}</span>
          <span class="panel-row-detail">
            {file.previousPath ? `${file.previousPath} → ` : ""}
            {!open && reason ? t(reason === "large" ? "hud.review.collapsed.large" : "hud.review.collapsed.generated") : changeCounts(file.additions, file.deletions)}
          </span>
        </span>
        <span class={`diff-status is-${file.status}`}>{diffStatusLetter(file.status)}</span>
      </button>
      {open ? (
        <>
          {file.isBinary ? <div class="panel-empty">{t("hud.review.file.binary")}</div> : null}
          {file.isUnreadable ? <div class="panel-empty">{t("hud.review.file.unreadable")}</div> : null}
          {file.hunks.length > 0 ? (
            <div class={`diff${wrap ? " is-wrapped" : ""}`}>
              {file.hunks.map((hunk, hunkIndex) => (
                <div key={hunkIndex}>
                  <div class="diff-line is-meta">
                    <span class="diff-text">{hunk.header}</span>
                  </div>
                  {numberedHunkLines(hunk).map((line, index) => (
                    <div class={`diff-line is-${line.kind}`} key={index}>
                      <span class="diff-gutter" data-old={line.oldNumber ?? ""} data-new={line.newNumber ?? ""}>
                        <span class="diff-mark" data-mark={line.kind === "add" ? "+" : line.kind === "remove" ? "−" : ""} />
                      </span>
                      <span class="diff-text">{line.text === "" ? " " : line.text}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ) : null}
          {file.isTruncated ? <div class="panel-empty">{t("hud.changes.diffTruncated")}</div> : null}
        </>
      ) : null}
    </section>
  );
}
