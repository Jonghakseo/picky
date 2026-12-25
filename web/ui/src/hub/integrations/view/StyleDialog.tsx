/** The editor of a response style (`PickyHubGithubStyleDialog`). The Host writes the message a Pickle gets; the preview shows it. */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { useHub } from "../../components/environment";
import { HubTextArea, HubTextField, TEXT_INSETS } from "../../components/fields";
import { HubModalHeader, initialFocus } from "../../components/modal";
import { HubInlineStatus } from "../../components/states";
import { HubCheckbox } from "../../components/toggles";
import { InlineQuestion, LabeledField } from "../../plugins/shared/parts";
import { settled, type Result } from "../../plugins/shared/result";
import type { GithubErrorCode } from "@src/host/github/protocol";
import type { ModalHost } from "../../model/modal-host";
import { closing, deletionText, isDirty, isShown, problemText, STYLE_LIMITS, styleFailureText, styleProblems, type Question, type StyleDraft, type StyleProblem } from "../model/github-styles";
import type { GithubModel, StylePreview } from "../model/github-store";

const PREVIEW_AFTER_MS = 300;
/** The instruction's box, before the font scale. */
const TEXT_HEIGHT = { least: 96, most: 200 } as const;

/** Lets the window's Esc and backdrop ask the dialog, which holds the unsaved text. */
export interface StyleGate {
  tryClose?: () => void;
}

/** What the Pickle will read: Picky's part quiet, then the instruction. */
function Preview({ model, instruction }: { model: GithubModel; instruction: string }): JSX.Element {
  const [preview, setPreview] = useState<StylePreview>();
  const newest = useRef(0);
  const text = instruction.trim();
  useEffect(() => {
    if (text.length > STYLE_LIMITS.instruction) return;
    const timer = setTimeout(() => {
      const turn = ++newest.current;
      void settled(model.port.previewStyle(text)).then((result) => { if (result.ok && turn === newest.current) setPreview(result.value); });
    }, preview ? PREVIEW_AFTER_MS : 0);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <div>
      <div class="hi-box hi-preview">
        <h3>{t("hub.github.styles.preview.title")}{preview?.isExample && <span>{t("hub.github.styles.preview.example")}</span>}</h3>
        {preview && <p class="hi-preview-context">{preview.context}</p>}
        {text !== "" && <p class="hi-preview-text">{text}</p>}
      </div>
      <p class="hp-small">{t("hub.github.styles.preview.note")}</p>
    </div>
  );
}

export function StyleDialog({ model, styleId, gate, onClose }: { model: GithubModel; styleId?: string; gate: StyleGate; onClose: () => void }): JSX.Element {
  const { fontScale } = useHub();
  const { styles } = model.state.value;
  const style = styles.find(({ id }) => id === styleId);
  const opened: StyleDraft = { name: style?.name ?? "", instruction: style?.instruction ?? "", isDefault: style?.isDefault ?? false };
  const [draft, setDraft] = useState(opened);
  const [saved, setSaved] = useState(opened);
  const [touched, setTouched] = useState({ name: false, instruction: false });
  const [question, setQuestion] = useState<Question>();
  const [isBusy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const isNew = styleId === undefined;
  const isBuiltIn = style?.builtIn !== undefined;
  const problems = styleProblems(draft, styles.filter(({ id }) => id !== styleId).map(({ name }) => name));
  const problemOf = (...kinds: StyleProblem[]): { problem?: string } => { const found = problems.find((problem) => kinds.includes(problem) && isShown(problem, touched)); return found ? { problem: problemText(found) } : {}; };
  const [nameProblem, textProblem] = [problemOf("emptyName", "nameTooLong", "nameTaken"), problemOf("emptyInstruction", "instructionTooLong")];

  gate.tryClose = () => {
    const next = closing({ question, isBusy, isUnsaved: isDirty(draft, saved) });
    setQuestion(next.question);
    if (next.closes) onClose();
  };
  const tryClose = (): void => gate.tryClose!();
  const edit = (part: Partial<StyleDraft>): void => {
    setDraft({ ...draft, ...part });
    setTouched({ name: touched.name || part.name !== undefined, instruction: touched.instruction || part.instruction !== undefined });
    setFailure(undefined);
  };
  const send = async (request: () => Promise<Result<void, GithubErrorCode>>, onDone: () => void): Promise<void> => {
    setBusy(true);
    setFailure(undefined);
    const result = await settled(request());
    setBusy(false);
    if (result.ok) return onDone();
    setFailure(styleFailureText(result.failure));
    setQuestion(undefined);
  };
  const save = (): void => {
    if (problems.length > 0 || isBusy) return setTouched({ name: true, instruction: true });
    void send(() => model.port.saveStyle({ ...(isNew ? {} : { id: styleId }), name: draft.name.trim(), instruction: draft.instruction.trim(), makeDefault: draft.isDefault && !style?.isDefault }), onClose);
  };
  const reset = (): void => void send(() => model.port.resetStyle(styleId!), () => {
    // Picky's own text again, in the app's language: that is what unsaved text is measured against now.
    const shipped = model.state.peek().styles.find(({ id }) => id === styleId);
    if (!shipped) return;
    setDraft({ ...draft, name: shipped.name, instruction: shipped.instruction });
    setSaved({ ...saved, name: shipped.name, instruction: shipped.instruction });
  });

  return (
    <div class="hp-form hp-form-spaced">
      <HubModalHeader title={isNew ? t("hub.github.styles.edit.titleNew") : t("hub.github.styles.edit.title")} {...(isBuiltIn ? { meta: t("hub.github.styles.edit.builtIn") } : {})} onClose={tryClose} />
      <LabeledField title={t("hub.github.styles.edit.name")} {...nameProblem}><HubTextField label={t("hub.github.styles.edit.name")} value={draft.name} isInvalid={nameProblem.problem !== undefined} {...(isNew ? { inputRef: initialFocus } : {})} onInput={(name) => edit({ name })} onSubmit={save} /></LabeledField>
      <LabeledField title={t("hub.github.styles.edit.instruction")} {...textProblem} end={style?.edited && <button type="button" class="hi-reset hb-focus" disabled={isBusy} onClick={reset}><Icon name="arrow.counterclockwise" size={12} />{t("hub.github.styles.edit.reset")}</button>}>
        <HubTextArea label={t("hub.github.styles.edit.instruction")} value={draft.instruction} isInvalid={textProblem.problem !== undefined} heights={[TEXT_HEIGHT.least * fontScale - TEXT_INSETS, TEXT_HEIGHT.most * fontScale - TEXT_INSETS]} {...(isNew ? {} : { inputRef: initialFocus })} onInput={(instruction) => edit({ instruction })} />
      </LabeledField>
      <span class="hi-default" title={style?.isDefault ? t("hub.github.styles.edit.makeDefault.locked") : undefined}><HubCheckbox label={t("hub.github.styles.edit.makeDefault")} isOn={draft.isDefault} isEnabled={!style?.isDefault} onChange={(isDefault) => edit({ isDefault })} /></span>
      <Preview model={model} instruction={draft.instruction} />
      {failure !== undefined && <HubInlineStatus tone="error" message={failure} />}
      {question === "delete" ? (
        <InlineQuestion title={t("hub.github.styles.delete.title", draft.name)} detail={deletionText(style, styles)}>
          <HubButton title={t("common.cancel")} role="secondary" isEnabled={!isBusy} onPress={() => setQuestion(undefined)} />
          <HubButton title={t("hub.github.styles.edit.delete")} role="danger" isBusy={isBusy} onPress={() => void send(() => model.port.deleteStyle(styleId!), onClose)} />
        </InlineQuestion>
      ) : question === "discard" ? (
        <InlineQuestion title={t("hub.github.styles.discard.title")} detail={t("hub.github.styles.discard.detail")}>
          <HubButton title={t("hub.github.styles.discard.keep")} role="secondary" isDefault onPress={() => setQuestion(undefined)} />
          <HubButton title={t("hub.github.styles.discard.confirm")} role="danger" onPress={onClose} />
        </InlineQuestion>
      ) : (
        <div class="hp-dialog-buttons">
          {!isNew && !isBuiltIn && <HubButton title={t("hub.github.styles.edit.delete")} role="danger" isEnabled={!isBusy} onPress={() => setQuestion("delete")} />}
          <span class="hp-space" />
          <HubButton title={t("common.cancel")} role="secondary" isEnabled={!isBusy} onPress={tryClose} />
          <HubButton title={t("hub.github.styles.edit.save")} isDefault isBusy={isBusy} isEnabled={problems.length === 0} onPress={save} />
        </div>
      )}
    </div>
  );
}

export const presentStyle = (modals: ModalHost, model: GithubModel, styleId: string | undefined): void => {
  const gate: StyleGate = {};
  modals.present({ width: 540, label: styleId === undefined ? t("hub.github.styles.edit.titleNew") : t("hub.github.styles.edit.title"), onRequestDismiss: () => gate.tryClose?.(), content: () => <StyleDialog model={model} styleId={styleId} gate={gate} onClose={() => modals.dismiss()} /> });
};
