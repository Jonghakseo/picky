/**
 * "보낼 시점" menu behind the split send button.
 * Source: PickySendTimingMenuView / PickySendTimingPolicy. On the phone it sits
 * above the composer, where the Mac popover opens with `arrowEdge .top`.
 */
import { useEffect, useState } from "preact/hooks";
import type { JSX, TargetedEvent } from "preact";

import { ChevronRight } from "../icons";
import { useBackLayer, useDialog } from "@ui/use-dialog";
import { t } from "@ui/room/i18n";
import { stopInsideMenu } from "./sheet-anchor";
import type { SendTiming, SendTimingOption } from "@ui/room/policy/schedule";
import { delayMilliseconds, isWithinScheduleLimit, localDateTimeValue, relativeTitle, resolveCustomTime } from "@ui/room/policy/schedule";
import { REMOTE_LIMITS } from "@src/remote/constants";

export interface SendTimingMenuProps {
  options: SendTimingOption[];
  onAfterCurrentReply: () => void;
  onSchedule: (delayMs: number) => void;
  onDismiss: () => void;
}

export function SendTimingMenu(props: SendTimingMenuProps): JSX.Element {
  const [custom, setCustom] = useState<string | null>(null);
  // Set when the person commits a value that cannot be read; typing clears it, as the HUD's `showsTimeError`.
  const [committedInvalid, setCommittedInvalid] = useState(false);
  // Focus, Tab, Esc and focus return; Esc on the custom time goes back to the list.
  const menu = useDialog<HTMLDivElement>({ onDismiss: () => (custom === null ? props.onDismiss() : setCustom(null)) });
  // The custom time is a step of its own for the phone's back, as Esc is.
  useBackLayer(custom !== null, () => setCustom(null));
  useEffect(() => {
    if (custom === null) return;
    menu.current?.querySelector<HTMLElement>("input")?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [custom === null]);

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = [...(menu.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
    if (rows.length === 0) return;
    event.preventDefault();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    rows[(at + step + rows.length) % rows.length]?.focus();
  }
  // The Mac shows why an option is off as hover help; a phone has no hover,
  // so the reason is written under the title instead.
  const disabledReason = props.options.find((option) => !option.enabled && option.disabledReason)?.disabledReason;

  function pick(timing: SendTiming): void {
    if (timing.kind === "afterCurrentReply") {
      props.onAfterCurrentReply();
      return;
    }
    if (timing.kind === "custom") {
      setCommittedInvalid(false);
      setCustom(defaultCustomValue());
      return;
    }
    const delayMs = delayMilliseconds(timing, Date.now());
    if (delayMs !== null && isWithinScheduleLimit(delayMs)) props.onSchedule(delayMs);
  }

  return (
    <div class="sheet-backdrop" onClick={props.onDismiss}>
      <div class="sheet-anchor is-trailing" ref={menu} onKeyDown={onKeyDown} onClick={stopInsideMenu}>
        {custom === null ? (
          <div class="send-timing-menu" role="menu" aria-labelledby="send-timing-title">
            <div class="send-timing-title" id="send-timing-title">{t("hud.composer.sendTiming.title")}</div>
            {disabledReason ? <div class="send-timing-note">{disabledReason}</div> : null}
            {props.options.map((option, index) => (
              <>
                {index === 1 || option.timing.kind === "custom" ? (
                  <div class="send-timing-divider" role="separator" />
                ) : null}
                <button
                  key={option.id}
                  class="send-timing-row"
                  type="button"
                  role="menuitem"
                  disabled={!option.enabled}
                  title={option.disabledReason}
                  onClick={() => pick(option.timing)}
                >
                  <span class="send-timing-row-title">{option.title}</span>
                  {option.detail ? <span class="send-timing-row-detail">{option.detail}</span> : null}
                  {option.timing.kind === "custom" ? (
                    <span class="send-timing-row-chevron">
                      <ChevronRight />
                    </span>
                  ) : null}
                </button>
              </>
            ))}
          </div>
        ) : (
          <CustomTimeEditor
            value={custom}
            invalidCommitted={committedInvalid}
            onChange={(value) => {
              setCommittedInvalid(false);
              setCustom(value);
            }}
            onSchedule={() => {
              const resolution = resolveCustomTime(custom, Date.now());
              if (resolution.kind === "valid") props.onSchedule(resolution.delayMs);
              else setCommittedInvalid(true);
            }}
          />
        )}
      </div>
    </div>
  );
}

/** The editor opens an hour ahead; `datetime-local` wants a local `YYYY-MM-DDTHH:mm`, not an ISO instant. */
function defaultCustomValue(): string {
  return localDateTimeValue(Date.now() + 60 * 60 * 1000);
}

/**
 * The custom time screen. The footer says what the value means (when it will send, or why it
 * cannot), as the HUD's `footerStatus` does; the phone adds the seven-day ceiling the gateway enforces.
 */
function CustomTimeEditor({
  value,
  invalidCommitted,
  onChange,
  onSchedule,
}: {
  value: string;
  invalidCommitted: boolean;
  onChange: (value: string) => void;
  onSchedule: () => void;
}): JSX.Element {
  const now = Date.now();
  const resolution = resolveCustomTime(value, now);
  let status: { text: string; error: boolean } | null = null;
  switch (resolution.kind) {
    case "valid":
      status = { text: relativeTitle(now, resolution.at), error: false };
      break;
    case "past":
      status = { text: t("hud.composer.sendTiming.custom.past"), error: true };
      break;
    case "tooFar":
      status = { text: t("remote.room.schedule.custom.tooFar"), error: true };
      break;
    case "invalid":
      if (invalidCommitted) status = { text: t("remote.room.schedule.custom.invalid"), error: true };
      break;
  }
  return (
    <div class="send-timing-menu" role="dialog" aria-labelledby="send-timing-custom-title">
      <div class="send-timing-title" id="send-timing-custom-title">{t("remote.room.schedule.sheet.title")}</div>
      <div class="send-timing-row">
        <input
          class="q-field"
          type="datetime-local"
          aria-labelledby="send-timing-custom-title"
          aria-invalid={status?.error === true}
          aria-describedby={status ? "send-timing-custom-status" : undefined}
          min={localDateTimeValue(now)}
          max={localDateTimeValue(now + REMOTE_LIMITS.scheduleMaxDelayMs)}
          value={value}
          onInput={(event: TargetedEvent<HTMLInputElement>) => onChange(event.currentTarget.value)}
        />
      </div>
      {status ? (
        <div
          class={`send-timing-status${status.error ? " is-error" : ""}`}
          id="send-timing-custom-status"
          role={status.error ? "alert" : "status"}
        >
          {status.text}
        </div>
      ) : null}
      <button class="send-timing-row" type="button" disabled={resolution.kind !== "valid"} onClick={onSchedule}>
        <span class="send-timing-row-title">{t("remote.room.schedule.custom.send")}</span>
      </button>
    </div>
  );
}
