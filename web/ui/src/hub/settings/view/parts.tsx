/** Pieces the settings cards share. */
import type { ComponentChildren, JSX } from "preact";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { HubCaption, HubSettingsRow } from "../../components/cards";
import { HubTextField } from "../../components/fields";
import { HubMenuPicker, type MenuOption } from "../../components/menus";
import { HubSwitch } from "../../components/toggles";
import { CONTROL_WIDTH, MENU_WIDTH } from "../../constants";
import { useEditor } from "../editor";
import type { Section } from "../model/changes";
import { draftValue } from "../model/draft";
import type { PathKind } from "../model/types";

/** One card or several with one status: the refusal, and Save or "Saved" at the bottom right. */
export function SavedSection({ section, id, children }: { section?: Section; id?: string; children: ComponentChildren }): JSX.Element {
  const { error, draft, save } = useEditor();
  const status = section ? draft(section).status : "idle";
  return (
    <div class="hs-section" id={id}>
      {children}
      {error && <div role="alert"><HubCaption text={error} tone="danger" /></div>}
      {section && status !== "idle" && (
        <div class="hs-save">
          {status === "dirty" ? <HubButton title={t("common.save")} icon="square.and.arrow.down" onPress={() => void save({}, section)} /> : <span class="hs-saved" role="status"><Icon name="checkmark.circle.fill" size={12} />{t("common.saved")}</span>}
        </div>
      )}
    </div>
  );
}

export interface SwitchRowProps {
  title: string;
  detail?: string;
  isOn: boolean;
  isEnabled?: boolean;
  /** Fades the whole row, not only the switch. */
  isDimmed?: boolean;
  controlWidth?: number;
  onChange: (isOn: boolean) => void;
}
export function SwitchRow({ title, detail, isOn, isEnabled = true, isDimmed = false, controlWidth, onChange }: SwitchRowProps): JSX.Element {
  return <HubSettingsRow title={title} detail={detail} isEnabled={!isDimmed} {...(controlWidth ? { controlWidth } : {})}><HubSwitch label={title} isOn={isOn} isEnabled={isEnabled && !isDimmed} onChange={onChange} /></HubSettingsRow>;
}

export function MenuRow<Value extends string | number>({ title, detail, options, value, menuWidth = MENU_WIDTH.standard, controlWidth, isEnabled = true, onChange }: { title: string; detail?: string; options: readonly MenuOption<Value>[]; value: Value; menuWidth?: number; controlWidth?: number; isEnabled?: boolean; onChange: (value: Value) => void }): JSX.Element {
  return <HubSettingsRow title={title} detail={detail} {...(controlWidth ? { controlWidth } : {})}><HubMenuPicker label={title} options={options} value={value} width={menuWidth} isEnabled={isEnabled} onChange={onChange} /></HubSettingsRow>;
}

/** A path with "Choose". Picking one saves at once; typing waits for Return or Save. `startsAt`: where the dialog opens while the field is empty. */
export function PathRow({ section, field, kind, title, detail, placeholder, saved, startsAt = "" }: { section: Section; field: string; kind: PathKind; title: string; detail?: string; placeholder: string; saved: string; startsAt?: string }): JSX.Element {
  const { draft, edit, save, actions } = useEditor();
  const value = draftValue(draft(section), field, saved);
  const choose = async (): Promise<void> => {
    const chosen = await actions.choosePath(kind, value || startsAt);
    if (chosen === undefined) return;
    edit(section, field, chosen, saved);
    await save({}, section);
  };
  return (
    <HubSettingsRow title={title} detail={detail} controlWidth={CONTROL_WIDTH.paired} hasField>
      <HubTextField label={title} value={value} placeholder={placeholder} isMonospaced onInput={(text) => edit(section, field, text, saved)} onSubmit={() => void save({}, section)} />
      <HubButton title={t("common.choose")} role="secondary" onPress={() => void choose()} />
    </HubSettingsRow>
  );
}
