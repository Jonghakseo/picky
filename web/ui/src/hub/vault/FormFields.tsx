/** The fields Add and Edit share (`PickyHubVaultTargetFields.swift`, `PickyHubVaultNoteField`). */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { t } from "../../i18n";
import { HubTextLink } from "../components/buttons";
import { HubMenuPicker } from "../components/menus";
import { HubTextArea, HubTextField } from "../components/fields";
import { METHODS, presetOptions, type FormField, type FormValues } from "./form";
import { VaultField } from "./parts";

/** The room of `PickyHubVaultLinesField`, then it scrolls. */
const LINES_HEIGHT = [56, 96] as const;

export interface FieldsProps {
  values: FormValues;
  /** The field the first problem is about. */
  wrong: FormField | undefined;
  onChange: (part: Partial<FormValues>) => void;
}

export const NameField = ({ values, wrong, onChange }: FieldsProps): JSX.Element => <VaultField title={t("vault.field.name")}><HubTextField label={t("vault.field.name")} value={values.name} placeholder={values.kind === "login" ? "GitHub" : "Linear API"} isInvalid={wrong === "name"} onInput={(name) => onChange({ name })} /></VaultField>;

function LoginFields({ values, wrong, onChange }: FieldsProps): JSX.Element {
  return (
    <>
      <VaultField title={t("vault.field.sites")} hint={t("vault.field.sites.hint")}><HubTextArea isMonospaced label={t("vault.field.sites")} value={values.hosts} heights={LINES_HEIGHT} placeholder="github.com" isInvalid={wrong === "hosts"} onInput={(hosts) => onChange({ hosts })} /></VaultField>
      <VaultField title={t("vault.field.username")}><HubTextField label={t("vault.field.username")} value={values.username} placeholder="me@example.com" isInvalid={wrong === "username"} onInput={(username) => onChange({ username })} /></VaultField>
    </>
  );
}

function TokenFields({ values, wrong, onChange }: FieldsProps): JSX.Element {
  const { preset, header, prefix, methods, paths } = values;
  const [isOpen, setOpen] = useState(methods.length > 0 || paths !== "");
  // A wrong path must be in sight.
  const showsLimits = isOpen || wrong === "paths";
  return (
    <>
      <VaultField title={t("vault.field.hosts.optional")} hint={t("vault.field.hosts.hint")}><HubTextArea isMonospaced label={t("vault.field.hosts.optional")} value={values.hosts} heights={LINES_HEIGHT} placeholder="api.example.com" isInvalid={wrong === "hosts"} onInput={(hosts) => onChange({ hosts })} /></VaultField>
      <VaultField title={t("vault.field.attach")}>
        <HubMenuPicker isFitted label={t("vault.field.attach")} options={presetOptions()} value={preset} onChange={(next) => onChange({ preset: next })} />
        {preset === "custom" && (
          <div class="vt-pair">
            <VaultField title={t("vault.field.attach.header")}><HubTextField label={t("vault.field.attach.header")} value={header} placeholder="X-API-Key" isMonospaced isInvalid={wrong === "header"} onInput={(next) => onChange({ header: next })} /></VaultField>
            <VaultField title={t("vault.field.attach.prefix")} hint={t("vault.field.attach.prefix.hint")}><HubTextField label={t("vault.field.attach.prefix")} value={prefix} placeholder="Bearer " isMonospaced isInvalid={wrong === "prefix"} onInput={(next) => onChange({ prefix: next })} /></VaultField>
          </div>
        )}
      </VaultField>
      <div class="vt-limits"><HubTextLink title={showsLimits ? t("vault.field.limits.hide") : t("vault.field.limits.show")} onPress={() => setOpen(!showsLimits)} /></div>
      {showsLimits && (
        <>
          <VaultField title={t("vault.field.methods")} hint={t("vault.field.methods.hint")}>
            <div class="vt-methods" role="group" aria-label={t("vault.field.methods")}>{METHODS.map((method) => <button key={method} type="button" class="vt-method hb-focus" aria-pressed={methods.includes(method)} onClick={() => onChange({ methods: methods.includes(method) ? methods.filter((other) => other !== method) : [...methods, method] })}>{method}</button>)}</div>
          </VaultField>
          <VaultField title={t("vault.field.paths")} hint={t("vault.field.paths.hint")}><HubTextArea isMonospaced label={t("vault.field.paths")} value={paths} heights={LINES_HEIGHT} placeholder="/api/0/" isInvalid={wrong === "paths"} onInput={(next) => onChange({ paths: next })} /></VaultField>
        </>
      )}
    </>
  );
}
export const TargetFields = (props: FieldsProps): JSX.Element => (props.values.kind === "login" ? <LoginFields {...props} /> : <TokenFields {...props} />);

export const NoteField = ({ values, wrong, isFocused = false, onChange }: FieldsProps & { isFocused?: boolean }): JSX.Element => (
  <VaultField title={t("vault.field.note")} hint={t("vault.field.note.hint")}>
    <HubTextArea label={t("vault.field.note")} value={values.note} heights={LINES_HEIGHT} placeholder={values.kind === "login" ? t("vault.field.note.placeholder.login") : t("vault.field.note.placeholder.token")} isInvalid={wrong === "note"} focusKey={isFocused ? 0 : undefined} onInput={(note) => onChange({ note })} />
  </VaultField>
);
