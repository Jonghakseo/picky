/** Automatic cleanup: the switch, one line about the latest, and the rules (`PickyHubMemoryDreamingCard`). */
import type { ComponentChildren, JSX } from "preact";
import { Icon, type SymbolName } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, HubTextLink, Spinner } from "../../components/buttons";
import { HubSettingsRow, type TextTone } from "../../components/cards";
import { classes } from "../../components/environment";
import { HubInlineStatus } from "../../components/states";
import { HubSwitch } from "../../components/toggles";
import { cleanupLine, rulesLine, showsLine, type AppliedBatch, type CleanupAction, type CleanupProposal, type CleanupState } from "../model/cleanup";
import { isLocked } from "../model/presentation";
import type { MemoryModel } from "../model/store";

export interface CleanupCardProps {
  model: MemoryModel;
  onReview: (proposal: CleanupProposal) => void;
  onShowApplied: (batch: AppliedBatch) => void;
  onShowRules: () => void;
}

interface LineProps {
  icon?: SymbolName;
  tone: TextTone;
  kind: string;
  text: string;
  detail?: string;
  links?: { title: string; onPress: () => void }[];
  children: ComponentChildren;
}
/** The links are about the batch, so they stand after the line that names it: the detail when there is one. */
function Line({ icon, tone, kind, text, detail, links = [], children }: LineProps): JSX.Element {
  const linkButtons = links.map(({ title, onPress }) => <HubTextLink key={title} title={title} onPress={onPress} />);
  return (
    <div class={classes("hmem-line", `hmem-line-${kind}`)}>
      {icon ? <Icon name={icon} size={15} class={`hb-tone-${tone}`} /> : <Spinner size={16} />}
      <div class="hmem-line-text"><div><span class="hb-selectable" role="status">{text}</span>{detail === undefined && linkButtons}</div>{detail !== undefined && <div><small>{detail}</small>{linkButtons}</div>}</div>
      {children}
    </div>
  );
}

function StatusLine({ state, model, onReview, onShowApplied }: { state: CleanupState } & Omit<CleanupCardProps, "onShowRules">): JSX.Element {
  const { isSending } = model.state.value;
  const line = cleanupLine(state);
  const { undo, proposal } = state;
  const button: Record<CleanupAction, () => JSX.Element> = {
    run: () => <HubButton title={t("hub.memory.dreaming.runNow")} role="secondary" isBusy={isSending} onPress={() => void model.runCleanup()} />,
    stop: () => <HubButton title={t("hub.memory.dreaming.stop")} role="secondary" onPress={() => void model.stopCleanup()} />,
    review: () => <HubButton title={t("hub.memory.dreaming.review")} onPress={() => onReview(proposal!)} />,
    retry: () => <HubButton title={t("hub.memory.dreaming.retry")} role="secondary" isBusy={isSending} onPress={() => void model.runCleanup()} />,
  };
  const links = line.offersUndo && undo ? [...(undo.changes?.length ? [{ title: t("hub.memory.dreaming.showApplied"), onPress: () => onShowApplied(undo) }] : []), { title: t("hub.memory.dreaming.undo"), onPress: () => void model.undo(undo) }] : [];
  return <Line kind={line.kind} icon={line.icon} tone={line.tone} text={line.text} detail={line.detail} links={links}>{button[line.action]()}</Line>;
}

export function CleanupCard({ model, onReview, onShowApplied, onShowRules }: CleanupCardProps): JSX.Element {
  const { cleanup, isSending, cleanupNotice, snapshot } = model.state.value;
  const rules = cleanup && rulesLine(cleanup, snapshot?.entries.filter(isLocked).length ?? 0);
  return (
    <section class="hb-card hb-settings-card hmem-cleanup">
      <HubSettingsRow title={t("hub.memory.dreaming.title")} detail={t("hub.memory.dreaming.detail")} controlWidth={60}><HubSwitch label={t("hub.memory.dreaming.title")} isOn={cleanup?.enabled ?? false} isEnabled={cleanup !== undefined && !isSending} onChange={(isOn) => void model.setCleanup(isOn)} /></HubSettingsRow>
      {cleanup && showsLine(cleanup) && <StatusLine state={cleanup} model={model} onReview={onReview} onShowApplied={onShowApplied} />}
      {rules && <Line kind="rules" icon="list.bullet.clipboard" tone="tertiary" text={rules.text} detail={rules.detail}><HubButton title={rules.hasRules ? t("hub.memory.dreaming.rules.view") : t("hub.memory.dreaming.rules.write")} role="secondary" onPress={onShowRules} /></Line>}
      {cleanupNotice && <div class="hmem-notice"><HubInlineStatus tone={cleanupNotice.isError ? "error" : "success"} message={cleanupNotice.text} /></div>}
      <p class="hmem-note hb-selectable">{t("hub.memory.dreaming.note")}</p>
    </section>
  );
}
