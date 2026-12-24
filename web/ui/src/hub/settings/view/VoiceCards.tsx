/** Settings > Voice and input: recognition, the meeting cards, replies read aloud (`CompanionPanelSettingsView.voiceCards`). */
import type { ComponentChildren, JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, HubPillButton, Spinner } from "../../components/buttons";
import { HubSettingsCard, HubSettingsRow, HubSettingsRowContent } from "../../components/cards";
import { HubSecretField, HubTextArea, HubTextField } from "../../components/fields";
import { HubMenuPicker, type MenuOption } from "../../components/menus";
import { HubChoiceCards, HubSwitch } from "../../components/toggles";
import { CONTROL_WIDTH, MENU_WIDTH } from "../../constants";
import { useEditor } from "../editor";
import { secretField } from "../model/changes";
import { draftValue } from "../model/draft";
import { firstVoice, localeOptions, voiceLocale, voiceOptions } from "../model/edge-voices";
import type { SecretAccount, SettingValue } from "../model/types";
import {
  connectionText, currentCheck, GROQ_LANGUAGES, GROQ_MODELS, groqLanguageTitle, groqModel, KEY_PROVIDER, OPENAI_STT_MODEL, offersVocabulary, providerName, showsKeyGuide, STT_FIELDS, STT_PROVIDERS, sttNoteKey, TTS_FIELDS, TTS_PROVIDERS, ttsParts,
  type ConnectionCheck, type KeyProvider, type VoiceField, type VoiceTextKey,
} from "../model/voice";
import { MeetingCards } from "./MeetingCards";
import { SavedSection, SwitchRow } from "./parts";

/** Padding between the main column and a field group: 16 of the row on both sides. */
const ROW_INSET = 16;

/** The voice cards' text fields and keys, as they are typed and saved. */
function useVoiceFields() {
  const editor = useEditor();
  const state = editor.draft("voice");
  return {
    editor,
    text: (key: VoiceTextKey) => draftValue(state, key, editor.data.app[key]),
    typeText: (key: VoiceTextKey, value: string) => editor.edit("voice", key, value, editor.data.app[key]),
    isStored: (account: SecretAccount) => editor.data.secrets[account] === "set",
    secret: (account: SecretAccount): string | undefined => state.edits[secretField(account)],
    typeSecret: (account: SecretAccount, value: string) => editor.edit("voice", secretField(account), value, editor.data.secrets[account] === "set" ? undefined : ""),
    /** Saves what is typed, with a choice made at the same time. */
    commit: (path?: string[], value: SettingValue = null) => editor.save(path ? { app: [{ path, value }] } : {}, "voice"),
  };
}

function Labeled({ label, note, children }: { label: string; note?: string; children: ComponentChildren }): JSX.Element {
  return <div class="hs-labeled"><span class="hs-label">{label}</span>{children}{note && <p class="hs-field-note hb-selectable">{note}</p>}</div>;
}

function Fields({ fields }: { fields: readonly VoiceField[] }): JSX.Element {
  const voice = useVoiceFields();
  return (
    <>
      {fields.map((field) => {
        const label = t(field.labelKey);
        const shared = { label, placeholder: field.placeholderKey ? t(field.placeholderKey) : field.placeholder, isMonospaced: true, onSubmit: () => void voice.commit() };
        return (
          <Labeled key={field.labelKey} label={label} {...(field.noteKey ? { note: t(field.noteKey) } : {})}>
            {"secret" in field ? <HubSecretField {...shared} draft={voice.secret(field.secret)} isStored={voice.isStored(field.secret)} onInput={(value) => voice.typeSecret(field.secret, value)} /> : <HubTextField {...shared} value={voice.text(field.setting)} onInput={(value) => voice.typeText(field.setting, value)} />}
          </Labeled>
        );
      })}
    </>
  );
}

/** A key with its connection check, and either how to get one or a link to where it is managed. */
export function KeyFields({ provider }: { provider: KeyProvider }): JSX.Element {
  const voice = useVoiceFields();
  const { actions, data } = voice.editor;
  const { account, name, consoleUrl, steps, placeholder } = KEY_PROVIDER[provider];
  const label = t(provider === "groq" ? "settings.voice.stt.apiKey" : "settings.voice.openai.stt.apiKey");
  const typed = voice.secret(account);
  const hasKey = typed === undefined ? voice.isStored(account) : typed.trim() !== "";
  // A result belongs to the key it was made with, so any edit of the key hides it.
  const revision = useRef(0);
  const [check, setCheck] = useState<ConnectionCheck>();
  const shown = currentCheck(check, provider, revision.current);
  const isChecking = shown !== undefined && shown.result === undefined;
  const run = async (): Promise<void> => {
    const pending: ConnectionCheck = { provider, revision: revision.current };
    setCheck(pending);
    // Saved first, so the check tries what dictation will use.
    const isSaved = await voice.commit();
    if (!isSaved) return setCheck((known) => (known === pending ? undefined : known));
    const model = provider === "groq" ? groqModel(data.app.groqSTTModel) : voice.text("openAISTTModel").trim() || OPENAI_STT_MODEL;
    const result = await actions.checkKey(provider, { model, baseUrl: provider === "groq" ? "" : voice.text("openAISTTBaseURL").trim() }).catch(() => ({ kind: "failed" }) as const);
    setCheck((known) => (known === pending ? { ...pending, result } : known));
  };
  const outcome = shown?.result && connectionText(provider, shown.result);
  return (
    <Labeled label={label}>
      <div class="hs-key">
        <HubSecretField
          label={label} placeholder={placeholder} isMonospaced isInvalid={shown?.result?.kind === "invalidKey"} draft={typed} isStored={voice.isStored(account)} onSubmit={() => void voice.commit()}
          onInput={(value) => { revision.current += 1; voice.typeSecret(account, value); }}
        />
        <HubButton title={isChecking ? t("settings.voice.stt.checking") : t("settings.voice.stt.check")} role="secondary" isBusy={isChecking} isEnabled={hasKey} onPress={() => void run()} />
      </div>
      {outcome && <p class={`hs-check hb-selectable hb-tone-${outcome.tone}`} role="status"><Icon name={outcome.icon} size={14} />{outcome.text}</p>}
      {showsKeyGuide(hasKey, shown) ? (
        <div class="hs-box hs-guide">
          <span class="hs-label">{t("settings.voice.stt.keyGuide.title")}</span>
          <ol>{steps.map((step) => <li key={step} class="hb-selectable">{t(step)}</li>)}</ol>
          <div><HubPillButton title={t("settings.voice.stt.keyGuide.open", name)} icon="arrow.up.right" onPress={() => actions.openUrl(consoleUrl)} /></div>
        </div>
      ) : <p class="hs-field-note">{t("settings.voice.stt.consoleLink.body", name)} <button type="button" class="hs-inline-link hb-focus" onClick={() => actions.openUrl(consoleUrl)}>{t("settings.voice.stt.consoleLink.action")}<Icon name="arrow.up.right" size={12} /></button></p>}
    </Labeled>
  );
}

function GroqFields(): JSX.Element {
  const voice = useVoiceFields();
  const { groqSTTModel, groqSTTLanguage } = voice.editor.data.app;
  return (
    <>
      <KeyFields provider="groq" />
      <Labeled label={t("settings.voice.stt.model")}>
        <HubChoiceCards
          label={t("settings.voice.stt.model")} inset={ROW_INSET} value={groqModel(groqSTTModel)} onChange={(model) => void voice.commit(["groqSTTModel"], model)}
          options={[
            { value: GROQ_MODELS.accurate, title: t("settings.voice.stt.model.accurate"), caption: GROQ_MODELS.accurate, detail: t("settings.voice.stt.model.accurate.detail") },
            { value: GROQ_MODELS.fast, title: t("settings.voice.stt.model.fast"), caption: GROQ_MODELS.fast, detail: t("settings.voice.stt.model.fast.detail") },
          ]}
        />
      </Labeled>
      <Labeled label={t("settings.voice.stt.language")}><HubMenuPicker label={t("settings.voice.stt.language")} width={MENU_WIDTH.field} value={groqSTTLanguage} options={GROQ_LANGUAGES.map((language) => ({ value: language, title: groqLanguageTitle(language) }))} onChange={(language) => void voice.commit(["groqSTTLanguage"], language)} /></Labeled>
    </>
  );
}

export function Vocabulary(): JSX.Element {
  const voice = useVoiceFields();
  return (
    <Labeled label={t("settings.voice.stt.vocabulary")}>
      <HubTextArea label={t("settings.voice.stt.vocabulary")} placeholder={t("settings.voice.stt.vocabulary.placeholder")} lines={[2, 4]} textClass="hs-words" value={voice.text("sttVocabulary")} onInput={(value) => voice.typeText("sttVocabulary", value)} onSubmit={() => void voice.commit()} />
      <p class="hs-field-note hb-selectable">{t("settings.voice.stt.vocabulary.note")}</p>
      <div class="hs-context-words"><span>{t("settings.voice.stt.vocabulary.context")}</span><HubSwitch label={t("settings.voice.stt.vocabulary.context")} size="small" isOn={voice.editor.data.app.sttIncludesContextTerms} onChange={(isOn) => void voice.commit(["sttIncludesContextTerms"], isOn)} /></div>
    </Labeled>
  );
}

function SystemSpeech(): JSX.Element {
  const voice = useVoiceFields();
  const { data, actions } = voice.editor;
  return (
    <>
      {data.isSystemDictationOff && <div class="hs-box hs-offer" role="alert"><p><Icon name="exclamationmark.triangle.fill" size={14} class="hb-tone-warning" />{t("settings.voice.stt.appleDictationDisabled")}</p><HubPillButton title={t("hud.dictation.openSettings")} icon="arrow.up.right" onPress={() => actions.openSystemSettings("dictation")} /></div>}
      <div class="hs-box hs-offer"><div><span class="hs-label">{t("settings.voice.stt.upsell.title")}</span><p>{t("settings.voice.stt.upsell.body")}</p></div><HubButton title={t("settings.voice.stt.upsell.action")} role="secondary" onPress={() => void voice.commit(["sttProvider"], "groq")} /></div>
    </>
  );
}

function EdgeFields(): JSX.Element {
  const voice = useVoiceFields();
  const { data: { edgeVoices, app: { edgeTTSVoice: chosen } }, actions } = voice.editor;
  useEffect(() => actions.loadEdgeVoices(), []);
  const pick = (id: string | undefined): void => { if (id !== undefined && id !== chosen) void voice.commit(["edgeTTSVoice"], id); };
  return (
    <>
      <p class="hs-field-note hb-selectable hb-tone-warning">{t("settings.voice.edge.disclosure")}</p>
      {(edgeVoices.kind === "idle" || edgeVoices.kind === "loading") && <p class="hs-field-note hs-voices-loading" role="status"><Spinner size={14} />{t("settings.voice.edge.loading")}</p>}
      {edgeVoices.kind === "failed" && (
        <>
          <p class="hs-field-note hb-selectable">{t("settings.voice.edge.selectedVoice", chosen)}</p>
          <p class="hs-field-note hb-selectable hb-tone-danger" role="alert">{edgeVoices.message}</p>
          <div><HubButton title={t("settings.voice.edge.retry")} role="secondary" onPress={actions.loadEdgeVoices} /></div>
        </>
      )}
      {edgeVoices.kind === "loaded" && (
        <>
          <Labeled label={t("settings.voice.edge.language")}><HubMenuPicker label={t("settings.voice.edge.language")} width={MENU_WIDTH.field} value={voiceLocale(edgeVoices.voices, chosen)} options={localeOptions(edgeVoices.voices, chosen)} onChange={(locale) => pick(firstVoice(edgeVoices.voices, locale))} /></Labeled>
          <Labeled label={t("settings.voice.edge.voice")}><HubMenuPicker label={t("settings.voice.edge.voice")} width={MENU_WIDTH.field} value={chosen} options={voiceOptions(edgeVoices.voices, chosen)} onChange={pick} /></Labeled>
        </>
      )}
    </>
  );
}

function RecognitionCard(): JSX.Element {
  const voice = useVoiceFields();
  const { sttProvider: provider } = voice.editor.data.app;
  const note = sttNoteKey(provider);
  const options: MenuOption<typeof provider>[] = STT_PROVIDERS.map((value) => ({ value, title: providerName(value, "transcription") }));
  return (
    <HubSettingsCard title={t("settings.voice.card.stt")}>
      <HubSettingsRow title={t("settings.voice.provider.stt")} detail={note && t(note)} controlWidth={CONTROL_WIDTH.provider}><HubMenuPicker label={t("settings.voice.provider.stt")} width={MENU_WIDTH.model} value={provider} options={options} onChange={(value) => void voice.commit(["sttProvider"], value)} /></HubSettingsRow>
      <HubSettingsRowContent>
        {provider === "local" && <SystemSpeech />}
        {provider === "groq" && <GroqFields />}
        {provider === "openai" && <KeyFields provider="openai" />}
        <Fields fields={STT_FIELDS[provider]} />
        {offersVocabulary(provider) && <Vocabulary />}
      </HubSettingsRowContent>
    </HubSettingsCard>
  );
}

function SpeechCard(): JSX.Element {
  const voice = useVoiceFields();
  const { data: { app }, actions } = voice.editor;
  const parts = ttsParts(app);
  return (
    <HubSettingsCard title={t("settings.voice.card.tts")}>
      <SwitchRow title={t("settings.voice.tts.toggle")} detail={t("settings.tts.disabledNote")} isOn={app.ttsEnabled} onChange={(isOn) => void voice.commit(["ttsEnabled"], isOn)} />
      <HubSettingsRow title={t("settings.voice.provider.tts")} {...(parts.showsSystemVoice ? { detail: t("settings.voice.tts.localDetail") } : {})} controlWidth={CONTROL_WIDTH.provider}>
        {parts.showsSystemVoice && <HubButton title={t("settings.voice.tts.chooseVoice")} role="secondary" icon="speaker.wave.2" onPress={() => actions.openSystemSettings("speechVoices")} />}
        <span class={app.ttsEnabled ? undefined : "hb-dimmed"}><HubMenuPicker label={t("settings.voice.provider.tts")} width={MENU_WIDTH.model} isEnabled={app.ttsEnabled} value={app.ttsProvider} options={TTS_PROVIDERS.map((value) => ({ value, title: providerName(value, "speech") }))} onChange={(value) => void voice.commit(["ttsProvider"], value)} /></span>
      </HubSettingsRow>
      {parts.showsFields && <HubSettingsRowContent>{app.ttsProvider === "edge" ? <EdgeFields /> : <Fields fields={TTS_FIELDS[app.ttsProvider]} />}</HubSettingsRowContent>}
      {parts.showsSkipWhileMuted && <SwitchRow title={t("settings.voice.tts.skipWhileMuted")} detail={t("settings.voice.tts.skipWhileMuted.detail")} isOn={app.ttsSkipWhileMuted} onChange={(isOn) => void voice.commit(["ttsSkipWhileMuted"], isOn)} />}
    </HubSettingsCard>
  );
}

export const VoiceCards = (): JSX.Element => <SavedSection section="voice"><RecognitionCard /><MeetingCards /><SpeechCard /></SavedSection>;
