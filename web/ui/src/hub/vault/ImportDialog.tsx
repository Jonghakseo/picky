/**
 * Brings in the logins of an exported CSV file (`PickyHubVaultImportDialog`, `PickyHubVaultImportReview`). The Host reads the
 * file and holds the plan, which has passwords in it; the page shows counts and names. The Mac also reads Chrome itself, with a key
 * from its Keychain; elsewhere Chrome does not give that key away.
 */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../icon/Icon";
import { t } from "../../i18n";
import { HubButton, Spinner } from "../components/buttons";
import { HubDropArea } from "../components/drop";
import { HubMenuPicker } from "../components/menus";
import { HubDialogBody, HubModalHeader } from "../components/modal";
import { HubInlineStatus } from "../components/states";
import { HubCheckbox } from "../components/toggles";
import { approvalOptions, DEFAULT_APPROVAL, newItemApproval, subjectOptions, type ApprovalChoice, type Subject } from "./choices";
import { SummaryBox, SummaryRow, VaultField } from "./parts";
import type { ImportOutcome, ImportReview, ImportState, VaultActions, VaultSource } from "./types";
import { importedTitle, importTitle, skipText } from "./words";

type Fold = "updates" | "skipped";

function Names({ rows, count }: { rows: readonly { title: string; detail: string }[]; count: number }): JSX.Element {
  return (
    <div class="vt-names" data-scrolls={count > 4 || undefined} tabIndex={count > 4 ? 0 : -1}>
      {rows.map(({ title, detail }, index) => <div key={index}><span class="hb-cut" title={title}>{title}</span><span class="hb-cut">{detail}</span></div>)}
      {count > rows.length && <p>{t("vault.import.review.more", count - rows.length)}</p>}
    </div>
  );
}

function Review({ review, actions, onCancel }: { review: ImportReview; actions: VaultActions["imports"]; onCancel: () => void }): JSX.Element {
  // Not kept for the next file: this component goes with its review.
  const [{ subject, approval }, setSettings] = useState<{ subject: Subject; approval: ApprovalChoice }>({ subject: "both", approval: DEFAULT_APPROVAL });
  const [trashesFile, setTrashesFile] = useState(true);
  // One at a time: two lists would push the buttons out of sight.
  const [open, setOpen] = useState<Fold>();
  const { fileName, read, added, unchanged, updates, skipped } = review;
  const isEmpty = added === 0 && updates.count === 0;
  const line = (host: string, username: string): string => [host, username].filter(Boolean).join(" \u00b7 ");
  const count = (title: string, number: number, fold?: Fold): JSX.Element | false => number > 0 && (
    <div class="vt-count">
      <span>{title}</span><span>{t("vault.import.review.count", number)}</span>
      {fold ? <button type="button" class="hb-focus" aria-label={title} aria-expanded={open === fold} onClick={() => setOpen(open === fold ? undefined : fold)}><Icon name={open === fold ? "chevron.up" : "chevron.down"} size={12} /></button> : <i />}
    </div>
  );
  return (
    <>
      <SummaryBox>
        <SummaryRow label={t("vault.import.review.file")} value={fileName} />
        <SummaryRow label={t("vault.import.review.read")} value={t("vault.import.review.count", read)} isCode={false} />
        {count(t("vault.import.review.new"), added)}
        {count(t("vault.import.review.updates"), updates.count, "updates")}
        {open === "updates" && <Names count={updates.count} rows={updates.logins.map(({ name, host, username }) => ({ title: name, detail: line(host, username) }))} />}
        {count(t("vault.import.review.unchanged"), unchanged)}
        {count(t("vault.import.review.skipped"), skipped.count, "skipped")}
        {open === "skipped" && <Names count={skipped.count} rows={skipped.logins.map(({ site, username, reason }) => ({ title: line(site, username), detail: skipText(reason) }))} />}
      </SummaryBox>
      {isEmpty ? <p class="vt-body">{t("vault.import.review.nothing")}</p> : <div class="vt-notes">{added > 0 && <p class="vt-body">{t("vault.import.review.off")}</p>}{updates.count > 0 && <p class="vt-body">{t("vault.import.review.updatesNote")}</p>}</div>}
      {added > 0 && (
        <VaultField title={t("vault.import.review.settings")} hint={t("vault.import.review.settings.hint")}>
          <div class="vt-menus">
            <HubMenuPicker isFitted label={t("vault.subject.label")} options={subjectOptions()} value={subject} onChange={(next) => setSettings({ subject: next, approval })} />
            <HubMenuPicker isFitted label={t("vault.approval.label")} options={approvalOptions()} value={approval} onChange={(next) => setSettings({ subject, approval: next })} />
          </div>
        </VaultField>
      )}
      <HubCheckbox label={t("vault.import.review.trash")} isOn={trashesFile} onChange={setTrashesFile}><span class="vt-trash"><strong>{t("vault.import.review.trash")}</strong><span>{t("vault.import.review.trash.hint")}</span></span></HubCheckbox>
      <footer class="vt-buttons">
        <HubButton title={t("common.cancel")} role="secondary" onPress={onCancel} />
        <HubButton title={importTitle(review)} isEnabled={!isEmpty} onPress={() => actions.start({ settings: { subject, ...newItemApproval(approval) }, trashesFile })} />
      </footer>
    </>
  );
}

function Result({ outcome, isFileTrashed, onClose }: { outcome: ImportOutcome; isFileTrashed: boolean | undefined; onClose: () => void }): JSX.Element {
  const { created, updated, failed } = outcome;
  const isDone = created + updated > 0;
  return (
    <>
      <div class="vt-result" role="status">
        <Icon name={isDone ? "checkmark.circle.fill" : "exclamationmark.circle.fill"} size={16} class={isDone ? "hb-tone-success" : "hb-tone-warning"} />
        <div>
          <strong>{importedTitle(outcome)}</strong>
          {created > 0 && <p>{t("vault.import.done.off")}</p>}
          {created > 0 && updated > 0 && <p>{t("vault.import.done.updated", updated)}</p>}
          {failed > 0 && <p>{t("vault.import.done.failed", failed)}</p>}
          {isFileTrashed !== undefined && <p>{isFileTrashed ? t("vault.import.done.trashed") : t("vault.import.done.trashFailed")}</p>}
        </div>
      </div>
      <footer class="vt-buttons"><HubButton title={t("vault.import.done.button")} onPress={onClose} /></footer>
    </>
  );
}

export function ImportDialog({ current, actions, onImported, onClose }: { current: () => ImportState; actions: VaultActions["imports"]; onImported: (outcome: ImportOutcome, source: VaultSource) => void; onClose: () => void }): JSX.Element {
  const state = current();
  const imported = useRef(onImported);
  imported.current = onImported;
  useEffect(() => { if (state.kind === "done") imported.current(state.outcome, state.source); }, [state.kind]);
  const cancel = <HubButton title={t("common.cancel")} role="secondary" onPress={onClose} />;
  const body = (): JSX.Element => {
    switch (state.kind) {
      case "choose": return (
        <>
          <p class="vt-body">{t("vault.import.file.guide")}</p>
          <HubDropArea icon="doc.badge.arrow.up" title={t("vault.import.file.drop.title")} detail={t("vault.import.file.drop.detail")} onFile={(file) => { if (file) actions.dropped(file); }}><HubButton title={t("vault.import.file.choose")} role="secondary" onPress={actions.chooseFile} /></HubDropArea>
          <footer class="vt-buttons">{cancel}</footer>
        </>
      );
      case "reading": return <><div class="vt-waiting" role="status"><Spinner />{t("vault.import.file.reading")}</div><footer class="vt-buttons">{cancel}</footer></>;
      case "unreadable": return (
        <>
          <div class="vt-notes"><HubInlineStatus tone="error" message={t("vault.import.failure.fileNotReadable")} /><p class="vt-body">{t("vault.import.failure.fileNotReadable.detail")}</p></div>
          <footer class="vt-buttons">{cancel}<HubButton title={t("vault.import.failure.anotherFile")} onPress={actions.reset} /></footer>
        </>
      );
      case "review": return <Review review={state.review} actions={actions} onCancel={onClose} />;
      case "writing": {
        const { done, total } = state;
        const text = t("vault.import.importing.count", done, total);
        return (
          <div class="vt-writing">
            <strong>{t("vault.import.importing.title")}</strong>
            <div class="vt-progress" role="progressbar" aria-label={t("vault.import.importing.title")} aria-valuemin={0} aria-valuemax={total} aria-valuenow={done} aria-valuetext={text}><i style={{ width: `${(done / Math.max(total, 1)) * 100}%` }} /></div>
            <p class="vt-hint">{text}</p><p class="vt-hint">{t("vault.import.importing.close")}</p>
          </div>
        );
      }
      case "done": return <Result outcome={state.outcome} isFileTrashed={state.isFileTrashed} onClose={onClose} />;
    }
  };
  return <HubDialogBody><HubModalHeader title={t("vault.import.title")} onClose={onClose} />{body()}</HubDialogBody>;
}
