/**
 * A message opened as a report: the full text in a reading view, where a long reply is
 * easier to follow than inside a bubble. The HUD opens its report window from the bubble's
 * hover icon (`openAsReport`); the phone opens this sheet from the same action.
 */
import { useContext, useEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";

import { canShareText, shareOut } from "../share-out";
import { useDialog } from "../use-dialog";
import { t } from "./i18n";
import { Markdown, MarkdownFormContext } from "./markdown/Markdown";

export interface ReportDocument {
  title: string;
  markdown: string;
}

export interface ReportSheetProps {
  report: ReportDocument;
  onDismiss: () => void;
  onOpenExternal?: ((url: string) => void) | undefined;
  onOpenFile?: ((path: string) => void) | undefined;
}

export function ReportSheet({ report, onDismiss, onOpenExternal, onOpenFile }: ReportSheetProps): JSX.Element {
  const dialog = useDialog<HTMLDivElement>({ onDismiss });
  const form = useContext(MarkdownFormContext) === "macMessage" ? "macDocument" : "message";
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );

  function copyMarkdown(): void {
    // Nothing else to try when the page has no clipboard access, so a refused write is ignored.
    try {
      void navigator.clipboard
        ?.writeText(report.markdown)
        .then(() => {
          setCopied(true);
          if (timer.current !== null) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1500);
        })
        .catch(() => undefined);
    } catch {
      // Same as a refused write.
    }
  }

  return (
    <div class="sheet-backdrop report-sheet" onClick={onDismiss}>
      <div
        class="sheet-panel report-panel"
        role="dialog"
        aria-modal="true"
        aria-label={report.title}
        ref={dialog}
        onClick={(event: MouseEvent) => event.stopPropagation()}
      >
        <div class="sheet-head">
          <span class="sheet-title report-title">{report.title}</span>
          {/* Share to another app, where the browser can (most computer browsers cannot, and get no button). */}
          {report.markdown.length > 0 && canShareText() ? (
            <button class="report-copy report-share" type="button" onClick={() => void shareOut({ title: report.title, text: report.markdown })}>
              {t("remote.share")}
            </button>
          ) : null}
          <button class="report-copy" type="button" title={t("hud.report.copyMarkdown.help")} onClick={copyMarkdown}>
            {copied ? t("hud.report.copied") : t("hud.report.copy")}
          </button>
          <button class="sheet-close" type="button" onClick={onDismiss}>
            <span aria-hidden="true">✕</span>
            <span class="sr-only">{t("common.close")}</span>
          </button>
        </div>
        <div class="sheet-body report-body">
          {report.markdown.length === 0 ? (
            <p class="report-empty">{t("hud.report.empty")}</p>
          ) : (
            <Markdown class="md md--report" form={form} text={report.markdown} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />
          )}
        </div>
      </div>
    </div>
  );
}
