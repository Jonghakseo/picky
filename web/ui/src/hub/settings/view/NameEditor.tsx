/** The one place where the main agent's name is typed (`PickyMainAgentNameEditor`): settings, and the first-run card. */
import type { JSX } from "preact";
import { useEffect, useReducer, useRef } from "preact/hooks";
import { t } from "../../../i18n";
import { HubButton, HubTextLink } from "../../components/buttons";
import { HubTextField } from "../../components/fields";
import { HubInlineStatus } from "../../components/states";
import { DEFAULT_NAME, nameView, normalizeName, openName, reduceName, type IdentityState } from "../model/name-editor";
import type { SettingsActions } from "../model/types";

export interface NameEditorProps {
  identity: IdentityState;
  actions: SettingsActions["identity"];
  /** `onboarding`: a title, a line of help and one button. */
  style?: "settings" | "onboarding";
  /** Opens with other text than the saved name. */
  initialText?: string;
}

export function NameEditor({ identity, actions, style = "settings", initialText }: NameEditorProps): JSX.Element {
  const [draft, send] = useReducer(reduceName, undefined, () => openName(identity.name, initialText));
  const latest = useRef({ draft, identity });
  latest.current = { draft, identity };
  useEffect(() => send({ type: "nameChanged", name: identity.name }), [identity.name]);
  const view = nameView(draft, identity);

  const store = async (text: string, revision: number): Promise<void> => {
    const normalized = normalizeName(text);
    if ("error" in normalized) return;
    send({ type: "saving" });
    const result = await actions.save(normalized.name).catch((cause: unknown) => ({ ok: false as const, detail: cause instanceof Error ? cause.message : String(cause) }));
    send({ type: "saveEnded", revision, name: normalized.name, result });
  };
  const save = (): void => { if (view.canSave) void store(draft.text, draft.revision); };
  const cancel = (): void => send({ type: "cancelled", name: identity.name });
  const reset = (): void => {
    send({ type: "typed", text: DEFAULT_NAME });
    void store(DEFAULT_NAME, draft.text === DEFAULT_NAME ? draft.revision : draft.revision + 1);
  };

  const isOnboarding = style === "onboarding";
  return (
    <div class={`hs-name hs-name-${style}`}>
      {isOnboarding && <header><h3>{t("mainAgent.name.onboarding.title")}</h3><p class="hb-selectable">{t("mainAgent.name.help")}</p></header>}
      {identity.loadFailed ? <HubInlineStatus tone="error" message={t("mainAgent.name.loadFailed")} action={{ title: t("hub.common.retry"), onPress: actions.reload }} /> : (
        <div class="hs-name-body">
          <div class="hs-name-line">
            <div class="hs-name-field"><HubTextField id={isOnboarding ? undefined : "hub-main-agent-name"} label={t("mainAgent.name.field")} value={draft.text} isInvalid={view.isInvalid} isEnabled={identity.canEdit} onInput={(text) => send({ type: "typed", text })} onSubmit={save} onCancel={cancel} /></div>
            {isOnboarding ? <HubButton title={t("mainAgent.name.onboarding.confirm")} isBusy={draft.isSaving} isEnabled={view.canSave} onPress={save} /> : (
              <div class="hs-name-actions" data-dirty={view.isDirty || undefined}>
                {/* Their width is always held, so the field does not shrink under the first letter. */}
                <span class="hs-name-commit" {...(view.isDirty ? {} : { inert: true, "aria-hidden": "true" })}>
                  <HubButton title={t("common.save")} isBusy={draft.isSaving} isEnabled={view.canSave} onPress={save} />
                  <HubButton title={t("common.cancel")} role="secondary" isEnabled={identity.canEdit} onPress={cancel} />
                </span>
                {!view.isDirty && view.canReset && <span class="hs-name-reset"><HubTextLink title={t("mainAgent.name.reset")} onPress={reset} /></span>}
              </div>
            )}
          </div>
          {view.status && <HubInlineStatus tone={view.status.tone} message={view.status.text} {...(view.status.action ? { action: { title: t("hub.common.retry"), onPress: actions.retrySync } } : {})} />}
        </div>
      )}
    </div>
  );
}
