/** One change for every item in the list (`PickyHubVaultBulkDialog`), and the question before a group's items go (`PickyHubVaultGroupRemoveDialog`). */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { t } from "../../i18n";
import { HubButton } from "../components/buttons";
import { HubMenuPicker } from "../components/menus";
import { HubSegments } from "../components/toggles";
import { HubConfirmDialog, HubDialogBody, HubModalHeader } from "../components/modal";
import { HubInlineStatus } from "../components/states";
import { plural } from "../components/counted";
import { bulkPatch, hasOtp, targetText, turnOnWarning, type BulkChange, type BulkTarget } from "./bulk";
import { approvalOptions, subjectOptions, type ApprovalChoice, type Subject } from "./choices";
import { VaultField } from "./parts";
import type { BatchOutcome, VaultActions, VaultItem, VaultSource } from "./types";

const KEEP = "keep";
/** `onRunning` holds the dialog open: under it, a group's removal would read a list this change has not reached. */
export function BulkDialog({ target, actions, onRunning, onCancel, onFinished }: { target: BulkTarget; actions: VaultActions; onRunning: (isRunning: boolean) => void; onCancel: () => void; onFinished: (outcome: BatchOutcome) => void }): JSX.Element {
  const [{ enabled, subject, approval }, setChange] = useState<{ enabled: "keep" | "on" | "off"; subject: "keep" | Subject; approval: "keep" | ApprovalChoice }>({ enabled: KEEP, subject: KEEP, approval: KEEP });
  const [isRunning, setRunning] = useState(false);
  const change: BulkChange = { ...(enabled === KEEP ? {} : { enabled: enabled === "on" }), ...(subject === KEEP ? {} : { subject }), ...(approval === KEEP ? {} : { approval }) };
  const chosen = { enabled, subject, approval };
  const warning = turnOnWarning(change, target);
  const keep = { value: KEEP, title: t("vault.bulk.keep") } as const;
  const run = async (): Promise<void> => {
    setRunning(true);
    onRunning(true);
    const outcome = await actions.updateMany(target.items.map(({ id }) => id), bulkPatch(change));
    onRunning(false);
    onFinished(outcome);
  };
  return (
    <HubDialogBody>
      <HubModalHeader title={t("vault.bulk")} {...(isRunning ? {} : { onClose: onCancel })} />
      <div class="vt-lead"><p>{targetText(target)}</p><p class="vt-hint">{t("vault.bulk.target.hint")}</p></div>
      <hr class="vt-line" />
      <VaultField title={t("vault.row.enabled")}><HubSegments size="large" label={t("vault.row.enabled")} options={[keep, { value: "on", title: t("vault.bulk.enabled.on") }, { value: "off", title: t("vault.bulk.enabled.off") }]} value={enabled} onChange={(next) => setChange({ ...chosen, enabled: next })} /></VaultField>
      <VaultField title={t("vault.subject.label")}><HubMenuPicker<"keep" | Subject> isFitted label={t("vault.subject.label")} options={[keep, ...subjectOptions()]} value={subject} onChange={(next) => setChange({ ...chosen, subject: next })} /></VaultField>
      <VaultField title={t("vault.approval.label")} hint={approval !== KEEP && hasOtp(target) ? t("vault.bulk.approval.otpNote") : undefined}><HubMenuPicker<"keep" | ApprovalChoice> isFitted label={t("vault.approval.label")} options={[keep, ...approvalOptions()]} value={approval} onChange={(next) => setChange({ ...chosen, approval: next })} /></VaultField>
      {warning && <HubInlineStatus tone="warning" message={warning} />}
      <footer class="vt-buttons">
        <HubButton title={t("common.cancel")} role="secondary" isEnabled={!isRunning} onPress={onCancel} />
        <HubButton title={t("vault.bulk.confirm", target.items.length)} isBusy={isRunning} isEnabled={Object.keys(change).length > 0} onPress={() => void run()} />
      </footer>
    </HubDialogBody>
  );
}

/** The count follows the list until the removal begins; what goes is decided then, so an item switched on meanwhile stays. */
export function RemoveGroupDialog({ source, items, onCancel, onConfirm }: { source: VaultSource; items: () => readonly VaultItem[]; onCancel: () => void; onConfirm: () => void }): JSX.Element {
  const [running, setRunning] = useState<number>();
  const count = running ?? items().length;
  return (
    <HubConfirmDialog
      title={plural(count, "vault.group.remove.confirm.title.one", "vault.group.remove.confirm.title.other")} message={source.kind === "file" ? t("vault.group.remove.confirm.message.file") : t("vault.group.remove.confirm.message.chrome")}
      confirmTitle={t("vault.group.remove.confirm.action", count)} isBusy={running !== undefined} onCancel={onCancel}
      onConfirm={() => {
        setRunning(count);
        onConfirm();
      }}
    />
  );
}
