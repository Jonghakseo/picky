/**
 * The settings of one Pickle over the composer's chip (Picky/HUD/Conversation/PickyConversationRuntimeControlsView.swift): model, thinking,
 * Fast mode, what happens when it is done, and the list of models every picker shows.
 */
import { signal, type Signal } from "@preact/signals";
import type { ComponentChildren, ComponentType, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "@ui/icon/Icon";
import { t } from "@ui/i18n";
import type { ThinkingLevel } from "@src/protocol";
import type { SettingsSheetProps } from "@ui/room/composer/SettingsSheet";
import { fastModeToggleDecision, filterModels, readFastModeAcknowledged, rememberFastModeAcknowledged } from "@ui/room/policy/composer-extras";
import type { CommandArgs, CommandFailure, CommandName, SessionRuntimeOptions, SessionView } from "../../../../client-core/src/page/protocol";
import type { Anchor } from "../../dock/model";
import { Layer } from "../../hud/Popups";
import type { PageSource } from "../../page/source";
import { canApply, hasPattern, rowAfter, rowAfterFilter, scopeDraft, withAll, withPattern, type ScopeDraft } from "./model-scope";

type Model = SessionRuntimeOptions["models"][number];
const idOf = ({ provider, modelId }: Pick<Model, "provider" | "modelId">): string => `${provider}/${modelId}`;

const THINKING = {
  off: "enum.thinking.off", minimal: "enum.thinking.minimal", low: "enum.thinking.low", medium: "enum.thinking.medium", high: "enum.thinking.high", xhigh: "enum.thinking.xhigh", max: "enum.thinking.max",
} as const satisfies Record<ThinkingLevel, string>;

export interface SettingsParts {
  Settings: ComponentType<SettingsSheetProps>;
  /** Why the last change did not happen, beside the chip. */
  Note: ComponentType;
}

export interface SettingsContext {
  source: PageSource;
  sessionId: string;
  /** Meta of the open Pickle. */
  meta(): SessionView["meta"] | undefined;
  /** The composer's settings chip. */
  anchor(): Anchor | undefined;
  /** Keys that do the same, where any are bound. */
  hints: { model?: string | undefined; notify?: string | undefined };
}

/** One Pickle's: another card has parts, answers and failures of its own. */
export function settingsParts(context: SettingsContext): SettingsParts {
  const failure = signal<string | undefined>(undefined);
  return {
    Settings: (props) => <Settings {...context} failure={failure} {...props} />,
    Note: () => (failure.value === undefined ? null : <span class="st-note" role="img" title={failure.value} aria-label={t("hud.composer.runtime.failed", failure.value)}><Icon name="exclamationmark.triangle.fill" size={11} /></span>),
  };
}

type Page = "menu" | "model" | "allModels" | "thinking" | "fastNotice";
type Load = { state: "loading" } | { state: "failed"; reason: string } | { state: "loaded"; options: SessionRuntimeOptions };

function Settings({ source, sessionId, meta, anchor, hints, failure, onDismiss, thinkingLevel, fastMode, fastModeSupported, notifyMain, notifyMacOS, onToggleNotify }: SettingsContext & SettingsSheetProps & { failure: Signal<string | undefined> }): JSX.Element | null {
  const [page, setPage] = useState<Page>("menu");
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [draft, setDraft] = useState<ScopeDraft>(scopeDraft(undefined));
  const [isBusy, setBusy] = useState(false);
  const [scopeError, setScopeError] = useState<string | undefined>(undefined);
  const [at] = useState(anchor);
  const isGone = useRef(false);
  useEffect(() => () => { isGone.current = true; }, []);
  const asked = useRef(0);
  const read = async (replacesDraft: boolean): Promise<void> => {
    const turn = (asked.current += 1);
    setLoad({ state: "loading" });
    const outcome = await source.command("session.runtimeOptions", { sessionId });
    if (isGone.current || turn !== asked.current) return;
    setLoad(outcome.ok ? { state: "loaded", options: outcome.value } : { state: "failed", reason: outcome.error.message });
    if (outcome.ok && replacesDraft) setDraft(scopeDraft(outcome.value.globalScope));
  };
  useEffect(() => void read(true), []);
  if (!at) return null;

  const options = load.state === "loaded" ? load.options : undefined;
  const change = async <N extends CommandName>(name: N, args: CommandArgs<N>): Promise<boolean> => {
    setBusy(true);
    const outcome = await source.command(name, args);
    if (!isGone.current) setBusy(false);
    failure.value = outcome.ok ? undefined : outcome.error.message;
    return outcome.ok;
  };
  const pickModel = async ({ provider, modelId }: Model): Promise<void> => { if (await change("session.setModel", { sessionId, provider, modelId }) && !isGone.current) onDismiss(); };
  const pickThinking = (level: ThinkingLevel): void => { onDismiss(); void change("session.setThinking", { sessionId, level }); };
  const setFast = (enabled: boolean): void => void change("session.setFast", { sessionId, enabled });
  const apply = async (): Promise<void> => {
    const revision = options?.globalScope?.revision;
    if (!canApply(draft, options?.globalScope) || isBusy) return;
    setBusy(true);
    setScopeError(undefined);
    const outcome = await source.command("models.setScope", { mode: draft.mode, ...(draft.mode === "exact" ? { patterns: draft.patterns } : {}), expectedRevision: revision! });
    if (isGone.current) return;
    if (outcome.ok) {
      // The short list shows what was applied, not what was there before.
      await read(true);
      if (!isGone.current) setPage("model");
    } else setScopeError(scopeFailure(outcome.error));
    if (!isGone.current) setBusy(false);
  };
  const back = (to: Page) => (): void => setPage(to);
  const current = options?.currentModel && idOf(options.currentModel);
  const model = meta()?.currentAssistantRun?.model;
  const parent: Partial<Record<Page, Page>> = { model: "menu", allModels: "model", thinking: "menu", fastNotice: "menu" };
  return (
    <Layer at={at} side="bottom" role="dialog" label={t("hud.composer.settings.title")} class="st" width={264} onClose={onDismiss} onEscape={() => { const to = parent[page]; if (to) setPage(to); return to !== undefined; }}>
      {page === "menu" ? (
        <>
          <h2>{t("hud.composer.settings.title")}</h2>
          {model ? <ValueRow title={t("hud.composer.settings.model")} value={model} hint={hints.model} isDisabled={isBusy} onClick={back("model")} /> : null}
          {thinkingLevel ? <ValueRow title={t("hud.composer.settings.thinking")} value={thinkingLevel} isDisabled={isBusy || !options?.thinkingLevels.length} onClick={back("thinking")} /> : null}
          {fastModeSupported ? (
            <ToggleRow title={t("hud.composer.settings.fast")} detail={t("hud.composer.settings.fast.detail")} isOn={fastMode} isDisabled={isBusy} onToggle={() => {
              if (fastModeToggleDecision({ currentlyOn: fastMode, acknowledged: readFastModeAcknowledged(localStorage) }) === "confirm") setPage("fastNotice");
              else setFast(!fastMode);
            }} />
          ) : null}
          <hr />
          <h2>{t("hud.composer.settings.completion")}</h2>
          <ToggleRow title={t("hud.composer.settings.notifyMain")} isOn={notifyMain} onToggle={() => onToggleNotify("main", !notifyMain)} />
          <ToggleRow title={t("hud.composer.settings.notifyMacOS")} isOn={notifyMacOS} hint={hints.notify} onToggle={() => onToggleNotify("macos", !notifyMacOS)} />
          <ToggleRow title={t("hud.composer.settings.marksUnread")} detail={t("hud.composer.settings.marksUnread.detail")} isOn={meta()?.muteCompletionUnread !== true} onToggle={() => void change("session.setNotify", { sessionId, channel: "marksUnread", enabled: meta()?.muteCompletionUnread === true })} />
        </>
      ) : null}
      {page === "fastNotice" ? (
        <div class="st-notice">
          <h3>{t("hud.composer.fastMode.notice.title")}</h3>
          <p>{t("hud.composer.fastMode.notice.message")}</p>
          <footer><button type="button" class="st-button" onClick={back("menu")}>{t("common.cancel")}</button><button type="button" class="st-button is-primary" data-autofocus onClick={() => { rememberFastModeAcknowledged(localStorage); setFast(true); setPage("menu"); }}>{t("hud.composer.fastMode.notice.enable")}</button></footer>
        </div>
      ) : null}
      {page === "thinking" ? (
        <>
          <BackRow label={t("hud.composer.settings.title")} onClick={back("menu")} />
          <h2>{t("hud.composer.settings.thinking")}</h2>
          <Rows>{(options?.thinkingLevels ?? []).map((level) => <PickRow key={level} title={t(THINKING[level])} isPicked={level === thinkingLevel} isFirst={level === thinkingLevel} onClick={() => pickThinking(level)} />)}</Rows>
        </>
      ) : null}
      {page === "model" ? (
        <>
          <BackRow label={t("hud.composer.settings.title")} onClick={back("menu")} />
          <h2>{t("hud.composer.settings.model")}</h2>
          <ModelList load={load} models={options?.models ?? []} isDisabled={isBusy} onRetry={() => void read(false)} onPick={(picked) => void pickModel(picked)}
            above={options && current !== undefined && !options.models.some((held) => idOf(held) === current) ? <p class="st-warning"><Icon name="exclamationmark.triangle" size={11} />{t("hud.composer.runtime.picker.currentOutsideScope", patternOf(options, current))}</p> : null}
            row={(held) => ({ title: held.modelId, detail: held.provider, isPicked: idOf(held) === current })} />
          <hr />
          <button type="button" class="st-row is-secondary" disabled={!options?.globalScope} onClick={() => { setDraft(scopeDraft(options?.globalScope)); setScopeError(undefined); setPage("allModels"); }}><span>{t("hud.composer.runtime.picker.allModels")}</span><Icon name="chevron.right" size={9} /></button>
        </>
      ) : null}
      {page === "allModels" ? (
        <form class="st-scope" onSubmit={(event) => { event.preventDefault(); void apply(); }}>
          <BackRow label={t("hud.composer.runtime.picker.back")} onClick={back("model")} />
          <h2>{t("hud.composer.runtime.picker.allModelsTitle")}</h2>
          {options?.projectScope ? <p class="st-info"><Icon name="folder" size={11} />{t("hud.composer.runtime.picker.projectOverride")}</p> : null}
          {options?.globalScope && !options.globalScope.editable ? <p class="st-warning"><Icon name="lock" size={11} />{t("hud.composer.runtime.picker.advancedReadOnly")}</p> : null}
          <label class="st-check"><input type="checkbox" checked={draft.mode === "all"} disabled={isBusy || !options?.globalScope?.editable} onChange={(event) => setDraft(withAll(draft, event.currentTarget.checked, options?.allModels?.[0]?.pattern))} />{t("hud.composer.runtime.picker.allEnabled")}</label>
          {draft.mode === "exact" || load.state !== "loaded" ? (
            <ModelList load={load} models={options?.allModels ?? []} isDisabled={isBusy || !options?.globalScope?.editable} isShort onRetry={() => void read(true)}
              onPick={(held) => setDraft(withPattern(draft, held.pattern, !isStaged(options!, draft, held)))} row={(held) => ({ title: held.displayName, isChecked: isStaged(options!, draft, held) })} />
          ) : null}
          {scopeError ? <p class="st-error" role="alert"><Icon name="exclamationmark.triangle.fill" size={11} />{t("hud.composer.runtime.picker.failed", scopeError)}</p> : null}
          <footer><button type="button" class="st-link" disabled={isBusy} onClick={() => { setScopeError(undefined); void read(true); }}>{t("hud.composer.runtime.picker.reload")}</button><button type="submit" class="st-button is-primary" disabled={isBusy || !canApply(draft, options?.globalScope)}>{t("hud.composer.runtime.picker.apply")}</button></footer>
        </form>
      ) : null}
    </Layer>
  );
}

const scopeFailure = ({ code, message }: CommandFailure): string => (code === "picky_model_scope_conflict" ? t("hud.composer.runtime.picker.conflict") : message);
const patternOf = ({ allModels = [], models }: SessionRuntimeOptions, id: string): string => [...allModels, ...models].find((held) => idOf(held) === id)?.pattern ?? id;
/** A list with patterns nobody can edit here shows what it comes to. */
const isStaged = ({ globalScope }: SessionRuntimeOptions, draft: ScopeDraft, model: Model): boolean => (globalScope?.editable ? hasPattern(draft, model.pattern) : globalScope?.resolvedModelIds?.some((id) => id.toLowerCase() === idOf(model).toLowerCase()) === true);

const Hint = ({ text }: { text: string | undefined }): JSX.Element | null => (text ? <kbd aria-hidden="true">{text}</kbd> : null);

const BackRow = ({ label, onClick }: { label: string; onClick: () => void }): JSX.Element => <button type="button" class="st-back" aria-label={t("hud.composer.settings.back.accessibilityLabel")} onClick={onClick}><Icon name="chevron.left" size={9} />{label}</button>;

function ValueRow({ title, value, hint, isDisabled, onClick }: { title: string; value: string; hint?: string | undefined; isDisabled: boolean; onClick: () => void }): JSX.Element {
  return <button type="button" class="st-row" disabled={isDisabled} onClick={onClick}><span>{title}</span><Hint text={hint} /><em>{value}</em><Icon name="chevron.right" size={8} /></button>;
}

function ToggleRow({ title, detail, isOn, hint, isDisabled = false, onToggle }: { title: string; detail?: string; isOn: boolean; hint?: string | undefined; isDisabled?: boolean; onToggle: () => void }): JSX.Element {
  return <button type="button" class="st-row" role="switch" aria-checked={isOn} disabled={isDisabled} onClick={onToggle}><span>{title}{detail ? <small>{detail}</small> : null}</span><Hint text={hint} /><i class="st-switch" /></button>;
}

function PickRow({ title, isPicked, isFirst, onClick }: { title: string; isPicked: boolean; isFirst: boolean; onClick: () => void }): JSX.Element {
  return <button type="button" class="st-row" aria-current={isPicked || undefined} data-autofocus={isFirst || undefined} onClick={onClick}><span>{title}</span>{isPicked ? <Icon name="checkmark" size={11} /> : null}</button>;
}

/** Up and Down go from row to row and stop at the ends. */
function Rows({ children }: { children: ComponentChildren }): JSX.Element {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => (list.current?.querySelector<HTMLElement>("[data-autofocus]") ?? list.current?.querySelector<HTMLElement>("button"))?.focus(), []);
  return (
    <div ref={list} onKeyDown={(event) => {
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      const rows = [...list.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")];
      const next = rows[rows.indexOf(document.activeElement as HTMLElement) + step];
      if (step === 0) return;
      event.preventDefault();
      next?.focus();
    }}>{children}</div>
  );
}

interface ModelRow { title: string; detail?: string; isPicked?: boolean; isChecked?: boolean }

/** A search field and the models it leaves. The keyboard stays in the field; Up and Down move through the rows, Return takes one. */
function ModelList({ load, models, isDisabled, isShort = false, above, row, onPick, onRetry }: { load: Load; models: readonly Model[]; isDisabled: boolean; isShort?: boolean; above?: ComponentChildren; row: (model: Model) => ModelRow; onPick: (model: Model) => void; onRetry: () => void }): JSX.Element {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState<string | undefined>(undefined);
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => field.current?.focus(), []);
  useEffect(() => list.current?.querySelector(".is-active")?.scrollIntoView({ block: "nearest" }), [active]);
  const shown = filterModels([...models], query) as Model[];
  const ids = shown.map(idOf);
  const type = (text: string): void => {
    setQuery(text);
    setActive(rowAfterFilter((filterModels([...models], text) as Model[]).map(idOf), active));
  };
  return (
    <>
      <span class="st-search"><Icon name="magnifyingglass" size={11} /><input
        ref={field} type="text" value={query} placeholder={t("hud.composer.runtime.picker.search")} aria-label={t("hud.composer.runtime.picker.search")} aria-activedescendant={active === undefined ? undefined : `st-${active}`} spellcheck={false} autocomplete="off"
        onInput={(event) => type(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.isComposing || event.keyCode === 229) return;
          const picked = event.key === "Enter" ? shown.find((held) => idOf(held) === active) : undefined;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") setActive(rowAfter(ids, active, event.key === "ArrowDown" ? 1 : -1));
          else if (picked && !isDisabled) onPick(picked);
          else return;
          event.preventDefault();
        }}
      /></span>
      {load.state === "loading" ? <p class="st-loading" role="status" aria-label={t("hud.composer.runtime.picker.loading")}><i class="gh-spinner" /></p> : null}
      {load.state === "failed" ? <div class="st-failed"><p class="st-error" role="alert">{t("hud.composer.runtime.picker.failed", load.reason)}</p><button type="button" class="st-link" onClick={onRetry}>{t("hud.composer.runtime.picker.retry")}</button></div> : null}
      {load.state === "loaded" ? (
        <>
          {above}
          {shown.length === 0 ? <p class="st-empty">{t("hud.composer.runtime.picker.empty")}</p> : (
            <div ref={list} class={`st-models${isShort ? " is-short" : ""}`} role="listbox">
              {shown.map((held) => {
                const { title, detail, isPicked, isChecked } = row(held);
                const id = idOf(held);
                return (
                  <button key={id} id={`st-${id}`} type="button" role="option" class={`st-row${id === active ? " is-active" : ""}`} title={held.displayName} aria-selected={isPicked ?? isChecked ?? false} disabled={isDisabled} tabIndex={-1} onClick={() => onPick(held)}>
                    {isChecked === undefined ? null : <i class={`st-box${isChecked ? " is-on" : ""}`}>{isChecked ? <Icon name="checkmark" size={9} /> : null}</i>}<span>{title}{detail ? <small>{detail}</small> : null}</span>{isPicked ? <Icon name="checkmark" size={11} /> : null}
                  </button>
                );
              })}
            </div>
          )}
        </>
      ) : null}
    </>
  );
}
