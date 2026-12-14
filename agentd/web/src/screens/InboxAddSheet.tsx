/**
 * Quick capture: put something in Picky's inbox on the Mac from the phone (`inbox.add`), with no conversation and no model
 * turn. A title, optional notes, photos and files (the composer's chips), dictation (the composer's, transcribed by the Mac),
 * and when to be reminded: now, a quick choice on this device's clock, or the device's own date and time field. The Mac's
 * inbox shows the item as from this device; with a time it arrives then, and the phone is notified as for any item.
 *
 * What is written stays on this device (`picky.captureDraft`) until it is added: closing the sheet, a failure, being offline
 * or the Mac being away never loses it. Opened from the room list, the Home Screen shortcut (`/?new=inbox`) and the share
 * screen, which fills it with what another app shared; nothing is added until the person taps Add.
 */
import type { JSX } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { RemoteCommand, RemoteInboxAdded } from "../../../src/remote/protocol";
import { currentLocale, t } from "../app/i18n";
import {
  captureFailureKey,
  captureProblem,
  captureRequestKey,
  customTimeBounds,
  forgetCaptureRequestKey,
  localDateTimeValue,
  loadCaptureDraft,
  mergeCaptureDraft,
  parseLocalDateTime,
  reminderChoices,
  reminderTime,
  saveCaptureDraft,
  type CapturePrefill,
  type ReminderChoice,
} from "../app/quick-capture";
import type { AppStore } from "../app/store";
import type { CaptureKit } from "../room/composer/capture-kit";
import type { AttachChoice } from "../room/policy/attachment";
import { Spinner } from "../ui/icons";
import { onRadioGroupKeyDown, useDialog } from "../ui/use-dialog";
import "./capture-strings";

export interface InboxAddSheetProps {
  store: AppStore;
  onClose: () => void;
  /** What another app shared (screens/ShareScreen.tsx), taken once when the sheet opens. */
  prefill?: CapturePrefill;
  /** The composer's chips, attach menu and dictation (room/composer/capture-kit.ts), handed over by the room list. */
  kit: CaptureKit;
}

const CHOICE_KEYS: Record<ReminderChoice, string> = {
  now: "capture.when.now",
  inHour: "capture.when.inHour",
  tonight: "capture.when.tonight",
  tomorrow: "capture.when.tomorrow",
  custom: "capture.when.custom",
};

export function InboxAddSheet({ store, onClose, prefill, kit }: InboxAddSheetProps): JSX.Element {
  const { AttachMenu, AttachmentChipList, VoiceRow, Mic, Paperclip, Waveform, ANY_ATTACHMENT_ACCEPT, FILE_ACCEPT } = kit;
  const storage = globalThis.localStorage;
  const [draft, setDraft] = useState(() => mergeCaptureDraft(loadCaptureDraft(storage), prefill));
  const [choice, setChoice] = useState<ReminderChoice>("now");
  // Read when the sheet opens and on each change, so "1 hour later" means an hour from the tap that chose it.
  const [now, setNow] = useState(() => new Date());
  const [custom, setCustom] = useState(() => localDateTimeValue(reminderTime("inHour", new Date())!));
  const [tried, setTried] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<string | undefined>(undefined);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const chips = kit.useAttachmentChips((file, name) => store.transport.upload(file, name));
  // While an add is on its way the sheet stays: closing and opening it again would offer the same item a second time.
  const sendingRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);
  const close = (): void => {
    if (sendingRef.current) return;
    // The files are not in the saved draft: kept for the next sheet of this page, a shared photo included.
    const files = chips.attachments.flatMap((item) => (item.file ? [item.file] : []));
    if (files.length > 0) store.pendingCapture = { title: "", body: "", files };
    onClose();
  };
  const dialog = useDialog<HTMLDivElement>({ onDismiss: close, initialFocus: "#capture-title" });
  const fileInput = useRef<HTMLInputElement | null>(null);
  const cameraInput = useRef<HTMLInputElement | null>(null);
  const photosInput = useRef<HTMLInputElement | null>(null);
  const lastField = useRef<"title" | "body">(draft.title.trim() ? "body" : "title");
  const attachMenu = kit.attachChoices();

  const update = (change: Partial<typeof draft>): void => {
    setFailure(undefined);
    setDraft((previous) => {
      const next = { ...previous, ...change };
      saveCaptureDraft(storage, next);
      return next;
    });
  };

  // What was shared is saved at once, so closing without a change keeps it; its files become chips, as in the composer.
  useEffect(() => {
    if (prefill) saveCaptureDraft(storage, draft);
    if (prefill && prefill.files.length > 0) void chips.attach(prefill.files.map((file) => ({ file, name: file.name })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const dictationAvailability = store.mac.value.dictation;
  const dictation = kit.useDictation({
    availability: dictationAvailability,
    send: (audio) => store.transport.dictate(audio),
    // Added to the field as it is when the words arrive, so what was typed while they were transcribed stays.
    onTranscript: (text) => {
      const field = lastField.current;
      setFailure(undefined);
      setDraft((previous) => {
        const next = { ...previous, [field]: kit.draftAppendingTranscript(previous[field], text) };
        saveCaptureDraft(storage, next);
        return next;
      });
    },
  });
  const dictationLive = dictation.state.kind === "preparing" || dictation.state.kind === "listening" || dictation.state.kind === "transcribing";
  const holdsWork = chips.attachments.length > 0 || sending || dictationLive;
  useEffect(() => (holdsWork ? store.holdReload() : undefined), [holdsWork]);

  const at = choice === "custom" ? parseLocalDateTime(custom) : reminderTime(choice, now);
  const problem = captureProblem(draft, at, now, chips.attachments.length);
  const online = store.connection.value === "open";
  const macConnected = store.mac.value.connected;
  const uploading = chips.attachments.some((item) => !item.uploadId && !item.failed);
  const attachmentFailure = kit.attachmentFailureText(chips.attachments);
  const blocked = !online || !macConnected || uploading || attachmentFailure !== undefined || sending;
  const bounds = useMemo(() => customTimeBounds(now), [now]);
  const choices = reminderChoices(now);

  function choose(next: ReminderChoice): void {
    setNow(new Date());
    setFailure(undefined);
    setChoice(next);
  }

  async function add(): Promise<void> {
    const moment = new Date();
    setNow(moment);
    setTried(true);
    const when = choice === "custom" ? parseLocalDateTime(custom) : reminderTime(choice, moment);
    if (blocked || captureProblem(draft, when, moment, chips.attachments.length)) return;
    const uploadIds = chips.attachments.map((item) => item.uploadId).filter((id): id is string => typeof id === "string");
    // The same add tried again (its answer was lost) keeps its key, so the Mac does not add it twice (app/quick-capture.ts).
    const requestKey = captureRequestKey(storage, {
      ...draft,
      files: chips.attachments.map((item) => `${item.name}:${item.size ?? item.file?.size ?? ""}:${item.file?.lastModified ?? ""}:${item.original ? "original" : ""}`),
      when: choice === "custom" ? `custom:${custom}` : choice === "tonight" || choice === "tomorrow" ? `${choice}:${when?.toISOString()}` : choice,
    });
    const command: RemoteCommand = {
      type: "inbox.add",
      title: draft.title,
      ...(draft.body.trim() ? { body: draft.body } : {}),
      // An absolute moment: the Mac may keep another time zone than this phone.
      ...(when ? { deliverAt: when.toISOString() } : {}),
      ...(uploadIds.length > 0 ? { uploadIds } : {}),
      requestKey,
    };
    setSending(true);
    sendingRef.current = true;
    setFailure(undefined);
    const result = await store.command(command);
    sendingRef.current = false;
    if (result.ok) {
      // Added, whether or not this sheet is still on screen (a second back, a fold turning the layout over, a notification
      // opening a room): the draft and any files kept for a next sheet go, so the same item is not offered again, and the
      // list says it was added.
      const saved = loadCaptureDraft(storage);
      if (forgetCaptureRequestKey(storage, requestKey) && saved.title === draft.title && saved.body === draft.body) {
        saveCaptureDraft(storage, { title: "", body: "" });
        store.pendingCapture = undefined;
      }
      const added = result.data as RemoteInboxAdded | undefined;
      const arrival = added?.deliverAt ? new Date(added.deliverAt) : when;
      store.captureNotice.value = arrival ? t("capture.added.at", formatWhen(arrival, new Date())) : t("capture.added");
    }
    if (!mounted.current) return;
    setSending(false);
    if (!result.ok) {
      setFailure(t(captureFailureKey(result.error)));
      return;
    }
    onClose();
  }

  function pickAttach(next: AttachChoice): void {
    const input = next === "camera" ? cameraInput : next === "photos" ? photosInput : fileInput;
    input.current?.click();
    setAttachMenuOpen(false);
  }

  const onPicked = (event: JSX.TargetedEvent<HTMLInputElement>): void => {
    void chips.attach(Array.from(event.currentTarget.files ?? []).map((file) => ({ file, name: file.name })));
    event.currentTarget.value = "";
  };

  const shownProblem = problem && (tried || problem.key !== "capture.error.titleRequired")
    ? t(problem.key, ..."limit" in problem ? [problem.limit] : [])
    : undefined;
  const reason = !online ? t("capture.error.offline") : !macConnected ? t("capture.error.macOffline") : failure ?? attachmentFailure ?? shownProblem;
  // Why Add waits, said quietly: the connection, or a file still going up.
  const informational = !online || !macConnected || (!reason && uploading);
  const shownReason = reason ?? (uploading ? t("remote.room.attachment.uploading") : undefined);

  return (
    <>
      <div class="sheet-scrim" onClick={close}>
        <div class="sheet capture-sheet" role="dialog" aria-modal="true" aria-labelledby="capture-sheet-title" ref={dialog} onClick={(event) => event.stopPropagation()}>
          <div class="sheet-head">
            <span class="sheet-title" id="capture-sheet-title">{t("capture.sheet.title")}</span>
            <button class="sheet-cancel tap-target" type="button" aria-disabled={sending} onClick={close}>
              {t("common.cancel")}
            </button>
          </div>
          <div class="sheet-body capture-body">
            <div class="field-group">
              <label class="field-label" for="capture-title">{t("capture.field.title")}</label>
              <input
                id="capture-title"
                class="text-field"
                type="text"
                enterKeyHint="next"
                placeholder={t("capture.field.title.placeholder")}
                aria-invalid={(tried && problem?.key === "capture.error.titleRequired") || problem?.key === "capture.error.titleTooLong" ? "true" : undefined}
                value={draft.title}
                onFocus={() => (lastField.current = "title")}
                onInput={(event) => update({ title: event.currentTarget.value })}
              />
            </div>
            <div class="field-group">
              <label class="field-label" for="capture-notes">{t("capture.field.body")}</label>
              <textarea
                id="capture-notes"
                class="text-field capture-notes"
                rows={3}
                placeholder={t("capture.field.body.placeholder")}
                value={draft.body}
                onFocus={() => (lastField.current = "body")}
                onInput={(event) => update({ body: event.currentTarget.value })}
              />
            </div>
            <AttachmentChipList chips={chips} />
            <VoiceRow dictation={dictation} now={Date.now()} />
            <div class="capture-tools">
              <button class="toolbar-icon" type="button" aria-label={t("hud.composer.attachment.accessibilityLabel")} aria-haspopup={attachMenu === null ? undefined : "menu"} onClick={() => (attachMenu === null ? fileInput.current?.click() : setAttachMenuOpen(true))}>
                <Paperclip />
              </button>
              <input ref={fileInput} class="sr-only" type="file" tabIndex={-1} aria-hidden="true" accept={attachMenu === null ? ANY_ATTACHMENT_ACCEPT : FILE_ACCEPT} multiple onChange={onPicked} />
              <input ref={cameraInput} class="sr-only" type="file" tabIndex={-1} aria-hidden="true" accept="image/*" capture="environment" onChange={onPicked} />
              <input ref={photosInput} class="sr-only" type="file" tabIndex={-1} aria-hidden="true" accept="image/*" multiple onChange={onPicked} />
              {/* The Mac transcribes; with Picky.app closed it cannot, so the button is not offered at all. */}
              {!(dictationAvailability.available === false && dictationAvailability.reason === "appClosed") && (
                <button
                  class={`toolbar-icon${dictation.state.kind === "listening" ? " is-active" : ""}`}
                  type="button"
                  aria-label={t("hud.composer.mic.accessibilityLabel")}
                  disabled={dictation.state.kind === "transcribing"}
                  onClick={dictation.toggle}
                >
                  {dictation.state.kind === "listening" ? <Waveform /> : <Mic />}
                </button>
              )}
            </div>
            <ReminderField
              choices={choices}
              choice={choice}
              onChoose={choose}
              custom={custom}
              bounds={bounds}
              onCustom={(value) => {
                setNow(new Date());
                setFailure(undefined);
                setCustom(value);
              }}
              hint={at ? t("capture.when.at", formatWhen(at, now)) : choice === "now" ? t("capture.when.nowHint") : ""}
            />
            {shownReason && (
              <div class={`notice ${informational ? "info" : "error"}`} role={informational ? "status" : "alert"}>
                <span class="notice-text">{shownReason}</span>
              </div>
            )}
            <button class="primary-button" type="button" disabled={blocked} aria-busy={sending} onClick={() => void add()}>
              {sending ? <Spinner /> : null}
              <span>{t("capture.add")}</span>
            </button>
          </div>
        </div>
      </div>
      {attachMenuOpen && attachMenu ? <AttachMenu choices={attachMenu} onPick={pickAttach} onDismiss={() => setAttachMenuOpen(false)} /> : null}
    </>
  );
}

/** When to be reminded: the quick choices as radio chips, the device's own date and time field for "Pick a time", and what the choice means. */
function ReminderField({
  choices,
  choice,
  onChoose,
  custom,
  bounds,
  onCustom,
  hint,
}: {
  choices: ReminderChoice[];
  choice: ReminderChoice;
  onChoose: (choice: ReminderChoice) => void;
  custom: string;
  bounds: { min: string; max: string };
  onCustom: (value: string) => void;
  hint: string;
}): JSX.Element {
  return (
    <div class="field-group">
      <span class="field-label" id="capture-when">{t("capture.when")}</span>
      <div class="new-pickle-groups capture-when" role="radiogroup" aria-labelledby="capture-when" onKeyDown={onRadioGroupKeyDown}>
        {choices.map((option) => (
          <button key={option} class="group-choice" type="button" role="radio" aria-checked={choice === option} tabIndex={choice === option ? 0 : -1} onClick={() => onChoose(option)}>
            {t(CHOICE_KEYS[option])}
          </button>
        ))}
      </div>
      {choice === "custom" && (
        <input
          class="text-field"
          type="datetime-local"
          aria-label={t("capture.when.custom.label")}
          min={bounds.min}
          max={bounds.max}
          value={custom}
          onInput={(event) => onCustom(event.currentTarget.value)}
        />
      )}
      <span class="capture-hint" role="status">{hint}</span>
    </div>
  );
}

/** "today at 6:00 PM", "tomorrow at 9:00 AM", or the date with the time, on this device's clock. */
export function formatWhen(at: Date, now: Date): string {
  const locale = currentLocale() === "ko" ? "ko-KR" : "en-US";
  const time = at.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const day = (date: Date): number => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((day(at) - day(now)) / 86_400_000);
  if (days === 0) return t("capture.day.today", time);
  if (days === 1) return t("capture.day.tomorrow", time);
  return t("capture.day.later", at.toLocaleString(locale, { month: "short", day: "numeric", weekday: "short", hour: "numeric", minute: "2-digit" }));
}
