/** Adds a web login or an API token (`PickyHubVaultAddDialog`). The value goes out with "Add" and is kept nowhere here. */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { t } from "../../i18n";
import { HubButton } from "../components/buttons";
import { HubHiddenField } from "../components/fields";
import { HubMenuPicker } from "../components/menus";
import { HubDialogBody, HubModalHeader } from "../components/modal";
import { HubInlineStatus } from "../components/states";
import { HubSegments, HubSwitch } from "../components/toggles";
import { approvalOptions, subjectOptions } from "./choices";
import { EMPTY_FORM, FormIssue, isFilled, newItem, type FormField, type FormValues } from "./form";
import { NameField, NoteField, TargetFields } from "./FormFields";
import { VaultField } from "./parts";
import type { VaultActions } from "./types";
import { failureText } from "./words";

/** What is wrong with a form: the sentence under it and the field in red. Any edit clears it. */
export interface FormProblem {
  text: string;
  field?: FormField;
}
export const problemOf = (code: Parameters<typeof failureText>[0]): FormProblem => ({ text: failureText(code), ...(code === "vaultNameTaken" ? { field: "name" as const } : {}) });

export function AddDialog({ actions, onClose }: { actions: VaultActions; onClose: () => void }): JSX.Element {
  const [values, setValues] = useState<FormValues>(EMPTY_FORM);
  const [problem, setProblem] = useState<FormProblem>();
  const [isAdding, setAdding] = useState(false);
  const change = (part: Partial<FormValues>): void => {
    setValues({ ...values, ...part });
    setProblem(undefined);
  };
  const fields = { values, wrong: problem?.field, onChange: change };
  const isLogin = values.kind === "login";
  const add = async (): Promise<void> => {
    const made = newItem(values);
    if (made instanceof FormIssue) return setProblem({ text: made.message, field: made.field });
    setProblem(undefined);
    setAdding(true);
    const failure = await actions.create(made.item, made.value);
    setAdding(false);
    if (failure) setProblem(problemOf(failure));
    else onClose();
  };
  return (
    <HubDialogBody>
      <HubModalHeader title={t("vault.add.title")} onClose={onClose} />
      <HubSegments size="large" label={t("vault.kind.label")} options={[{ value: "login", title: t("vault.kind.login") }, { value: "token", title: t("vault.kind.token") }]} value={values.kind} onChange={(kind) => change({ kind })} />
      <NameField {...fields} />
      {isLogin && <TargetFields {...fields} />}
      <VaultField title={isLogin ? t("vault.field.password") : t("vault.field.token")}>
        {isLogin ? <HubHiddenField key="password" label={t("vault.field.password")} value={values.password} placeholder={t("vault.field.password.placeholder")} onInput={(password) => change({ password })} />
          : <HubHiddenField key="token" label={t("vault.field.token")} value={values.token} placeholder={t("vault.field.token.placeholder")} onInput={(token) => change({ token })} />}
      </VaultField>
      {!isLogin && <TargetFields {...fields} />}
      <hr class="vt-line" />
      <div class="vt-agents">
        <div class="vt-switch-row"><div><strong>{t("vault.agentUse.title")}</strong><p class="vt-hint">{t("vault.add.agentUse.hint")}</p></div><HubSwitch label={t("vault.agentUse.title")} size="small" isOn={values.enabled} onChange={(enabled) => change({ enabled })} /></div>
        <div class="vt-menus">
          <HubMenuPicker isFitted label={t("vault.subject.label")} options={subjectOptions()} value={values.subject} onChange={(subject) => change({ subject })} />
          <HubMenuPicker isFitted label={t("vault.approval.label")} options={approvalOptions()} value={values.approval} onChange={(approval) => change({ approval })} />
        </div>
        <NoteField {...fields} />
      </div>
      {problem && <HubInlineStatus tone="error" message={problem.text} />}
      <footer class="vt-buttons">
        <HubButton title={t("common.cancel")} role="secondary" isEnabled={!isAdding} onPress={onClose} />
        {/* Not the dialog's default: Return in a field adds nothing. */}
        <HubButton title={t("vault.add.confirm")} isBusy={isAdding} isEnabled={isFilled(values)} onPress={() => void add()} />
      </footer>
    </HubDialogBody>
  );
}
