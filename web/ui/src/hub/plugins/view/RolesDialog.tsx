/** The roles a Pickle hands work to (Picky/Hub/Subagents/PickyHubSubagentRolesDialog.swift). */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { useHub } from "../../components/environment";
import { HubTextArea, HubTextField } from "../../components/fields";
import { HubModalHeader } from "../../components/modal";
import { HubInlineStatus } from "../../components/states";
import { HubSegments } from "../../components/toggles";
import { BLANK_ROLE, canSubmit, deletedSummary, deleteDetail, NEW_ROLE, roleSave, roleSummary, TIERS, tierTitle, type RoleDraft, type SubagentRole, type SubagentsModel, type Tier } from "../model/subagents";
import { InlineQuestion, LabeledField, SmallLink, ToneLink } from "../shared/parts";
import { countText } from "../shared/text";

const tierOptions = (): { value: Tier; title: string }[] => TIERS.map((tier) => ({ value: tier, title: tierTitle(tier) }));
/** The instructions' box, before the font scale: a new role's, an existing one's, and the most. */
const PROMPT_HEIGHT = { new: 96, open: 160, most: 280 } as const;

/** What is typed stays when a save is refused; typing clears the refusal. */
function RoleEditor({ role, model, onFinish }: { role?: SubagentRole; model: SubagentsModel; onFinish: () => void }): JSX.Element {
  const { fontScale } = useHub();
  const [draft, setDraft] = useState<RoleDraft>(role ?? BLANK_ROLE);
  const [isDeleting, setDeleting] = useState(false);
  const key = role?.name ?? NEW_ROLE;
  const { busy, problems } = model.view.value;
  const isBusy = busy.includes(key);
  const problem = problems[key];
  const at = (field: string): { problem?: string } => (problem?.field === field ? { problem: problem.message } : {});
  const edit = (part: Partial<RoleDraft>): void => {
    setDraft({ ...draft, ...part });
    model.clearProblem(key);
  };
  const isReady = canSubmit(draft, role);
  const submit = (): void => { if (isReady && !isBusy) void model.save(roleSave(draft, role), key).then((isSaved) => { if (isSaved) onFinish(); }); };
  return (
    <div class={`hp-role-editor ${role ? "hp-role-open" : "hp-role-new"}`}>
      {!role && <h3>{t("hub.subagents.add.title")}</h3>}
      {!role?.builtin && (
        <>
          <LabeledField title={t("hub.subagents.field.name")} hint={t("hub.subagents.field.name.hint")} {...at("name")}><HubTextField label={t("hub.subagents.field.name")} value={draft.name} placeholder={t("hub.subagents.field.name.placeholder")} isMonospaced isInvalid={problem?.field === "name"} onInput={(name) => edit({ name })} /></LabeledField>
          <LabeledField title={t("hub.subagents.field.description")} hint={t("hub.subagents.field.description.hint")} {...at("description")}><HubTextField label={t("hub.subagents.field.description")} value={draft.description} placeholder={t("hub.subagents.field.description.placeholder")} isInvalid={problem?.field === "description"} onInput={(description) => edit({ description })} /></LabeledField>
        </>
      )}
      {!role && <LabeledField title={t("hub.subagents.field.tier")}><HubSegments size="large" label={t("hub.subagents.field.tier")} options={tierOptions()} value={draft.tier} onChange={(tier) => edit({ tier })} /></LabeledField>}
      <LabeledField title={t("hub.subagents.field.prompt")} {...at("prompt")}><HubTextArea label={t("hub.subagents.field.prompt")} value={draft.prompt} placeholder={t("hub.subagents.field.prompt.placeholder")} isInvalid={problem?.field === "prompt"} heights={[(role ? PROMPT_HEIGHT.open : PROMPT_HEIGHT.new) * fontScale, PROMPT_HEIGHT.most * fontScale]} onInput={(prompt) => edit({ prompt })} /></LabeledField>
      {problem?.field === "general" && <HubInlineStatus tone="error" message={problem.message} />}
      {role && isDeleting ? (
        <InlineQuestion title={t("hub.subagents.delete.title", role.name)} detail={deleteDetail(role)}>
          <HubButton title={t("common.cancel")} role="secondary" isEnabled={!isBusy} onPress={() => setDeleting(false)} />
          <HubButton title={t("hub.subagents.delete.confirm")} role="danger" isBusy={isBusy} onPress={() => void model.remove(role).then((isGone) => (isGone ? onFinish() : setDeleting(false)))} />
        </InlineQuestion>
      ) : (
        <div class="hp-dialog-buttons">
          {role?.builtin && role.modified && <ToneLink title={t("hub.subagents.edit.restore")} tone="action" isEnabled={!isBusy} onPress={() => void model.restore(role.name).then((isBack) => { if (isBack) onFinish(); })} />}
          {role && (role.builtin ? <ToneLink title={t("hub.subagents.edit.delete")} tone="danger" isEnabled={!isBusy} onPress={() => setDeleting(true)} /> : <HubButton title={t("hub.subagents.edit.delete")} role="danger" isEnabled={!isBusy} onPress={() => setDeleting(true)} />)}
          <span class="hp-space" />
          <HubButton title={t("common.cancel")} role="secondary" isEnabled={!isBusy} onPress={onFinish} />
          <HubButton title={role ? t("hub.subagents.edit.save") : t("hub.subagents.add.confirm")} isBusy={isBusy} isEnabled={isReady} onPress={submit} />
        </div>
      )}
    </div>
  );
}

function RoleRow({ role, model, isOpen, onToggle, onFinish }: { role: SubagentRole; model: SubagentsModel; isOpen: boolean; onToggle: () => void; onFinish: () => void }): JSX.Element {
  const { busy, problems } = model.view.value;
  const { name, builtin, modified, tier } = role;
  const problem = problems[name];
  return (
    <div class="hp-role" data-role={name}>
      <div class="hp-role-row">
        <button type="button" class="hp-role-title hb-focus" aria-expanded={isOpen} onClick={onToggle}>
          <span class="hp-chevron"><Icon name={isOpen ? "chevron.down" : "chevron.right"} size={12} /></span>
          <span><span class="hp-role-name"><strong>{name}</strong>{!builtin ? <small>{t("hub.subagents.role.badge.custom")}</small> : modified && <small class="hb-tone-action">{t("hub.subagents.role.badge.modified")}</small>}</span><span class="hp-role-summary">{roleSummary(role)}</span></span>
        </button>
        <HubSegments size="large" label={t("hub.subagents.role.tier.label", name)} options={tierOptions()} value={tier} isEnabled={!busy.includes(name)} onChange={(next) => void model.save({ ...roleSave(role, role), tier: next }, name)} />
      </div>
      {problem && !isOpen && <HubInlineStatus tone="error" message={problem.message} />}
      {isOpen && <RoleEditor role={role} model={model} onFinish={onFinish} />}
    </div>
  );
}

export function RolesDialog({ model, onOpenModels, onClose }: { model: SubagentsModel; onOpenModels: () => void; onClose: () => void }): JSX.Element {
  /** A role's name, or `NEW_ROLE`: one is open at a time. */
  const [open, setOpen] = useState<string>();
  const { state, busy, problems } = model.view.value;
  const { roles = [], deletedBuiltins = [] } = state ?? {};
  const close = (): void => setOpen(undefined);
  return (
    <div class="hp-dialog hp-dialog-spaced">
      <HubModalHeader title={t("hub.subagents.dialog.title")} meta={t("hub.subagents.dialog.meta")} onClose={onClose} />
      <div class="hb-card hp-roles">
        {roles.map((role) => <RoleRow key={role.name} role={role} model={model} isOpen={open === role.name} onToggle={() => setOpen(open === role.name ? undefined : role.name)} onFinish={close} />)}
        {open === NEW_ROLE && <RoleEditor model={model} onFinish={close} />}
      </div>
      {open !== NEW_ROLE && <div><HubButton title={t("hub.subagents.add.button")} icon="plus" role="secondary" onPress={() => setOpen(NEW_ROLE)} /></div>}
      {deletedBuiltins.length > 0 && (
        <div class="hb-card hp-roles hp-roles-deleted">
          <h3>{t("hub.subagents.deleted.title")}<span>{countText(deletedBuiltins.length)}</span></h3>
          {deletedBuiltins.map((role) => (
            <div key={role.name} class="hp-role" data-deleted={role.name}>
              <div class="hp-role-row"><div class="hp-role-title"><span><strong>{role.name}</strong><span class="hp-role-summary">{deletedSummary(role)}</span></span></div><HubButton title={t("hub.subagents.deleted.restore")} label={t("hub.connectors.action.accessibility", role.name, t("hub.subagents.deleted.restore"))} icon="arrow.uturn.backward" role="secondary" isBusy={busy.includes(role.name)} onPress={() => void model.restore(role.name)} /></div>
              {problems[role.name] && <HubInlineStatus tone="error" message={problems[role.name]!.message} />}
            </div>
          ))}
        </div>
      )}
      <footer class="hp-roles-foot"><p>{t("hub.subagents.footer.models")}</p><SmallLink title={t("hub.subagents.footer.openModels")} onPress={onOpenModels} /></footer>
    </div>
  );
}
