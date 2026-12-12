/**
 * Pickle settings behind the composer chip.
 * Source: PickyConversationRuntimeControlsView.swift (sections, rows, toggles).
 * The keyboard shortcut hints (⌃P, ⌘N) are left out: a phone has no such keys.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import type { JSX } from "preact";

import type { ThinkingLevel } from "../../../../src/protocol";
import { ChevronRight } from "../icons";
import { useBackLayer, useDialog } from "../../ui/use-dialog";
import { t } from "../i18n";
import { fastModeToggleDecision, filterModels, readFastModeAcknowledged, rememberFastModeAcknowledged } from "../policy/composer-extras";
import { stopInsideMenu } from "./sheet-anchor";

export interface RuntimeModelOption {
  provider: string;
  modelId: string;
  displayName: string;
  fastModeSupported?: boolean;
}

export interface RuntimeOptions {
  models: RuntimeModelOption[];
  thinkingLevels: ThinkingLevel[];
}

export const THINKING_LEVELS: ThinkingLevel[] = ["off", "low", "medium", "high", "max"];

/** The HUD thinking picker lists `PickyMainAgentThinkingLevel.displayName`, not the raw level. */
const THINKING_LABEL_KEY = {
  off: "enum.thinking.off",
  minimal: "enum.thinking.minimal",
  low: "enum.thinking.low",
  medium: "enum.thinking.medium",
  high: "enum.thinking.high",
  xhigh: "enum.thinking.xhigh",
  max: "enum.thinking.max",
} satisfies Record<ThinkingLevel, string>;

/**
 * The gateway relays whatever the daemon answers for `session.runtimeOptions`.
 * Only the fields this sheet draws are required, so a daemon that adds fields
 * does not break the sheet and one that answers nothing still opens it.
 */
export function parseRuntimeOptions(data: unknown): RuntimeOptions {
  const record = (data ?? {}) as { models?: unknown; thinkingLevels?: unknown };
  const models: RuntimeModelOption[] = Array.isArray(record.models)
    ? record.models.flatMap((entry) => {
        const model = entry as Partial<RuntimeModelOption>;
        if (typeof model.provider !== "string" || typeof model.modelId !== "string") return [];
        return [
          {
            provider: model.provider,
            modelId: model.modelId,
            displayName: typeof model.displayName === "string" ? model.displayName : model.modelId,
            fastModeSupported: model.fastModeSupported === true,
          },
        ];
      })
    : [];
  const levels = Array.isArray(record.thinkingLevels)
    ? record.thinkingLevels.filter((level): level is ThinkingLevel =>
        THINKING_LEVELS.includes(level as ThinkingLevel),
      )
    : [];
  return { models, thinkingLevels: levels.length > 0 ? levels : THINKING_LEVELS };
}

/** The model list's load, as the HUD's picker shows it: spinner, list, or a failure with a retry. */
export type RuntimeOptionsState =
  | { status: "loading" }
  | { status: "failed"; reason: "macOffline" | "other" }
  | { status: "loaded"; options: RuntimeOptions };

export interface SettingsSheetProps {
  runtime: RuntimeOptionsState;
  onRetryRuntime: () => void;
  model?: string;
  thinkingLevel?: ThinkingLevel;
  fastMode: boolean;
  fastModeSupported: boolean;
  notifyMain: boolean;
  notifyMacOS: boolean;
  onSelectModel: (model: RuntimeModelOption) => void;
  onSelectThinking: (level: ThinkingLevel) => void;
  onToggleFast: (enabled: boolean) => void;
  onToggleNotify: (target: "main" | "macos", enabled: boolean) => void;
  onDismiss: () => void;
}

type Page = "root" | "model" | "thinking" | "fastNotice";

export function SettingsSheet(props: SettingsSheetProps): JSX.Element {
  const [page, setPage] = useState<Page>("root");
  // Esc on a sub-page goes back to the settings list first, like the HUD menu.
  const dialog = useDialog<HTMLDivElement>({ onDismiss: () => (page === "root" ? props.onDismiss() : setPage("root")) });
  // A sub-page is a step of its own for the phone's back, as Esc is.
  useBackLayer(page !== "root", () => setPage("root"));
  // A page change unmounts the focused row; start the new page at its first control.
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    dialog.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page]);
  return (
    <div class="sheet-backdrop" onClick={props.onDismiss}>
      <div class="sheet-anchor is-leading" onClick={stopInsideMenu}>
        <div class="settings-menu" role="dialog" aria-modal="true" aria-label={t("hud.composer.settings.title")} ref={dialog}>
          {page === "root" ? <RootPage {...props} onOpen={setPage} /> : null}
          {page === "model" ? (
            <ModelPage
              runtime={props.runtime}
              selected={props.model}
              onRetry={props.onRetryRuntime}
              onBack={() => setPage("root")}
              onSelect={(model) => {
                props.onSelectModel(model);
                setPage("root");
              }}
            />
          ) : null}
          {page === "fastNotice" ? (
            <FastModeNotice
              onCancel={() => setPage("root")}
              onConfirm={() => {
                rememberFastModeAcknowledged(globalThis.localStorage);
                props.onToggleFast(true);
                setPage("root");
              }}
            />
          ) : null}
          {page === "thinking" ? (
            <ListPage
              title={t("hud.composer.settings.thinking")}
              onBack={() => setPage("root")}
              rows={(props.runtime.status === "loaded" ? props.runtime.options.thinkingLevels : THINKING_LEVELS).map((level) => ({
                id: level,
                title: t(THINKING_LABEL_KEY[level]),
                selected: props.thinkingLevel === level,
                onSelect: () => {
                  props.onSelectThinking(level);
                  setPage("root");
                },
              }))}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function RootPage(props: SettingsSheetProps & { onOpen: (page: Page) => void }): JSX.Element {
  return (
    <>
      <div class="settings-section">{t("hud.composer.settings.title")}</div>
      <button class="settings-row" type="button" onClick={() => props.onOpen("model")}>
        <span class="settings-row-title">{t("hud.composer.settings.model")}</span>
        <span class="settings-row-value">{compactModelName(props.model) ?? ""}</span>
        <span class="settings-row-chevron">
          <ChevronRight />
        </span>
      </button>
      <button class="settings-row" type="button" onClick={() => props.onOpen("thinking")}>
        <span class="settings-row-title">{t("hud.composer.settings.thinking")}</span>
        <span class="settings-row-value">{props.thinkingLevel ?? ""}</span>
        <span class="settings-row-chevron">
          <ChevronRight />
        </span>
      </button>
      {props.fastModeSupported ? (
        <ToggleRow
          title={t("hud.composer.settings.fast")}
          detail={t("hud.composer.settings.fast.detail")}
          on={props.fastMode}
          onToggle={() => {
            // The first time Fast mode is turned on, the cost notice comes first, as in the HUD.
            const decision = fastModeToggleDecision({
              currentlyOn: props.fastMode,
              acknowledged: readFastModeAcknowledged(globalThis.localStorage),
            });
            if (decision === "confirm") props.onOpen("fastNotice");
            else props.onToggleFast(!props.fastMode);
          }}
        />
      ) : null}
      <div class="settings-divider" role="separator" />
      <div class="settings-section">{t("hud.composer.settings.completion")}</div>
      <ToggleRow
        title={t("hud.composer.settings.notifyMain")}
        on={props.notifyMain}
        onToggle={() => props.onToggleNotify("main", !props.notifyMain)}
      />
      <ToggleRow
        title={t("hud.composer.settings.notifyMacOS")}
        on={props.notifyMacOS}
        onToggle={() => props.onToggleNotify("macos", !props.notifyMacOS)}
      />
    </>
  );
}

function ToggleRow({
  title,
  detail,
  on,
  onToggle,
}: {
  title: string;
  detail?: string;
  on: boolean;
  onToggle: () => void;
}): JSX.Element {
  return (
    <button class="settings-row is-toggle" type="button" role="switch" aria-checked={on} onClick={onToggle}>
      <span class="settings-row-text">
        <span class="settings-row-title">{title}</span>
        {detail ? <span class="settings-row-detail">{detail}</span> : null}
      </span>
      <span class={`switch${on ? " is-on" : ""}`} aria-hidden="true">
        <span class="switch-knob" />
      </span>
    </button>
  );
}

/** Search, then the models; a failed or empty load says so and offers a retry, like `pickerContent` in the HUD. */
function ModelPage({
  runtime,
  selected,
  onRetry,
  onBack,
  onSelect,
}: {
  runtime: RuntimeOptionsState;
  selected: string | undefined;
  onRetry: () => void;
  onBack: () => void;
  onSelect: (model: RuntimeModelOption) => void;
}): JSX.Element {
  const [query, setQuery] = useState("");
  const models = runtime.status === "loaded" ? filterModels(runtime.options.models, query) : [];
  return (
    <>
      <button class="settings-row" type="button" onClick={onBack}>
        <span class="settings-row-title">{t("hud.composer.settings.model")}</span>
        <span class="settings-row-value">{t("hud.composer.settings.back.accessibilityLabel")}</span>
      </button>
      <div class="settings-divider" role="separator" />
      <input
        class="model-search"
        type="search"
        enterkeyhint="search"
        autocomplete="off"
        autocapitalize="off"
        spellcheck={false}
        placeholder={t("hud.composer.runtime.picker.search")}
        aria-label={t("hud.composer.runtime.picker.search")}
        value={query}
        onInput={(event: JSX.TargetedEvent<HTMLInputElement>) => setQuery(event.currentTarget.value)}
      />
      {runtime.status === "loading" ? (
        <div class="model-picker-note" role="status">
          {t("hud.composer.runtime.picker.loading")}
        </div>
      ) : null}
      {runtime.status === "failed" ? (
        <div class="model-picker-failed">
          <div class="model-picker-note is-error" role="alert">
            {runtime.reason === "macOffline" ? t("remote.room.composer.macOffline") : t("remote.room.models.failed")}
          </div>
          <button class="settings-row" type="button" onClick={onRetry}>
            <span class="settings-row-title">{t("hud.composer.runtime.picker.retry")}</span>
          </button>
        </div>
      ) : null}
      {runtime.status === "loaded" && models.length === 0 ? (
        <div class="model-picker-note" role="status">
          {t("hud.composer.runtime.picker.empty")}
        </div>
      ) : null}
      {models.map((model) => {
        const id = `${model.provider}/${model.modelId}`;
        return (
          <button key={id} class="settings-row" type="button" onClick={() => onSelect(model)}>
            <span class="settings-row-title">{model.displayName}</span>
            {selected === model.modelId || selected === id ? <span class="settings-row-value">{t("common.selected")}</span> : null}
          </button>
        );
      })}
    </>
  );
}

/** What turning Fast mode on costs, shown before the first time (`fastModeCostNotice` in the HUD). */
function FastModeNotice({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }): JSX.Element {
  return (
    <div class="fast-notice" role="group" aria-labelledby="fast-notice-title">
      <div class="fast-notice-title" id="fast-notice-title">
        {t("hud.composer.fastMode.notice.title")}
      </div>
      <p class="fast-notice-message">{t("hud.composer.fastMode.notice.message")}</p>
      <div class="fast-notice-actions">
        <button class="fast-notice-button" type="button" onClick={onCancel}>
          {t("common.cancel")}
        </button>
        <button class="fast-notice-button is-primary" type="button" onClick={onConfirm}>
          {t("hud.composer.fastMode.notice.enable")}
        </button>
      </div>
    </div>
  );
}

interface ListRow {
  id: string;
  title: string;
  selected: boolean;
  onSelect: () => void;
}

function ListPage({ title, rows, onBack }: { title: string; rows: ListRow[]; onBack: () => void }): JSX.Element {
  return (
    <>
      <button class="settings-row" type="button" onClick={onBack}>
        <span class="settings-row-title">{title}</span>
        <span class="settings-row-value">{t("hud.composer.settings.back.accessibilityLabel")}</span>
      </button>
      <div class="settings-divider" role="separator" />
      {rows.map((row) => (
        <button key={row.id} class="settings-row" type="button" onClick={row.onSelect}>
          <span class="settings-row-title">{row.title}</span>
          {row.selected ? <span class="settings-row-value">{t("common.selected")}</span> : null}
        </button>
      ))}
    </>
  );
}

/** Chip model name without the vendor prefix, like `PickyComposerRuntimePresentation`. */
export function compactModelName(identifier: string | undefined): string | undefined {
  if (!identifier) return undefined;
  const parts = identifier.split("/").filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? identifier;
}
