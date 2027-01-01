/**
 * The room composer.
 *
 * Source: Picky/HUD/Conversation/PickyConversationComposerView.swift and its
 * policy file. Every decision (what the send button does, what the placeholder
 * says, when the stop button exists, how a queue is restored) comes from
 * `../policy/composer.ts` and `../policy/stop.ts`; this file only assembles
 * controls and sends commands.
 */
import { connectionDetailsOpen } from "../../app/connection-grace";
import type { ConnectionNotice } from "../../app/connection-notice";
import type { JSX, RefObject, TargetedClipboardEvent, TargetedEvent, TargetedKeyboardEvent } from "preact";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";

import type { PickyAgentSession, ThinkingLevel } from "../../../../src/protocol";
import type { PickyReplyReference } from "../../../../src/protocol-reply-reference";
import type { RemoteCommand, RemoteDictationAvailability } from "../../../../src/remote/protocol";
import { currentPlatform } from "../../app/platform";
import type { RoomActions } from "../contract";
import { ArrowshapeTurnUpLeft, ArrowTurnDownRight, ArrowUp, ChevronDownSmall, DocOnDoc, Folder, Mic, Paperclip, Photo, PlayFill, StopFill, Terminal, VoiceWarning, Waveform, Xmark } from "../icons";
import { CameraIcon, DocumentIcon } from "../../ui/icons";
import { useDialog } from "../../ui/use-dialog";
import type { AttachChoice } from "../policy/attachment";
import { ANY_ATTACHMENT_ACCEPT, FILE_ACCEPT, attachChoices } from "../policy/attachment";
import { t } from "../i18n";
import type { QueueEdit } from "../MessageList";
import type { AutocompleteItem } from "../policy/autocomplete";
import { mentionKind, movedSelectionIndex, shouldForceOnTab } from "../policy/autocomplete";
import type { SubmitKind } from "../policy/composer";
import {
  afterCurrentReplySubmitKind,
  canStop,
  composerBorderState,
  defaultSubmitKind,
  draftAppendingTranscript,
  effectiveBashMode,
  placeholderKey,
  returnKeyAction,
  settingsChipParts,
  submitPresentation,
  submitStatus,
} from "../policy/composer";
import { pastedImageFiles, pastedImageName } from "../policy/composer-extras";
import { replyPreview } from "../policy/reply";
import { stopInsideMenu } from "./sheet-anchor";
import { showsPendingBubble, type PendingImage } from "../policy/pending-send";
import type { HistoryPosition } from "../policy/history";
import { stepHistory, submittedUserTexts } from "../policy/history";
import { sendTimingOptions } from "../policy/schedule";
import { SingleFlightSubmitter, draftAfterFailedSend } from "../policy/submit";
import type { SlashCommand } from "../policy/slash";
import { SLASH_SOURCE_LABEL, isSlashListStale, parseSlashCommands, slashCompletion, slashKeyAction, slashQuery, slashSuggestions } from "../policy/slash";
import type { AbortScope, StopChoice } from "../policy/stop";
import { stopChoiceForSession } from "../policy/stop";
import { locale } from "../i18n";
import { parseRuntimeOptions, type RuntimeOptionsState } from "../policy/runtime-options";
import { SendTimingMenu, SettingsSheet } from "../lazy-sheets";
import { StopChoiceSheet } from "./StopChoiceSheet";
import { useAutocomplete } from "./useAutocomplete";
import { useDictation } from "./useDictation";
import { AttachmentChipList, attachmentFailureText, useAttachmentChips, type Attachment } from "./attachments";
import "../styles/composer-parity.css";

export type { Attachment } from "./attachments";

export interface EditFiles {
  count: number;
  discard: () => void;
}

export interface ComposerProps {
  /** The session this composer sends to; ignored in the main room. */
  sessionId: string;
  isMain: boolean;
  session?: PickyAgentSession;
  mainBusy: boolean;
  macConnected: boolean;
  /** The phone's socket to the gateway is open (`RoomViewModel.online`). */
  online: boolean;
  /** Why sending is paused, said in the empty field: a line of its own would move the conversation (`RoomViewModel`). */
  connectionNotice?: ConnectionNotice;
  dictationAvailability: RemoteDictationAvailability;
  draft: string;
  onDraft: (text: string) => void;
  edit: QueueEdit | null;
  /** The draft set aside for the edit, which comes back once it is saved or cancelled. */
  restoredDraft?: string | undefined;
  /** A refused send's text, for the draft. */
  onSendBack: (text: string) => void;
  /** The edit is saved or cancelled. */
  onEndEdit: () => void;
  /** Kept current by the composer: the files added to the edit, which the room counts and drops when it ends the edit itself. */
  editFiles?: RefObject<EditFiles> | undefined;
  /** The message the next send replies to, shown as a chip above the field. An edit of a queued message leaves it out. */
  replyTo?: PickyReplyReference | null;
  /** Sets or clears the reply: its chip's remove button, a sent message, and a failed send that puts it back. */
  onReplyChange?: (reply: PickyReplyReference | null | ((current: PickyReplyReference | null) => PickyReplyReference | null)) => void;
  actions: RoomActions;
  send: (command: RemoteCommand) => Promise<boolean>;
  /**
   * A message is leaving: the room shows it as "sending" until the conversation has it (policy/pending-send.ts). Returns
   * the bubble's id, which `onSendEnd` settles with the Mac's answer. Not called for sends that get no bubble.
   */
  onSendStart?: (text: string, images: readonly PendingImage[]) => string;
  onSendEnd?: (id: string, ok: boolean) => void;
}

/**
 * One composer per room. A different room is a different conversation, so its image chips, recording,
 * send in flight and failure notes must not carry over (the HUD resets them on `session.id`); keying
 * the body by room gives it a fresh start while the draft, which lives in the room view, is untouched.
 */
export function Composer(props: ComposerProps): JSX.Element {
  return <ComposerBody key={props.sessionId} {...props} />;
}

function ComposerBody(props: ComposerProps): JSX.Element {
  const { session, isMain, sessionId, draft, onDraft, actions, send } = props;
  const [focused, setFocused] = useState(false);
  const [composing, setComposing] = useState(false);
  const isEditing = props.edit !== null;
  const chips = useAttachmentChips(actions.upload, isEditing);
  const { attachments, setAttachments, attach } = chips;
  if (props.editFiles) props.editFiles.current = { count: isEditing ? attachments.length : 0, discard: () => chips.discardEdited() };
  // Saved and cancelled edits leave no files behind; what is left was added to a message that went out without it.
  useLayoutEffect(() => {
    if (!isEditing) chips.keepEdited();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEditing]);
  const [timingOpen, setTimingOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [runtime, setRuntime] = useState<RuntimeOptionsState>({ status: "loading" });
  const [stopSheet, setStopSheet] = useState<Exclude<StopChoice, "immediate"> | null>(null);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const cameraInput = useRef<HTMLInputElement | null>(null);
  const photosInput = useRef<HTMLInputElement | null>(null);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const editor = useRef<HTMLTextAreaElement | null>(null);
  const [caret, setCaret] = useState<number | undefined>(undefined);
  const slashWord = isMain ? null : slashQuery(draft, caret ?? draft.length);
  const slash = useSlashCommands(isMain ? null : sessionId, slashWord, focused, actions);
  const auto = useAutocomplete({
    sessionId: isMain ? null : sessionId,
    draft,
    caret,
    composing,
    slashActive: slashWord !== null,
    disabled: !props.online || !props.macConnected,
    query: actions.query,
  });
  const pointerKeyboard = useHardwareKeyboard();
  // The paperclip's choices (policy/attachment.ts): a menu on an Android phone, one picker on a computer and on iOS.
  const attachMenu = attachChoices({ touchScreen: !pointerKeyboard, ios: currentPlatform().ios });
  // An arrow key proves a hardware keyboard even where the pointer is a finger
  // (an iPad with a keyboard case), so Return then takes the selected row.
  const [keyboardSeen, setKeyboardSeen] = useState(false);
  const hardwareKeyboard = pointerKeyboard || keyboardSeen;
  // Esc hides the list for the draft it was pressed on; typing brings it back.
  const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null);
  const suggestions = slash && slashDismissedFor !== draft ? slashSuggestions(draft, caret, slash) : [];
  // The slash command word is the local list; arguments, `@` mentions and paths come from Pi's provider.
  const listKind: "slash" | "auto" | null = suggestions.length > 0 ? "slash" : auto.items.length > 0 ? "auto" : null;
  const rows = listKind === "slash" ? slashRows(suggestions) : listKind === "auto" ? autoRows(auto.items, auto.prefix) : [];
  const [slashIndex, setSlashIndex] = useState(0);
  const selectedSlash = Math.min(slashIndex, Math.max(0, rows.length - 1));
  const pendingCaret = useRef<number | null>(null);
  // Browsing sent messages with the arrow keys; reads the messages only when a key is pressed.
  const historyPosition = useRef<HistoryPosition | null>(null);
  const latestMessages = useRef(session?.messages);
  latestMessages.current = session?.messages;
  // The room can change under a send that is still in flight; its failure must not touch the new room.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // One send at a time: Return pressed again while the first send waits for the
  // Mac would otherwise post the same text again under a new command id.
  const [sending, setSending] = useState(false);
  // The one in flight is the save of an edit, which locks what it took; a plain send leaves an edit begun after it open.
  const [savingEdit, setSavingEdit] = useState(false);
  const [submitter] = useState(() => new SingleFlightSubmitter(setSending));
  const slashListId = `slash-${sessionId}`;

  const status = session?.status ?? "waiting_for_input";
  const sendStatus = submitStatus(status, session?.agentCycle?.phase);
  const bashMode = isMain ? "none" : effectiveBashMode(draft, attachments.length);
  const isRunning = status === "running";
  const border = composerBorderState({ bashMode, isRunning, isFocused: focused });
  const submitKind: SubmitKind = isMain ? "steer" : defaultSubmitKind(sendStatus);
  const afterReplyKind = isMain ? null : afterCurrentReplySubmitKind(sendStatus);
  const uploading = attachments.some((item) => !item.uploadId && !item.failed);
  const canSend = draft.trim().length > 0 || attachments.some((item) => item.uploadId);
  // With a message typed the field no longer says why sending waits (its placeholder), so the button and Return answer with the details.
  const explainsConnection = canSend && props.connectionNotice !== undefined;
  const sendEnabled = canSend && props.online && props.macConnected && !uploading && !sending;

  const dictation = useDictation({
    availability: props.dictationAvailability,
    send: actions.dictate,
    onTranscript: (text) => onDraft(draftAppendingTranscript(draft, text)),
  });

  // The draft survives a reload for a new PWA build; these do not.
  const dictationLive = dictation.state.kind === "preparing" || dictation.state.kind === "listening" || dictation.state.kind === "transcribing";
  const holdsUnsavedWork = attachments.length > 0 || sending || dictationLive || props.edit !== null;
  // `actions` is rebuilt on every render; only the boolean decides when to hold and release.
  const holdReload = useRef(actions.holdReload);
  holdReload.current = actions.holdReload;
  useEffect(() => (holdsUnsavedWork ? holdReload.current?.() : undefined), [holdsUnsavedWork]);

  // The textarea grows with the text, up to the HUD's four-line canvas. Its line height differs
  // by device (styles/phone.css), so the four-line limit is the field's own max-height.
  useEffect(() => {
    const node = editor.current;
    if (!node) return;
    node.style.height = "auto";
    const limit = Number.parseFloat(getComputedStyle(node).maxHeight);
    node.style.height = `${Number.isFinite(limit) ? Math.min(node.scrollHeight, limit) : node.scrollHeight}px`;
    // Accepting a suggestion rewrites the draft; put the caret after "/name ".
    if (pendingCaret.current !== null) {
      node.setSelectionRange(pendingCaret.current, pendingCaret.current);
      setCaret(pendingCaret.current);
      pendingCaret.current = null;
    }
  }, [draft]);

  // With the list, not a frame after it: an arrow pressed in between would be set back to the first row.
  useLayoutEffect(() => setSlashIndex(0), [draft, auto.items]);

  function acceptSlash(command: SlashCommand): void {
    const next = slashCompletion(draft, caret, command);
    pendingCaret.current = next.caret;
    onDraft(next.text);
    editor.current?.focus();
  }

  async function acceptAutocomplete(item: AutocompleteItem): Promise<void> {
    const applied = await auto.accept(item);
    if (!applied) return;
    pendingCaret.current = applied.caret;
    onDraft(applied.text);
    editor.current?.focus();
  }

  function acceptRow(index: number): void {
    if (listKind === "slash") {
      const command = suggestions[index];
      if (command) acceptSlash(command);
    } else if (listKind === "auto") {
      const item = auto.items[index];
      if (item) void acceptAutocomplete(item);
    }
  }

  const trackCaret = (event: TargetedEvent<HTMLTextAreaElement>): void => setCaret(event.currentTarget.selectionStart);

  /** Arrow keys move through the slash list, Return or Tab take the row, Esc closes it, as in the HUD. */
  function handleSlashKey(event: TargetedKeyboardEvent<HTMLTextAreaElement>, composingNow: boolean): boolean {
    const count = rows.length;
    const action = slashKeyAction({
      key: event.key,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      composing: composingNow,
      keyboard: hardwareKeyboard,
    });
    if (action === "none") return false;
    event.preventDefault();
    switch (action) {
      case "next":
      case "previous": {
        setKeyboardSeen(true);
        setSlashIndex(movedSelectionIndex(selectedSlash, count, action === "next" ? "down" : "up"));
        break;
      }
      case "accept":
        acceptRow(selectedSlash);
        break;
      case "dismiss":
        if (listKind === "auto") auto.dismiss();
        else setSlashDismissedFor(draft);
        break;
    }
    return true;
  }

  function closeTiming(): void {
    setTimingOpen(false);
    if (hardwareKeyboard) editor.current?.focus();
  }

  const uploadIds = useMemo(
    () => attachments.map((item) => item.uploadId).filter((id): id is string => typeof id === "string"),
    [attachments],
  );

  const clear = useCallback(() => {
    onDraft("");
    setAttachments([]);
  }, [onDraft, setAttachments]);

  const submit = useCallback(
    async (kind: SubmitKind) => {
      const text = draft.trim();
      const edit = props.edit;
      if (edit) {
        // An edit keeps its draft until the Mac accepts it: clearing early would
        // also leave edit mode, and a retry would then send a new message.
        setSavingEdit(true);
        const files = attachments.filter((item) => item.uploadId).map((item) => item.key);
        await submitter.run<RemoteCommand>({
          take: () => {
            if (text.length === 0 && uploadIds.length === 0) return null;
            const uploads = uploadIds.length > 0 ? { uploadIds } : {};
            return edit.kind === "scheduled"
              ? { type: "session.scheduled.edit", sessionId, scheduledId: edit.scheduledId, text, ...uploads }
              : { type: "session.queue.edit", sessionId, itemId: edit.itemId, text, ...uploads };
          },
          send,
          onSuccess: () => {
            if (!alive.current) {
              // The person has moved to another room: this one opens again with the draft, not with the saved words.
              if (actions.loadDraft() === draft) actions.saveDraft(props.restoredDraft ?? "");
              return;
            }
            chips.discardEdited(files);
            props.onEndEdit();
          },
        });
        setSavingEdit(false);
        return;
      }
      const replyTo = props.replyTo ?? undefined;
      await submitter.run({
        take: () => {
          if (text.length === 0 && uploadIds.length === 0) return null;
          const reply = replyTo ? { replyTo } : {};
          const command: RemoteCommand = isMain
            ? { type: "main.send", text, uploadIds: uploadIds.length > 0 ? uploadIds : undefined, ...reply }
            : { type: "session.send", sessionId, text, kind, uploadIds: uploadIds.length > 0 ? uploadIds : undefined, ...reply };
          const images: PendingImage[] = attachments
            .filter((item) => item.uploadId)
            .map((item) => (item.previewUrl ? { name: item.name, previewUrl: item.previewUrl } : { name: item.name }));
          // The bubble shows the moment the text leaves, not when the Mac's copy of it comes back.
          const pendingId = showsPendingBubble(text, images.length, isMain) ? props.onSendStart?.(text, images) : undefined;
          const snapshot = { command, draft, attachments, pendingId, replyTo };
          // Clear before the round trip so Return visibly worked.
          onDraft("");
          setAttachments([]);
          if (replyTo) props.onReplyChange?.(null);
          return snapshot;
        },
        send: async (snapshot) => {
          let ok = false;
          try {
            ok = await send(snapshot.command);
          } finally {
            if (snapshot.pendingId !== undefined) props.onSendEnd?.(snapshot.pendingId, ok);
          }
          return ok;
        },
        onFailure: (snapshot) => {
          if (!alive.current) {
            // The person has moved to another room: keep the text for this one without touching that room's draft.
            actions.saveDraft(draftAfterFailedSend(actions.loadDraft(), snapshot.draft));
            return;
          }
          props.onSendBack(snapshot.draft);
          // Joins the chips of that time's composer, which was not editing: the draft's, as its text.
          setAttachments((list) => [...snapshot.attachments, ...list]);
          const failedReply = snapshot.replyTo;
          if (failedReply) props.onReplyChange?.((current) => current ?? failedReply);
        },
      });
    },
    [attachments, chips, draft, isMain, onDraft, props, send, sessionId, submitter, uploadIds],
  );

  function cancelEdit(): void {
    chips.discardEdited();
    props.onEndEdit();
  }

  // A bubble's "답장" puts its quote above the field: the person writes the reply next.
  useEffect(() => {
    if (props.replyTo) editor.current?.focus();
  }, [props.replyTo]);

  // Files another app shared to this room (screens/ShareScreen.tsx) become chips once the composer is here. Not sent.
  useEffect(() => {
    const shared = actions.takeSharedFiles?.() ?? [];
    if (shared.length > 0) void attach(shared.map((file) => ({ file, name: file.name })));
    // Once per composer (one per room).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The paperclip: a computer or an iPhone opens its one picker; an Android phone asks camera, photos or files first. */
  function openAttach(): void {
    if (attachMenu === null) fileInput.current?.click();
    else setAttachMenuOpen(true);
  }

  function pickAttach(choice: AttachChoice): void {
    const input = choice === "camera" ? cameraInput : choice === "photos" ? photosInput : fileInput;
    // The picker opens inside the tap, before the menu closes and its history entry is stepped back.
    input.current?.click();
    setAttachMenuOpen(false);
  }

  const onPicked = (event: TargetedEvent<HTMLInputElement>): void => {
    void attach(Array.from(event.currentTarget.files ?? []).map((file) => ({ file, name: file.name })));
    event.currentTarget.value = "";
  };

  /** Asks the daemon for the model list. A list already loaded stays on screen if a reload fails. */
  async function loadRuntimeOptions(): Promise<void> {
    const response = await actions.query({ type: "session.runtimeOptions", sessionId });
    if (response.ok) setRuntime({ status: "loaded", options: parseRuntimeOptions(response.data) });
    else setRuntime((previous) => (previous.status === "loaded" ? previous : { status: "failed", reason: response.error.code === "macOffline" ? "macOffline" : "other" }));
  }

  function openSettings(): void {
    setSettingsOpen(true);
    setRuntime((previous) => (previous.status === "loaded" ? previous : { status: "loading" }));
    void loadRuntimeOptions();
  }

  function retryRuntimeOptions(): void {
    setRuntime({ status: "loading" });
    void loadRuntimeOptions();
  }

  /** A pasted screenshot becomes a chip through the same upload as the paperclip. Other pastes are left to the browser. */
  function onPaste(event: TargetedClipboardEvent<HTMLTextAreaElement>): void {
    const images = pastedImageFiles(event.clipboardData?.items);
    if (images.length === 0) return;
    event.preventDefault();
    const now = new Date();
    void attach(images.map((file, index) => ({ file, name: pastedImageName(file, now, index) })));
  }

  function stop(): void {
    if (isMain) {
      void send({ type: "main.abort" });
      return;
    }
    if (!session) return;
    const choice = stopChoiceForSession(session);
    if (choice === "immediate") {
      // Nothing runs in the background, so the Mac's stop is the whole session's (`stop(scope: .all)`), as the menu's is.
      void abort("all");
      return;
    }
    setStopSheet(choice);
  }

  /** Like the HUD's stop: the Pickle's stop holds queued messages, with their images, for the user to send or delete. */
  async function abort(scope: AbortScope): Promise<void> {
    setStopSheet(null);
    await send({ type: "session.abort", sessionId, scope });
  }

  const placeholder = props.connectionNotice
    ? t(props.connectionNotice === "macOffline" ? "remote.room.composer.macOffline" : "remote.room.composer.reconnecting")
    : isMain
      ? t("remote.room.composer.placeholder.steer")
      : t(placeholderKey(sendStatus, session?.agentCycle?.phase === "compacting"));
  // The Picky room only sends; it has no follow-up of its own.
  const submit_ = submitPresentation(isMain ? null : submitKind, bashMode);
  const showStop = isMain ? props.mainBusy : canStop(status, (session?.messages ?? []).length > 0);

  return (
    <>
      <VoiceRow dictation={dictation} />
      <Note attachments={attachments} />
      {props.edit ? <EditNote edit={props.edit} saving={savingEdit} onCancel={cancelEdit} /> : null}
      <div class="room-composer">
        {/* How many suggestions there are, said once when the list changes. */}
        <span class="sr-only" role="status">
          {rows.length > 0 ? (rows.length === 1 ? t("remote.room.slash.count.one", rows.length) : t("remote.room.slash.count.other", rows.length)) : ""}
        </span>
        {rows.length > 0 ? (
          <SlashPanel
            id={slashListId}
            rows={rows}
            selectedIndex={hardwareKeyboard ? selectedSlash : -1}
            onHover={setSlashIndex}
            onAccept={acceptRow}
          />
        ) : null}
        <div class={`composer is-${border}`}>
          {props.replyTo && !props.edit ? <ReplyChip reply={props.replyTo} onClear={() => props.onReplyChange?.(null)} /> : null}
          <AttachmentChipList chips={chips} />
          <textarea
            ref={editor}
            class="composer-editor"
            rows={1}
            value={draft}
            // A save takes what is here, and its answer puts the draft back.
            readOnly={isEditing && savingEdit}
            placeholder={placeholder}
            // A multi-line textbox with list autocomplete: the caret stays in the
            // field while the list's active row is announced. `role="combobox"`
            // is not allowed on a textarea, and a textbox needs no aria-expanded.
            aria-label={placeholder}
            aria-autocomplete="list"
            aria-controls={rows.length > 0 ? slashListId : undefined}
            aria-activedescendant={rows.length > 0 && hardwareKeyboard ? slashOptionId(slashListId, selectedSlash) : undefined}
            onInput={(event: TargetedEvent<HTMLTextAreaElement>) => {
              setCaret(event.currentTarget.selectionStart);
              onDraft(event.currentTarget.value);
            }}
            onPaste={onPaste}
            onSelect={trackCaret}
            onClick={trackCaret}
            onKeyUp={trackCaret}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            onCompositionStart={() => setComposing(true)}
            onCompositionEnd={() => setComposing(false)}
            onKeyDown={(event: TargetedKeyboardEvent<HTMLTextAreaElement>) => {
              // Korean IME: Return while composing commits the syllable. Safari
              // reports that keydown with keyCode 229 after compositionend.
              const imeComposing = composing || event.isComposing || event.keyCode === 229;
              if (imeComposing && event.key === "Enter") {
                event.stopPropagation();
                return;
              }
              if (rows.length > 0 && handleSlashKey(event, imeComposing)) return;
              const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
              // Tab asks Pi for a path completion, but only with a word to complete, so it stays the way out of the field.
              if (
                event.key === "Tab" && plain && !imeComposing && hardwareKeyboard && auto.canForce &&
                shouldForceOnTab(draft, event.currentTarget.selectionStart)
              ) {
                event.preventDefault();
                auto.requestForced();
                return;
              }
              // Up on an empty draft recalls the last message sent; the list, when open, took the arrow above.
              if ((event.key === "ArrowUp" || event.key === "ArrowDown") && plain && !imeComposing && !isMain) {
                const step = stepHistory(
                  event.key === "ArrowUp" ? "older" : "newer",
                  submittedUserTexts(latestMessages.current),
                  draft,
                  event.currentTarget.selectionStart,
                  historyPosition.current,
                );
                if (step) {
                  event.preventDefault();
                  historyPosition.current = step.position;
                  pendingCaret.current = step.draft.length;
                  onDraft(step.draft);
                  return;
                }
              }
              const action = returnKeyAction({
                key: event.key,
                shiftKey: event.shiftKey,
                altKey: event.altKey,
                metaKey: event.metaKey,
                ctrlKey: event.ctrlKey,
                composing: imeComposing,
                hardwareKeyboard,
              });
              if (action === "none" || action === "newline") return;
              event.preventDefault();
              if (explainsConnection) connectionDetailsOpen.value = true;
              if (!sendEnabled) return;
              // The Picky room has no "after this reply": its queue is the main agent's.
              void submit(action === "submitAfterReply" && afterReplyKind !== null ? afterReplyKind : submitKind);
            }}
          />
          <div class="composer-actions">
            <div class="actions-leading">
              <button
                class="toolbar-icon"
                type="button"
                aria-label={t("hud.composer.attachment.accessibilityLabel")}
                aria-haspopup={attachMenu === null ? undefined : "menu"}
                onClick={openAttach}
              >
                <Paperclip />
              </button>
              {/* The paperclip button and its menu are the controls; these inputs only open the pickers. The one picker
                  (a computer, iOS) takes images and files together; with the menu "Files" takes the files and the other two images. */}
              <input
                ref={fileInput}
                class="sr-only"
                type="file"
                tabIndex={-1}
                aria-hidden="true"
                accept={attachMenu === null ? ANY_ATTACHMENT_ACCEPT : FILE_ACCEPT}
                multiple
                onChange={onPicked}
              />
              <input ref={cameraInput} class="sr-only" type="file" tabIndex={-1} aria-hidden="true" accept="image/*" capture="environment" onChange={onPicked} />
              <input ref={photosInput} class="sr-only" type="file" tabIndex={-1} aria-hidden="true" accept="image/*" multiple onChange={onPicked} />
              <button
                class={`toolbar-icon${dictation.state.kind === "listening" ? " is-active" : ""}`}
                type="button"
                aria-label={t("hud.composer.mic.accessibilityLabel")}
                disabled={dictation.state.kind === "transcribing"}
                onClick={dictation.toggle}
              >
                {dictation.state.kind === "listening" ? <Waveform /> : <Mic />}
              </button>
              {bashMode !== "none" ? (
                <span class={`bash-badge${bashMode === "private" ? " is-private" : ""}`}>
                  <Terminal />
                  <span class="bash-badge-text">{bashMode === "private" ? "!!" : "!"}</span>
                </span>
              ) : null}
            </div>
            <div class="actions-trailing">
              {isMain ? null : (
                <div class="actions-tools">
                  <SettingsChip session={session} onOpen={openSettings} />
                </div>
              )}
              <div class="actions-primary">
                {showStop ? (
                  <button
                    class="toolbar-icon is-stop"
                    type="button"
                    aria-label={t("hud.composer.stop.accessibilityLabel")}
                    onClick={stop}
                  >
                    <StopFill />
                  </button>
                ) : null}
                <div class={`send${sendEnabled ? "" : " is-disabled"}${timingOpen ? " is-menu-open" : ""}`}>
                  <button
                    class="send-main"
                    type="button"
                    aria-label={t(submit_.labelKey)}
                    disabled={!sendEnabled && !explainsConnection}
                    aria-haspopup={explainsConnection ? "dialog" : undefined}
                    onClick={(event) => {
                      if (!explainsConnection) return void submit(submitKind);
                      // iOS leaves the focus in the field, and the details closing would give it back with the keyboard.
                      event.currentTarget.focus();
                      connectionDetailsOpen.value = true;
                    }}
                  >
                    {submit_.icon === "play" ? <PlayFill /> : submit_.icon === "turnDownRight" ? <ArrowTurnDownRight /> : <ArrowUp />}
                  </button>
                  {isMain ? null : (
                    <>
                      <span class="send-divider" aria-hidden="true" />
                      <button
                        class="send-chevron"
                        type="button"
                        aria-label={t("hud.composer.sendTiming.accessibilityLabel")}
                        // An edit keeps its message's time; a new time here would schedule a second message (as on the Mac).
                        disabled={isEditing || !canSend || !props.online || !props.macConnected || sending || uploading}
                        onClick={() => setTimingOpen(true)}
                      >
                        <ChevronDownSmall />
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      {timingOpen ? (
        <SendTimingMenu
          onLoadFailed={() => setTimingOpen(false)}
          options={sendTimingOptions({
            now: Date.now(),
            locale: locale(),
            canSendAfterCurrentReply: afterReplyKind !== null,
          })}
          onAfterCurrentReply={() => {
            setTimingOpen(false);
            void submit(afterReplyKind ?? "followUp");
          }}
          onSchedule={(delayMs) => {
            setTimingOpen(false);
            const text = draft.trim();
            void submitter.run<RemoteCommand>({
              // Attachments ride along as file paths in the scheduled text, as on the Mac.
              take: () =>
                text.length === 0 && uploadIds.length === 0
                  ? null
                  : { type: "session.schedule", sessionId, text, delayMs, ...(uploadIds.length > 0 ? { uploadIds } : {}), ...(props.replyTo ? { replyTo: props.replyTo } : {}) },
              send,
              onSuccess: () => {
                clear();
                props.onReplyChange?.((current) => current === props.replyTo ? null : current);
              },
            });
          }}
          onDismiss={closeTiming}
        />
      ) : null}
      {settingsOpen ? (
        <SettingsSheet
          onLoadFailed={() => setSettingsOpen(false)}
          runtime={runtime}
          onRetryRuntime={retryRuntimeOptions}
          model={session?.currentAssistantRun?.model}
          thinkingLevel={session?.currentAssistantRun?.thinkingLevel as ThinkingLevel | undefined}
          fastMode={session?.fastMode === true}
          fastModeSupported={session?.fastModeSupported === true}
          notifyMain={session?.notifyMainOnCompletion === true}
          notifyMacOS={session?.notifyMacOSOnCompletion === true}
          onSelectModel={(model) =>
            void send({ type: "session.setModel", sessionId, provider: model.provider, modelId: model.modelId })
          }
          onSelectThinking={(level) => void send({ type: "session.setThinking", sessionId, thinkingLevel: level })}
          onToggleFast={(enabled) => void send({ type: "session.setFast", sessionId, enabled })}
          onToggleNotify={(target, enabled) => void send({ type: "session.setNotify", sessionId, target, enabled })}
          onDismiss={() => setSettingsOpen(false)}
        />
      ) : null}
      {stopSheet ? (
        <StopChoiceSheet choice={stopSheet} onStop={(scope) => void abort(scope)} onDismiss={() => setStopSheet(null)} />
      ) : null}
      {attachMenuOpen && attachMenu ? (
        <AttachMenu choices={attachMenu} onPick={pickAttach} onDismiss={() => setAttachMenuOpen(false)} />
      ) : null}
    </>
  );
}

/**
 * The Pickle's slash commands, fetched once a "/" word is being typed and kept for the room. The list
 * is asked for again once it is a minute old and the field is used again (focus returns, or a new "/"
 * word starts), so a skill installed on the Mac shows up; the old list stays on screen meanwhile. A
 * failed fetch tries again the next time, not on every keystroke. `null` until a list is available.
 */
function useSlashCommands(sessionId: string | null, query: string | null, focused: boolean, actions: RoomActions): SlashCommand[] | null {
  const [held, setHeld] = useState<{ sessionId: string; commands: SlashCommand[]; fetchedAt: number } | null>(null);
  const inFlight = useRef<string | null>(null);
  const typing = query !== null;
  useEffect(() => {
    if (!sessionId || !typing || inFlight.current === sessionId) return;
    if (held?.sessionId === sessionId && !isSlashListStale(held.fetchedAt, Date.now())) return;
    inFlight.current = sessionId;
    void actions.query({ type: "session.slashCommands", sessionId }).then((response) => {
      if (inFlight.current !== sessionId) return;
      inFlight.current = null;
      if (response.ok) setHeld({ sessionId, commands: parseSlashCommands(response.data), fetchedAt: Date.now() });
    });
    // `actions` is rebuilt every render by the shell.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, typing, held, focused]);
  return held && held.sessionId === sessionId ? held.commands : null;
}

/** Rows above the composer, as `PickyComposerAutocompletePanelView` draws them. */
function slashOptionId(listId: string, index: number): string {
  return `${listId}-option-${index}`;
}

/** One row of the list above the composer: a slash command, or a path, mention or argument from Pi. */
interface PanelRow {
  id: string;
  title: string;
  badge?: string;
  description?: string;
  /** A file mention row carries a file or folder icon, as in the HUD. */
  icon?: "file" | "folder";
}

function slashRows(commands: readonly SlashCommand[]): PanelRow[] {
  return commands.map((command) => ({
    id: `${command.source}:${command.name}`,
    title: `/${command.name}`,
    badge: SLASH_SOURCE_LABEL[command.source],
    ...(command.description ? { description: command.description } : {}),
  }));
}

function autoRows(items: readonly AutocompleteItem[], prefix: string | undefined): PanelRow[] {
  return items.map((item, index) => ({
    id: `${index}:${item.value}`,
    title: item.label,
    ...(item.description ? { description: item.description } : {}),
    ...(mentionKind(prefix, item) ? { icon: mentionKind(prefix, item) as "file" | "folder" } : {}),
  }));
}

function SlashPanel({
  id,
  rows,
  selectedIndex,
  onHover,
  onAccept,
}: {
  id: string;
  rows: PanelRow[];
  /** Keyboard selection; -1 on a touch screen, where rows are only tapped. */
  selectedIndex: number;
  /** A pointer over a row moves the keyboard selection to it, as in the HUD. */
  onHover: (index: number) => void;
  onAccept: (index: number) => void;
}): JSX.Element {
  const panel = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    panel.current?.querySelector(".slash-row.is-selected")?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);
  return (
    <div class="slash-panel" id={id} role="listbox" aria-label={t("remote.room.slash.accessibilityLabel")} ref={panel}>
      {rows.map((row, index) => (
        <button
          key={row.id}
          id={slashOptionId(id, index)}
          // The caret stays in the composer; rows are reached with the arrows.
          tabIndex={-1}
          onPointerEnter={(event: PointerEvent) => {
            if (event.pointerType === "mouse") onHover(index);
          }}
          class={`slash-row${index === selectedIndex ? " is-selected" : ""}`}
          type="button"
          role="option"
          aria-selected={index === selectedIndex}
          // Keep the keyboard up: the textarea must not lose focus on the tap.
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onAccept(index)}
        >
          {row.icon ? (
            <span class={`slash-icon${row.icon === "folder" ? " is-folder" : ""}`} aria-hidden="true">
              {row.icon === "folder" ? <Folder /> : <DocOnDoc />}
            </span>
          ) : null}
          <span class="slash-name">{row.title}</span>
          {row.badge ? <span class="slash-source">{row.badge}</span> : null}
          {row.description ? <span class="slash-description">{row.description}</span> : null}
        </button>
      ))}
    </div>
  );
}

/**
 * True with a mouse or trackpad (a browser on the Mac, an iPad with a
 * keyboard case), where Return can send. A phone keyboard keeps Return as a
 * new line.
 */
function useHardwareKeyboard(): boolean {
  const query = "(hover: hover) and (pointer: fine)";
  const [matches, setMatches] = useState(() => globalThis.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const list = globalThis.matchMedia?.(query);
    if (!list) return;
    const update = (): void => setMatches(list.matches);
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, []);
  return matches;
}

/** Model and fast mode at a glance, opening the Pickle settings menu. */
/** Model, thinking level and Fast at a glance (`opus-5-6 · high`), opening the Pickle settings menu. */
function SettingsChip({ session, onOpen }: { session?: PickyAgentSession; onOpen: () => void }): JSX.Element {
  const { model, suffixes } = settingsChipParts(session?.currentAssistantRun, session?.fastMode === true, t("hud.composer.settings.chip.fast"));
  const value = [model, ...suffixes].filter((part): part is string => part !== null).join(", ");
  return (
    <button
      class="settings-chip"
      type="button"
      // The HUD's label plus its accessibilityValue: what it is, then what is set.
      aria-label={value ? `${t("hud.composer.settings.accessibilityLabel")}, ${value}` : t("hud.composer.settings.accessibilityLabel")}
      onClick={onOpen}
    >
      {model ? (
        <span class="chip-model">
          <span class="chip-text">{model}</span>
        </span>
      ) : null}
      {suffixes.map((suffix, index) => (
        <>
          {index > 0 || model ? (
            <span class="chip-sep" aria-hidden="true">
              ·
            </span>
          ) : null}
          <span class="chip-text">{suffix}</span>
        </>
      ))}
      {!model && suffixes.length === 0 ? <span class="chip-text">{t("hud.composer.settings.chip.empty")}</span> : null}
      <span class="chip-chevron" aria-hidden="true">
        <ChevronDownSmall />
      </span>
    </button>
  );
}

/** The one-line voice status the HUD shows above the composer while dictating. */
export function VoiceRow({ dictation }: { dictation: ReturnType<typeof useDictation> }): JSX.Element | null {
  const state = dictation.state;
  const now = useRecordingClock(state.kind === "listening" ? state.startedAt : undefined);
  if (state.kind === "idle") return null;
  let tone = "";
  let primary = "";
  let hint: string | null = null;
  switch (state.kind) {
    case "preparing":
      primary = t("hud.composer.voice.preparing");
      break;
    case "listening":
      tone = " is-listening";
      primary = t("hud.composer.voice.listening", elapsed(state.startedAt, now));
      hint = t("remote.room.voice.listening.hint");
      break;
    case "transcribing":
      primary = t("hud.composer.voice.transcribing");
      hint = t("hud.composer.voice.transcribing.hint");
      break;
    case "failed":
      tone = " is-failed";
      primary = t("hud.composer.voice.failed");
      hint = t("hud.composer.voice.failed.hint");
      break;
    case "permission":
      tone = " is-failed";
      primary = t("hud.composer.voice.permission");
      // The Safari settings path exists only on iOS; other browsers keep the setting per site.
      hint = t(currentPlatform().ios ? "remote.room.voice.permission.hint" : "remote.room.voice.permission.hint.browser");
      break;
    case "macUnavailable":
      tone = " is-failed";
      primary = t("remote.room.voice.macUnavailable");
      hint =
        state.reason === "macPermission"
          ? t("remote.room.voice.macUnavailable.permission.hint")
          : state.reason === "macService"
            ? t("remote.room.voice.macUnavailable.service.hint")
            : state.reason === "appClosed"
              ? t("remote.room.voice.macUnavailable.appClosed.hint")
              : null;
      break;
  }
  const recording = state.kind === "listening" || state.kind === "preparing";
  // The row is a live region: the timer changes every second, so a screen reader hears the state without it, once.
  const ticking = state.kind === "listening";
  return (
    <div class={`voice-row${tone}`} role="status">
      <span class="voice-icon" aria-hidden="true">
        {tone === " is-failed" ? <VoiceWarning /> : recording ? <Waveform /> : <Mic />}
      </span>
      <span class="voice-text">
        <span class="voice-primary" aria-hidden={ticking ? "true" : undefined}>{primary}</span>
        {ticking ? <span class="sr-only">{t("remote.room.voice.listening")}</span> : null}
        {hint ? <span class="voice-hint">{hint}</span> : null}
      </span>
      {recording ? (
        <button
          class="voice-cancel"
          type="button"
          aria-label={t("remote.room.voice.cancel")}
          onClick={dictation.cancel}
        >
          <Xmark />
        </button>
      ) : null}
    </div>
  );
}

/** The paperclip's menu on a touch screen: take a photo now, pick photos, or pick files. */
export function AttachMenu({ choices, onPick, onDismiss }: { choices: AttachChoice[]; onPick: (choice: AttachChoice) => void; onDismiss: () => void }): JSX.Element {
  const menu = useDialog<HTMLDivElement>({ onDismiss });
  const labels: Record<AttachChoice, string> = {
    camera: t("remote.room.attach.camera"),
    photos: t("remote.room.attach.photos"),
    files: t("remote.room.attach.files"),
  };
  return (
    <div class="sheet-backdrop" onClick={onDismiss}>
      <div class="sheet-anchor is-leading" ref={menu} onClick={stopInsideMenu}>
        <div class="send-timing-menu attach-menu" role="menu" aria-label={t("hud.composer.attachment.accessibilityLabel")}>
          {choices.map((choice) => (
            <button key={choice} class="send-timing-row attach-menu-row" type="button" role="menuitem" onClick={() => onPick(choice)}>
              <span class="attach-menu-icon" aria-hidden="true">
                {choice === "camera" ? <CameraIcon size={15} /> : choice === "photos" ? <Photo size={14} /> : <DocumentIcon size={15} />}
              </span>
              <span class="send-timing-row-title">{labels[choice]}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** What the composer is editing right now, and the way out of it that saves nothing. */
function EditNote({ edit, saving, onCancel }: { edit: QueueEdit; saving: boolean; onCancel: () => void }): JSX.Element {
  return (
    <div class="composer-note composer-edit-note">
      <span role="status">{t(edit.kind === "scheduled" ? "remote.room.composer.editingScheduled" : "remote.room.composer.editingQueued")}</span>
      <button class="composer-edit-cancel" type="button" disabled={saving} onClick={onCancel}>
        {t("common.cancel")}
      </button>
    </div>
  );
}

/** Why what is attached cannot be sent yet. */
function Note({ attachments }: { attachments: Attachment[] }): JSX.Element | null {
  const failed = attachmentFailureText(attachments);
  if (failed) return <div class="composer-note is-error" role="alert">{failed}</div>;
  if (attachments.some((item) => !item.uploadId)) {
    return <div class="composer-note" role="status">{t("remote.room.attachment.uploading")}</div>;
  }
  return null;
}

/**
 * The recording timer's own clock: it ticks once a second while a recording runs, whatever the screen around it is doing.
 * A room's clock stops while the room is idle, which is exactly when the user dictates.
 */
function useRecordingClock(startedAt: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === undefined) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  return now;
}

function elapsed(startedAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The message the next send replies to (PickyComposerReplyChipView.swift): its words on one line, and a button that drops it. */
function ReplyChip({ reply, onClear }: { reply: PickyReplyReference; onClear: () => void }): JSX.Element {
  const preview = replyPreview(reply.excerpt);
  return (
    <div class="composer-reply" role="group" aria-label={t("hud.composer.reply.accessibilityLabel", preview)}>
      <span class="composer-reply-icon" aria-hidden="true">
        <ArrowshapeTurnUpLeft />
      </span>
      <span class="composer-reply-text" aria-hidden="true">{preview}</span>
      <button class="attachment-remove composer-reply-clear" type="button" aria-label={t("hud.composer.reply.cancel")} onClick={onClear}>
        <Xmark />
      </button>
    </div>
  );
}
