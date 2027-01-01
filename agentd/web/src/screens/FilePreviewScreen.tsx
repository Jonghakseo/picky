/**
 * Read-only preview of a file the conversation refers to (plan decision 7).
 * The gateway resolves the path like the HUD does and only serves paths the
 * session actually references, so this screen just renders what it gets.
 *
 * No editing, no "open on the Mac", and links inside a preview are not followed.
 */
import { ImageViewer } from "./ImageViewer";
import { useSignal } from "@preact/signals";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";
import { Markdown } from "picky:markdown";
import type { RemoteFileMetaResponse } from "../../../src/remote/protocol";
import { fileName, formatBytes } from "../app/format";
import { t } from "../app/i18n";
import { goBack } from "../app/navigation";
import { currentPlatform } from "../app/platform";
import type { AppStore } from "../app/store";
import { canShareFiles, canShareText, previewSharePlan, previewShareType, shareOut } from "../app/share-out";
import { ConnectionChip } from "../ui/connection-chip";
import { ChevronLeftIcon, DocumentIcon, ShareIcon, Spinner } from "../ui/icons";
import { TransportError } from "../app/transport";

type LoadState =
  | { kind: "loading" }
  | { kind: "loaded"; meta: RemoteFileMetaResponse }
  | { kind: "error"; title: string; help: string };

/**
 * `onClose` makes it the column beside the room (a wide window, App.tsx `WideRoom`): a close button instead of back,
 * and the room keeps the page's heading.
 */
export function FilePreviewScreen({
  store,
  roomId,
  path,
  onClose,
}: {
  store: AppStore;
  roomId: string;
  path: string;
  onClose?: () => void;
}): JSX.Element {
  const state = useSignal<LoadState>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    state.value = { kind: "loading" };
    store.transport
      .fileMeta(roomId, path)
      .then((meta) => {
        if (!cancelled) state.value = { kind: "loaded", meta };
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        state.value = failureState(error);
      });
    return () => {
      cancelled = true;
    };
  }, [roomId, path]);

  const held = state.value;
  const title = held.kind === "loaded" ? held.meta.name : fileName(path);
  const [shareFailed, setShareFailed] = useState(false);
  // While the file comes from the Mac for the share sheet: the button says so and takes no second tap.
  const [sharing, setSharing] = useState(false);
  /**
   * The file, when it arrived after the browser stopped counting the tap (`notAllowed`): kept for the next tap, which
   * shares at once, and let go after a minute or with this screen so a large file is not held for long.
   */
  const ready = useRef<File | null>(null);
  const [askAgain, setAskAgain] = useState(false);
  useEffect(() => {
    if (!askAgain) return;
    const timer = setTimeout(() => {
      ready.current = null;
      setAskAgain(false);
    }, 60_000);
    return () => clearTimeout(timer);
  }, [askAgain]);

  // App keys this screen by room and path. Do not open a share sheet for a pane already replaced.
  const [lifetime] = useState(() => new AbortController());
  useLayoutEffect(() => () => lifetime.abort(), [lifetime]);
  const url = held.kind === "loaded" ? store.transport.fileUrl(roomId, path, held.meta) : "";
  const plan = held.kind === "loaded" ? sharePlan(held.meta) : null;

  /** The file as the preview got it (the same reference check and audit line as opening it), handed to the share sheet. */
  async function share(meta: RemoteFileMetaResponse, how: "file" | "text"): Promise<void> {
    if (sharing) return;
    setShareFailed(false);
    setSharing(true);
    let outcome: Awaited<ReturnType<typeof shareOut>>;
    if (how === "text") {
      outcome = await shareOut({ title: meta.name, text: meta.text ?? "" });
    } else {
      const retry = ready.current !== null;
      let file = ready.current;
      if (!file) {
        const response = await fetch(url, { signal: lifetime.signal }).catch(() => undefined);
        const blob = response?.ok ? await response.blob().catch(() => undefined) : undefined;
        if (lifetime.signal.aborted) return;
        file = blob ? new File([blob], meta.name, { type: previewShareType(meta.kind, meta.name) }) : null;
      }
      outcome = file ? await shareOut({ title: meta.name, files: [file] }) : "failed";
      ready.current = !retry && outcome === "notAllowed" ? file : null;
    }
    setSharing(false);
    setAskAgain(outcome === "notAllowed" && ready.current !== null);
    setShareFailed(outcome === "failed" || (outcome === "notAllowed" && ready.current === null));
  }

  const shareButton = held.kind === "loaded" && plan ? (
    <button
      class="icon-button preview-share"
      type="button"
      aria-label={t("remote.share")}
      aria-busy={sharing}
      disabled={sharing}
      onClick={() => void share(held.meta, plan)}
    >
      {sharing ? <Spinner /> : <ShareIcon size={16} />}
    </button>
  ) : null;

  if (!onClose && held.kind === "loaded" && held.meta.kind === "image") {
    return (
      <ImageViewer name={title} url={url} share={shareButton} connection={store.connectionNotice.value}
        notice={askAgain ? t("remote.share.again") : shareFailed ? t("remote.share.failed") : undefined} />
    );
  }

  return (
    <div class="app-shell">
      <div class="app-topbar bordered app-side-inset">
        {onClose ? (
          <>
            <h2 class="app-topbar-title">{title}</h2>
            {shareButton}
            <button class="icon-button preview-close" type="button" aria-label={t("common.close")} onClick={onClose}>
              <span aria-hidden="true">✕</span>
            </button>
          </>
        ) : (
          <>
            <button class="icon-button" type="button" aria-label={t("remote.room.back")} onClick={() => goBack()}>
              <ChevronLeftIcon size={17} />
            </button>
            <h1 class="app-topbar-title">{title}</h1>
            <ConnectionChip notice={store.connectionNotice.value} />
            {shareButton}
          </>
        )}
      </div>

      <div class="app-scroll app-side-inset">
        {held.kind === "loading" && (
          <div class="loading-row">
            <Spinner />
            <span>{t("remote.loading")}</span>
          </div>
        )}

        {held.kind === "error" && (
          <div class="preview-unsupported">
            <DocumentIcon size={24} />
            <span class="preview-unsupported-title">{held.title}</span>
            <span class="preview-unsupported-body">{held.help}</span>
          </div>
        )}

        {askAgain && (
          <div class="notice info" role="status">
            <span class="notice-text">{t("remote.share.again")}</span>
          </div>
        )}

        {shareFailed && (
          <div class="notice error" role="alert">
            <span class="notice-text">{t("remote.share.failed")}</span>
          </div>
        )}

        {held.kind === "loaded" && (
          <>
            <div class="preview-meta">
              <span class="preview-path">{held.meta.path}</span>
              <span class="preview-size">{formatBytes(held.meta.size, store.locale)}</span>
            </div>
            <PreviewBody store={store} url={url} meta={held.meta} />
          </>
        )}
      </div>
    </div>
  );
}

function PreviewBody({ store, url, meta }: { store: AppStore; url: string; meta: RemoteFileMetaResponse }): JSX.Element {
  switch (meta.kind) {
    case "text":
      return (
        <>
          {meta.truncated && <div class="notice info">{t("remote.preview.truncated")}</div>}
          <pre class="preview-text">{meta.text ?? ""}</pre>
        </>
      );
    case "markdown":
      return (
        <>
          {meta.truncated && <div class="notice info">{t("remote.preview.truncated")}</div>}
          <div class="preview-markdown">
            <Markdown text={meta.text ?? ""} />
          </div>
        </>
      );
    case "image":
      return <img class="preview-image" src={url} alt={meta.name} decoding="async" />;
    case "pdf":
      return <iframe class="preview-frame" src={url} title={meta.name} />;
    case "html":
    case "svg":
      // The gateway serves these with a sandbox CSP; the sandbox attribute keeps
      // scripts and same-origin access off on this side too.
      return <iframe class="preview-frame" src={url} title={meta.name} sandbox="" />;
    case "directory":
      return (
        <div class="preview-unsupported">
          <DocumentIcon size={24} />
          <span class="preview-unsupported-title">{t("remote.preview.directory")}</span>
        </div>
      );
    case "binary":
      return (
        <div class="preview-unsupported">
          <DocumentIcon size={24} />
          <span class="preview-unsupported-title">{t("remote.preview.unsupported")}</span>
          <span class="preview-unsupported-body">{formatBytes(meta.size, store.locale)}</span>
        </div>
      );
  }
}

/** Share is offered only for what this browser can hand to another app (most computer browsers: nothing). */
function sharePlan(meta: RemoteFileMetaResponse): "file" | "text" | null {
  const text = !!meta.text && canShareText();
  const probe = new File([], meta.name, { type: previewShareType(meta.kind, meta.name) });
  return previewSharePlan(meta, { files: canShareFiles([probe]), text, android: currentPlatform().android });
}

/** HUD copy for a missing file or an unresolvable path, with a phone-shaped next step. */
function failureState(error: unknown): LoadState {
  const status = error instanceof TransportError ? error.status : 0;
  if (status === 404) {
    return { kind: "error", title: t("hud.markdownLink.fileNotFound"), help: t("hud.markdownLink.fileNotFound.help") };
  }
  if (status === 403 || status === 400) {
    return { kind: "error", title: t("hud.markdownLink.cannotOpen"), help: t("hud.markdownLink.unresolvedPath.help") };
  }
  return { kind: "error", title: t("hud.markdownLink.cannotOpen"), help: t("remote.preview.cannotOpen.help") };
}
