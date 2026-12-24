/** One suggestion of a cleanup, or one change it made (`PickyHubMemoryDreamChangeRow`). */
import type { JSX } from "preact";
import { Icon } from "../../../icon/Icon";
import { t } from "../../../i18n";
import { HubButton, HubTextLink } from "../../components/buttons";
import { classes } from "../../components/environment";
import { DOT } from "../../plugins/shared/text";
import { canSaveRule, changeKind, changeReason, isRuleTooLong, kindTitle, lockToOffer, unusedFacts, type CleanupChange } from "../model/cleanup";
import { lockDetail, lockTitle, type LockKind, type MemoryDraft } from "../model/presentation";
import { RuleField, TierBadge } from "./parts";

/** What can be done with a suggestion under review. */
export interface ChangeReview {
  isSelected: boolean;
  isBusy: boolean;
  /** The text in the open field. */
  typed?: string;
  /** Saved as a rule from this dialog. */
  saved?: string;
  onSelect: () => void;
  onStartFeedback: () => void;
  onType: (text: string) => void;
  onCancelFeedback: () => void;
  onSaveFeedback: () => void;
  onLock: (kind: LockKind, isOn: boolean) => void;
}

/** A square that can also be half on. */
export function ReviewBox({ state }: { state: "on" | "off" | "mixed" }): JSX.Element {
  return <Icon name={state === "mixed" ? "minus.square.fill" : state === "on" ? "checkmark.square.fill" : "square"} size={18} class={state === "off" ? "hb-tone-tertiary" : "hb-tone-action"} />;
}

function MemoryBox({ memory, place, isAdded }: { memory: Pick<MemoryDraft, "title" | "content" | "tier">; place: string; isAdded: boolean }): JSX.Element {
  return (
    <div class={`hmem-memory ${isAdded ? "hmem-memory-added" : "hmem-memory-removed"}`}>
      <Icon name={isAdded ? "plus" : "minus"} size={12} label={isAdded ? t("hub.memory.dreaming.review.after") : t("hub.memory.dreaming.review.before")} />
      <div><div class="hmem-memory-title"><strong>{memory.title}</strong><TierBadge tier={memory.tier} /><small class="hb-cut">{place}</small></div><p class="hb-selectable">{memory.content}</p></div>
    </div>
  );
}

function FeedbackForm({ review }: { review: ChangeReview }): JSX.Element {
  const { typed = "", isBusy, onType, onCancelFeedback, onSaveFeedback } = review;
  const isReady = canSaveRule(typed) && !isBusy;
  return (
    <div class="hb-card hmem-feedback">
      <strong>{t("hub.memory.dreaming.review.feedback.prompt")}</strong>
      <RuleField value={typed} placeholder={t("hub.memory.dreaming.review.feedback.placeholder")} takesFocus onInput={onType} onSubmit={() => { if (isReady) onSaveFeedback(); }} />
      <p class={`hp-small hb-tone-${isRuleTooLong(typed) ? "danger" : "tertiary"}`}>{isRuleTooLong(typed) ? t("hub.memory.dreaming.rules.tooLong") : t("hub.memory.dreaming.review.feedback.note")}</p>
      <div class="hp-buttons hp-end"><HubButton title={t("common.cancel")} role="secondary" isEnabled={!isBusy} onPress={onCancelFeedback} /><HubButton title={t("hub.memory.dreaming.review.feedback.save")} isBusy={isBusy} isEnabled={isReady} onPress={onSaveFeedback} /></div>
    </div>
  );
}

function Details({ change, review, projectName }: { change: CleanupChange; review?: ChangeReview; projectName: (id: string | null | undefined) => string }): JSX.Element {
  const { removes, adds, evidence, stale, locked } = change;
  const place = ({ scope, projectId, topic }: Pick<MemoryDraft, "scope" | "topic"> & { projectId?: string | null }): string => projectName(scope === "project" ? projectId : null) + DOT + topic;
  const lock = locked === undefined ? lockToOffer(change) : undefined;
  return (
    <div class="hmem-details">
      {/* The original of a masked secret is never sent. */}
      {removes.length > 0 && change.kind !== "redact" && <><h4>{adds.length === 0 ? t("hub.memory.dreaming.review.toDelete") : t("hub.memory.dreaming.review.before")}</h4>{removes.map((memory) => <MemoryBox key={memory.memoryId} memory={memory} place={place(memory)} isAdded={false} />)}</>}
      {adds.length > 0 && <><h4>{t("hub.memory.dreaming.review.after")}</h4>{adds.map((memory, index) => <MemoryBox key={index} memory={memory} place={place(memory)} isAdded />)}</>}
      {evidence !== "" && <p class="hmem-evidence hb-selectable"><Icon name="text.bubble" size={14} />{t("hub.memory.dreaming.review.evidence", evidence)}</p>}
      {review && !stale && (
        <div class="hp-buttons">
          {review.saved === undefined && <HubButton title={t("hub.memory.dreaming.review.feedback")} icon="text.bubble" role="secondary" isEnabled={!review.isBusy} onPress={review.onStartFeedback} />}
          {lock && <span title={lockDetail(lock)}><HubButton title={t("hub.memory.dreaming.review.lock", lockTitle(lock))} icon="lock" role="secondary" isBusy={review.isBusy} onPress={() => review.onLock(lock, true)} /></span>}
        </div>
      )}
    </div>
  );
}

export function ChangeRow({ change, review, isOpen, projectName, onToggle }: { change: CleanupChange; /** Absent for a change that was made. */ review?: ChangeReview; isOpen: boolean; projectName: (id: string | null | undefined) => string; onToggle: () => void }): JSX.Element {
  const { title, stale, locked } = change;
  const kind = changeKind(change);
  const facts = unusedFacts(change);
  const reason = changeReason(change);
  return (
    <div class={classes("hmem-change", isOpen && "hmem-change-open", stale && "hmem-change-stale")} data-change={change.id}>
      {review && (locked !== undefined ? <span class="hmem-change-lock"><Icon name="lock.fill" size={16} class="hb-tone-tertiary" /></span>
        : <button type="button" role="checkbox" class="hmem-check hb-focus" aria-checked={review.isSelected} aria-label={`${kindTitle(kind)}, ${title}`} disabled={stale} onClick={review.onSelect}><ReviewBox state={review.isSelected ? "on" : "off"} /></button>)}
      <div class="hmem-change-body">
        <button type="button" class="hmem-change-title hb-focus" aria-expanded={isOpen} aria-description={t("hub.memory.dreaming.review.expandHint")} onClick={onToggle}><span class={`hmem-kind hmem-kind-${kind}`}>{kindTitle(kind)}</span><strong>{title}</strong><Icon name={isOpen ? "chevron.down" : "chevron.right"} size={12} /></button>
        {stale ? <p class="hb-tone-warning">{t("hub.memory.dreaming.review.stale")}</p> : reason !== "" && <p>{reason}</p>}
        {facts && <p class="hp-small hb-tone-tertiary">{facts}</p>}
        {review && !stale && locked !== undefined && <div class="hmem-outcome"><span>{t("hub.memory.dreaming.review.locked", lockTitle(locked))}</span><HubTextLink title={t("hub.memory.dreaming.review.unlock")} isEnabled={!review.isBusy} onPress={() => review.onLock(locked, false)} /></div>}
        {review && !stale && review.saved !== undefined && review.typed === undefined && <div class="hmem-outcome"><Icon name="checkmark.circle.fill" size={13} class="hb-tone-success" /><span>{t("hub.memory.dreaming.review.feedbackSaved")}</span><HubTextLink title={t("hub.memory.dreaming.rules.edit")} isEnabled={!review.isBusy} onPress={review.onStartFeedback} /><q class="hb-selectable">{review.saved}</q></div>}
        {isOpen && (review?.typed !== undefined ? <FeedbackForm review={review} /> : <Details change={change} review={review} projectName={projectName} />)}
      </div>
    </div>
  );
}
