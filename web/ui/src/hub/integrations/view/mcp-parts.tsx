/** Pieces of the MCP list and its dialogs. */
import type { ComponentChildren, JSX } from "preact";
import { useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubTextLink, Spinner } from "../../components/buttons";
import { HubTextArea, HubTextField, TEXT_INSETS } from "../../components/fields";
import { HubMenuPicker } from "../../components/menus";
import { SCOPES, scopeTitle, type McpScope, type McpSecret, type PlainError } from "../model/mcp";
import { addedPair, type Pair } from "../model/mcp-draft";
import { secretKey, type FieldChange } from "../model/mcp-proposal";

/** The original text of an error, or an entry. */
export const CodeText = ({ text }: { text: string }): JSX.Element => <pre class="hi-code-text hb-selectable">{text}</pre>;

/** Plain words, with the original behind "Details". */
export function ErrorLine({ error: { summary, details }, showsIcon = false, onOpenFile }: { error: PlainError; showsIcon?: boolean; onOpenFile?: () => void }): JSX.Element {
  const [isOpen, setOpen] = useState(false);
  return (
    <div class="hi-error" role="alert">
      <div>{showsIcon && <Icon name="exclamationmark.triangle.fill" size={13} />}<span class="hb-selectable">{summary}</span>{onOpenFile && <HubTextLink title={t("hub.mcp.configError.open")} onPress={onOpenFile} />}{details !== undefined && <HubTextLink title={isOpen ? t("hub.mcp.details.hide") : t("hub.mcp.details")} onPress={() => setOpen(!isOpen)} />}</div>
      {isOpen && <CodeText text={details!} />}
    </div>
  );
}

export const SummaryBox = ({ children }: { children: ComponentChildren }): JSX.Element => <div class="hi-summary">{children}</div>;
export const SummaryRow = ({ label, value, isMono = true }: { label: string; value: string; isMono?: boolean }): JSX.Element => <div class="hi-summary-row"><span>{label}</span><span class={isMono ? "hi-mono hb-selectable" : "hb-selectable"}>{value}</span></div>;

export interface Step {
  title: string;
  detail?: string;
  state: "done" | "running" | "pending";
}
export function Steps({ steps }: { steps: readonly Step[] }): JSX.Element {
  return (
    <ol class="hi-summary hi-flow-steps">
      {steps.map(({ title, detail, state }) => (
        <li key={title} data-state={state} {...(state === "running" ? { "aria-current": "step" as const } : {})}>
          <span class="hi-step-mark">{state === "running" ? <Spinner size={12} /> : <Icon name={state === "done" ? "checkmark.circle.fill" : "circle"} size={14} />}</span><div><span>{title}</span>{detail && <small>{detail}</small>}</div>
        </li>
      ))}
    </ol>
  );
}

export const ScopeRow = ({ scope, onChange }: { scope: McpScope; onChange: (scope: McpScope) => void }): JSX.Element => <div class="hi-scope"><span>{t("hub.mcp.scope.label")}</span><HubMenuPicker label={t("hub.mcp.scope.label")} options={SCOPES.map((value) => ({ value, title: scopeTitle(value) }))} value={scope} onChange={onChange} /></div>;

const JSON_HEIGHT = { least: 150, most: 240 } as const;
export const JsonBox = ({ label, value, least = JSON_HEIGHT.least, onInput }: { label: string; value: string; least?: number; onInput: (text: string) => void }): JSX.Element => <HubTextArea label={label} value={value} isMonospaced textClass="hp-box-code" heights={[least - TEXT_INSETS, JSON_HEIGHT.most - TEXT_INSETS]} onInput={onInput} />;

/** Environment variables or headers. A stored secret is an empty field that keeps it. */
export function Pairs({ pairs, addTitle, onChange }: { pairs: readonly Pair[]; addTitle: string; onChange: (pairs: Pair[]) => void }): JSX.Element {
  const edit = (id: number, part: Partial<Pair>): void => onChange(pairs.map((pair) => (pair.id === id ? { ...pair, ...part } : pair)));
  return (
    <div class="hi-pairs">
      {pairs.map(({ id, key, value, isStored }) => (
        <div key={id}>
          <HubTextField label={t("hub.mcp.edit.pair.key")} value={key} isMonospaced onInput={(next) => edit(id, { key: next })} />
          <HubTextField label={t("hub.mcp.edit.pair.value", key)} value={value} isMonospaced={!isStored} isSecret={isStored} placeholder={isStored ? t("hub.mcp.edit.secret.kept") : ""} onInput={(next) => edit(id, { value: next })} />
          <button type="button" class="hi-remove hb-focus" aria-label={t("hub.mcp.edit.pair.remove", key)} title={t("hub.mcp.edit.pair.remove", key)} onClick={() => onChange(pairs.filter((pair) => pair.id !== id))}><Icon name="minus.circle" size={15} /></button>
        </div>
      ))}
      <div><HubTextLink title={addTitle} onPress={() => onChange(addedPair(pairs))} /></div>
    </div>
  );
}

export function SecretField({ secret: { path, hint }, isUpdate, value, onInput }: { secret: McpSecret; isUpdate: boolean; value: string; onInput: (value: string) => void }): JSX.Element {
  const key = secretKey(path);
  return (
    <div class="hi-secret">
      <div><Icon name="key.fill" size={13} class="hb-tone-warning" /><code>{key}</code><small>{isUpdate ? t("hub.mcp.secret.optional") : t("hub.mcp.secret.required")}</small></div>
      <HubTextField label={key} value={value} isSecret placeholder={isUpdate ? t("hub.mcp.edit.secret.kept") : ""} onInput={onInput} />
      <small class="hb-selectable">{hint ? t("hub.mcp.secret.hintWithNote", hint) : t("hub.mcp.secret.note")}</small>
    </div>
  );
}

export function KeyChange({ change: { field, before, after } }: { change: FieldChange }): JSX.Element {
  return <div class="hi-change"><small>{field}</small><code class="hi-change-before"><b>{"\u2212"}</b><span>{before ?? t("hub.mcp.review.none")}</span></code><code class="hi-change-after"><b>+</b><span>{after ?? t("hub.mcp.review.none")}</span></code></div>;
}
