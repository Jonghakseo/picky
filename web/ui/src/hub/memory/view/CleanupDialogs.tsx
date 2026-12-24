/** The review of a cleanup's suggestions, what the last batch changed, and the rules (`PickyHubMemoryDreamingReviewDialog`, ...). */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { t } from "../../../i18n";
import { HubButton, HubTextLink } from "../../components/buttons";
import { HubModalHeader } from "../../components/modal";
import { HubInlineStatus } from "../../components/states";
import { ToneLink } from "../../plugins/shared/parts";
import { momentText } from "../../plugins/shared/text";
import { batchText, canSaveRule, isApplicable, isRuleTooLong, ruleMeta, type AppliedBatch, type CleanupChange, type CleanupProposal, type CleanupRule } from "../model/cleanup";
import { projectName } from "../model/presentation";
import type { MemoryModel } from "../model/store";
import { ChangeRow, ReviewBox, type ChangeReview } from "./ChangeRow";
import { RuleField, TooLong } from "./parts";

interface DialogProps {
  model: MemoryModel;
  onClose: () => void;
}
const toggled = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => { const next = new Set(set); if (!next.delete(id)) next.add(id); return next; };
const Refusal = ({ model }: { model: MemoryModel }): JSX.Element | null => { const { cleanupNotice } = model.state.value; return cleanupNotice?.isError ? <HubInlineStatus tone="error" message={cleanupNotice.text} /> : null; };

export function ReviewDialog({ model, proposal, onClose }: DialogProps & { proposal: CleanupProposal }): JSX.Element {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(proposal.changes.filter(isApplicable).map(({ id }) => id)));
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(proposal.changes.slice(0, 1).map(({ id }) => id)));
  const [feedback, setFeedback] = useState<{ change: string; text: string }>();
  const [rules, setRules] = useState<Record<string, CleanupRule>>({});
  const [busy, setBusy] = useState<string>();
  const [isWorking, setWorking] = useState(false);
  const { cleanup, snapshot } = model.state.value;
  // As the daemon has it now: a memory that was edited meanwhile shows here too.
  const changes = cleanup?.proposal?.id === proposal.id ? cleanup.proposal.changes : proposal.changes;
  const applicable = changes.filter(isApplicable).map(({ id }) => id);
  const selected = applicable.filter((id) => chosen.has(id));
  const isAll = applicable.length > 0 && selected.length === applicable.length;

  const during = async (id: string, work: () => Promise<void>): Promise<void> => {
    setBusy(id);
    await work();
    setBusy(undefined);
  };
  /** A rule at once, whatever becomes of the suggestion. It says the suggestion is wrong, so that is no longer checked. */
  const saveFeedback = ({ id, title }: CleanupChange): void => void during(id, async () => {
    const known = rules[id];
    const rule = known ? await model.updateRule(known, feedback!.text) : await model.addRule(feedback!.text, title);
    if (!rule) return;
    setRules({ ...rules, [id]: rule });
    if (!known) setChosen(new Set([...chosen].filter((other) => other !== id)));
    setFeedback(undefined);
  });
  const review = (change: CleanupChange): ChangeReview => {
    const { id } = change;
    return {
      isSelected: chosen.has(id) && isApplicable(change), isBusy: busy === id, saved: rules[id]?.text, ...(feedback?.change === id ? { typed: feedback.text } : {}),
      onSelect: () => setChosen(toggled(chosen, id)), onStartFeedback: () => setFeedback({ change: id, text: rules[id]?.text ?? "" }), onType: (text) => setFeedback({ change: id, text }), onCancelFeedback: () => setFeedback(undefined),
      onSaveFeedback: () => saveFeedback(change), onLock: (kind, isOn) => void during(id, () => model.lockChange(change, kind, isOn)),
    };
  };
  const finish = async (work: () => Promise<boolean>): Promise<void> => {
    setWorking(true);
    const isDone = await work();
    setWorking(false);
    if (isDone) onClose();
  };
  return (
    <div class="hp-form hp-form-spaced">
      <HubModalHeader title={t("hub.memory.dreaming.review.title")} meta={t("hub.memory.dreaming.review.meta", momentText(proposal.createdAt), proposal.sessionsReviewed, proposal.memoriesReviewed)} onClose={onClose} />
      <button type="button" role="checkbox" class="hmem-select-all hb-focus" aria-checked={isAll ? "true" : selected.length > 0 ? "mixed" : "false"} disabled={applicable.length === 0} onClick={() => setChosen(new Set(isAll ? [] : applicable))}><ReviewBox state={isAll ? "on" : selected.length > 0 ? "mixed" : "off"} /><span>{t("hub.memory.dreaming.review.selectAll")}</span><small>{selected.length}/{applicable.length}</small></button>
      <div class="hb-card hmem-changes">{changes.map((change) => <ChangeRow key={change.id} change={change} review={review(change)} isOpen={open.has(change.id) || feedback?.change === change.id} projectName={(id) => projectName(snapshot?.projects ?? [], id)} onToggle={() => setOpen(toggled(open, change.id))} />)}</div>
      <p class="hp-small hb-tone-tertiary">{t("hub.memory.dreaming.review.backupNote")}</p>
      <Refusal model={model} />
      <div class="hp-dialog-buttons">
        <HubButton title={t("hub.memory.dreaming.review.discard")} role="danger" isEnabled={!isWorking} onPress={() => void finish(() => model.discard(proposal))} /><span class="hp-space" />
        <HubButton title={t("hub.memory.dreaming.review.later")} role="secondary" isEnabled={!isWorking} onPress={onClose} />
        <HubButton title={t("hub.memory.dreaming.review.apply", selected.length)} isBusy={isWorking} isEnabled={selected.length > 0} onPress={() => void finish(() => model.apply(proposal, selected))} />
      </div>
    </div>
  );
}

/** Only read; undoing closes it, because the batch is history then. */
export function AppliedDialog({ model, batch, onClose }: DialogProps & { batch: AppliedBatch }): JSX.Element {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [isWorking, setWorking] = useState(false);
  const { cleanup, snapshot } = model.state.value;
  const changes = batch.changes ?? [];
  const undo = async (): Promise<void> => {
    setWorking(true);
    await model.undo(batch);
    setWorking(false);
    if (model.state.peek().cleanup?.undo?.backupId !== batch.backupId) onClose();
  };
  return (
    <div class="hp-form hp-form-spaced">
      <HubModalHeader title={t("hub.memory.dreaming.applied.title")} meta={batchText(batch)} onClose={onClose} />
      <div class="hb-card hmem-changes">{changes.map((change) => <ChangeRow key={change.id} change={change} isOpen={changes.length === 1 || open.has(change.id)} projectName={(id) => projectName(snapshot?.projects ?? [], id)} onToggle={() => setOpen(toggled(open, change.id))} />)}</div>
      <Refusal model={model} />
      <div class="hp-dialog-buttons">{cleanup?.undo?.backupId === batch.backupId && <HubButton title={t("hub.memory.dreaming.undo")} role="secondary" isBusy={isWorking} onPress={() => void undo()} />}<span class="hp-space" /><HubButton title={t("common.close")} onPress={onClose} /></div>
    </div>
  );
}

export function RulesDialog({ model, onClose }: DialogProps): JSX.Element {
  const [added, setAdded] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string }>();
  const [removing, setRemoving] = useState<string>();
  const [isWorking, setWorking] = useState(false);
  const rules = model.state.value.cleanup?.rules ?? [];
  const during = async (work: () => Promise<void>): Promise<void> => {
    setWorking(true);
    await work();
    setWorking(false);
  };
  const canAdd = canSaveRule(added) && !isWorking;
  const add = (): void => { if (canAdd) void during(async () => { if (await model.addRule(added)) setAdded(""); }); };
  const canSave = editing !== undefined && canSaveRule(editing.text) && !isWorking;
  const save = (rule: CleanupRule): void => { if (canSave) void during(async () => { if (await model.updateRule(rule, editing.text)) setEditing(undefined); }); };
  return (
    <div class="hp-form hp-form-spaced">
      <HubModalHeader title={t("hub.memory.dreaming.rules.title")} meta={t("hub.memory.dreaming.rules.meta")} onClose={onClose} />
      <div class="hmem-rule-add"><RuleField value={added} placeholder={t("hub.memory.dreaming.rules.placeholder")} onInput={setAdded} onSubmit={add} /><HubButton title={t("hub.memory.dreaming.rules.add")} role="secondary" isBusy={isWorking && !editing && !removing} isEnabled={canAdd} onPress={add} /></div>
      {isRuleTooLong(added) && <TooLong />}
      {rules.length === 0 ? <p class="hb-card hmem-no-rules">{t("hub.memory.dreaming.rules.empty")}</p> : (
        <div class="hb-card hmem-rules">
          {rules.map((rule) => (editing?.id === rule.id ? (
            <div key={rule.id} class="hmem-rule hmem-rule-edited">
              <RuleField value={editing.text} placeholder={t("hub.memory.dreaming.rules.placeholder")} takesFocus onInput={(text) => setEditing({ id: rule.id, text })} onSubmit={() => save(rule)} />
              {isRuleTooLong(editing.text) && <TooLong />}
              <div class="hp-buttons hp-end"><HubButton title={t("common.cancel")} role="secondary" isEnabled={!isWorking} onPress={() => setEditing(undefined)} /><HubButton title={t("hub.memory.dreaming.rules.save")} isBusy={isWorking} isEnabled={canSave} onPress={() => save(rule)} /></div>
            </div>
          ) : (
            <div key={rule.id} class="hmem-rule" data-rule={rule.id}>
              <div><p class="hb-selectable">{rule.text}</p><small>{ruleMeta(rule)}</small></div>
              {removing === rule.id ? <><HubTextLink title={t("common.cancel")} isQuiet isEnabled={!isWorking} onPress={() => setRemoving(undefined)} /><ToneLink title={t("hub.memory.dreaming.rules.remove.confirm")} tone="danger" isEnabled={!isWorking} onPress={() => void during(async () => { await model.removeRule(rule); setRemoving(undefined); })} /></>
                : <><HubTextLink title={t("hub.memory.dreaming.rules.edit")} isQuiet isEnabled={!isWorking} onPress={() => { setEditing({ id: rule.id, text: rule.text }); setRemoving(undefined); }} /><ToneLink title={t("hub.memory.dreaming.rules.remove")} tone="danger" isEnabled={!isWorking} onPress={() => setRemoving(rule.id)} /></>}
            </div>
          )))}
        </div>
      )}
      <p class="hp-small hb-tone-tertiary">{t("hub.memory.dreaming.rules.note")}</p>
      <Refusal model={model} />
      <div class="hp-buttons hp-end"><HubButton title={t("common.close")} isDefault onPress={onClose} /></div>
    </div>
  );
}
