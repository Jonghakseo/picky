/** What the user gives a meeting: its context, its memo and its materials, folded into one row (`PickyHubMeetingDocuments.swift`). */
import type { JSX, RefObject } from "preact";
import { useRef, useState } from "preact/hooks";
import { hubTokens } from "../../../desktop/tokens/hub";
import { Icon, type SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { toggledTask } from "../../markdown/document";
import { HubMarkdown, HubMarkdownEditor, type MarkdownCommand, type MarkdownEditorHandle } from "../../markdown/HubMarkdown";
import { useMeetings, useSelected } from "../context";
import { isCapturing, memoTime } from "../model/detail";
import { documentsPreview, memoChange, type DocumentKind } from "../model/documents";
import { unreadCount } from "../model/materials";
import type { MeetingDetail } from "../types";
import { Materials } from "./Materials";
import { Label, Note, SmallLink } from "./parts";

const COPY = {
  context: { title: "hub.meetings.context.title", hint: "hub.meetings.context.hint", write: "hub.meetings.context.write", placeholder: "hub.meetings.context.placeholder" },
  memo: { title: "hub.meetings.memo.title", hint: "hub.meetings.memo.hint", write: "hub.meetings.memo.write", placeholder: "hub.meetings.memo.placeholder" },
} as const;
const CHANGED: Record<DocumentKind, string> = { context: "hub.meetings.context.changed", memo: "hub.meetings.memo.changed", materials: "hub.meetings.materials.changed" };

const TOOLS: readonly { icon: SymbolName; label: string; command: MarkdownCommand }[] = [
  { icon: "textformat.size", label: "markdown.toolbar.heading", command: { kind: "style", style: "heading" } },
  { icon: "bold", label: "markdown.toolbar.bold", command: { kind: "bold" } },
  { icon: "list.bullet", label: "markdown.toolbar.list", command: { kind: "style", style: "bullet" } },
  { icon: "checklist", label: "markdown.toolbar.task", command: { kind: "style", style: "task" } },
];

/** `time` answers the recording's position when its button is pressed. Without it there is no clock. */
function Toolbar({ editor, time }: { editor: RefObject<MarkdownEditorHandle | null>; time: (() => string | undefined) | undefined }): JSX.Element {
  const button = (icon: SymbolName, label: string, onPress: () => void): JSX.Element => <button key={icon} type="button" class="hb-focus" aria-label={t(label)} title={t(label)} onPointerDown={(event) => event.preventDefault()} onClick={onPress}><Icon name={icon} size={12} /></button>;
  return (
    <div class="hm-toolbar" role="toolbar">
      {TOOLS.map(({ icon, label, command }) => button(icon, label, () => editor.current?.perform(command)))}
      {time && <><i />{button("clock", "markdown.toolbar.time", () => { const at = time(); if (at) editor.current?.perform({ kind: "insertTime", time: at }); })}</>}
      <span>{t("markdown.badge")}</span>
    </div>
  );
}

function Editor({ kind, saved, onClose }: { kind: "context" | "memo"; saved: string | undefined; onClose: () => void }): JSX.Element {
  const { busy } = useMeetings();
  const { meeting, saveDocument } = useSelected();
  const [text, setText] = useState(() => (saved ?? "").trim());
  /** The memo this text started from. */
  const [base, setBase] = useState(saved ?? "");
  const editor = useRef<MarkdownEditorHandle | null>(null);
  const change = kind === "memo" ? memoChange(base, saved ?? "") : ({ kind: "none" } as const);
  const save = (): void => {
    if (busy.has(kind) || change.kind === "conflict") return;
    void saveDocument(kind, text.trim(), kind === "memo" ? base : undefined).then((went) => { if (went) onClose(); });
  };
  const { minimumEditorHeight, maximumEditorHeight } = hubTokens.meetingDocumentSection;
  return (
    <div class="hm-editor">
      <div class="hm-editor-frame">
        <Toolbar editor={editor} time={kind === "memo" && isCapturing(meeting) ? () => memoTime(meeting, Date.now()) : undefined} />
        <div class="hm-editor-text">
          {text === "" && <p aria-hidden="true">{t(COPY[kind].placeholder)}</p>}
          <HubMarkdownEditor label={t(COPY[kind].title)} value={text} handle={editor} minHeight={minimumEditorHeight} maxHeight={maximumEditorHeight} onInput={setText} onSubmit={save} onCancel={onClose} />
        </div>
        {change.kind === "appended" && <p class="hm-editor-notice"><Icon name="arrow.down.to.line" size={10} />{t(change.added === 1 ? "hub.meetings.document.appended.one" : "hub.meetings.document.appended.other", change.added)}</p>}
        {change.kind === "conflict" && (
          <>
            <p class="hm-editor-notice" data-conflict="" role="alert"><Icon name="exclamationmark.triangle" size={10} />{t("hub.meetings.document.conflict")}</p>
            <HubButton title={t("hub.meetings.document.reload")} role="secondary" icon="arrow.clockwise" onPress={() => { setText(saved ?? ""); setBase(saved ?? ""); }} />
          </>
        )}
      </div>
      {kind === "context" && <Note text={t("hub.meetings.context.hint")} />}
      <div class="hm-editor-buttons">
        <HubButton title={t("common.save")} isBusy={busy.has(kind)} isEnabled={change.kind !== "conflict"} onPress={save} />
        <HubButton title={t("common.cancel")} role="secondary" onPress={onClose} />
        <span aria-hidden="true">{t("hub.meetings.document.shortcuts")}</span>
      </div>
    </div>
  );
}

function Document({ kind, text }: { kind: "context" | "memo"; text: string | undefined }): JSX.Element {
  const { actions, busy } = useMeetings();
  const { saveDocument } = useSelected();
  const [isEditing, setEditing] = useState(false);
  const written = (text ?? "").trim();
  const toggle = (line: number): void => {
    const toggled = toggledTask(written, line);
    if (toggled !== undefined) void saveDocument(kind, toggled, kind === "memo" ? written : undefined);
  };
  return (
    <section class="hm-document" data-kind={kind}>
      <header><Label text={t(COPY[kind].title)} />{!isEditing && written !== "" && <SmallLink title={t("hub.meetings.document.edit")} onPress={() => setEditing(true)} />}</header>
      {isEditing ? <Editor kind={kind} saved={text} onClose={() => setEditing(false)} />
        : written === "" ? <><Note text={t(COPY[kind].hint)} /><HubButton title={t(COPY[kind].write)} role="secondary" icon="square.and.pencil" isBusy={busy.has(kind)} onPress={() => setEditing(true)} /></>
          : <div class="hm-panel hm-document-text"><HubMarkdown markdown={written} onToggleTask={toggle} onOpenLink={actions.openLink} /></div>}
    </section>
  );
}

export function Documents({ detail }: { detail: MeetingDetail }): JSX.Element {
  const { busy } = useMeetings();
  const { meeting, areDocumentsOpen: isOpen, setDocumentsOpen, offer, summarizeAgain } = useSelected();
  const [preview, unread] = [documentsPreview(detail), unreadCount(detail.materials)];
  return (
    <>
      <button type="button" class="hm-documents-row hb-focus" aria-expanded={isOpen} aria-label={t("hub.meetings.docs.title")} onClick={() => setDocumentsOpen(!isOpen)}>
        <Icon name={isOpen ? "chevron.down" : "chevron.right"} size={10} /><strong>{t("hub.meetings.docs.title")}</strong>
        {!isOpen && preview && <span class="hm-documents-preview">{preview}</span>}
        {!isOpen && unread > 0 && <span class="hm-documents-unread"><Icon name="exclamationmark.triangle.fill" size={10} />{t("hub.meetings.materials.unread", unread)}</span>}
      </button>
      {isOpen && (
        <div class="hm-documents">
          {meeting.status === "planned" && <Note text={t("hub.meetings.docs.planned.hint")} />}
          <Document kind="context" text={detail.context} />
          <Document kind="memo" text={detail.memo} />
          <Materials materials={detail.materials} />
        </div>
      )}
      {offer && <div class="hm-panel hm-offer"><Icon name="info.circle" size={11} /><p>{t(CHANGED[offer])}</p><HubButton title={t("hub.meetings.context.resummarize")} role="secondary" icon="text.badge.checkmark" isBusy={busy.has("retry")} onPress={summarizeAgain} /></div>}
    </>
  );
}
