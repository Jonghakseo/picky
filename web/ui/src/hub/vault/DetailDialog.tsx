/**
 * One item opened (`PickyHubVaultDetailDialog`). Who may use it and how changes at once, as in the list; the value and the settings
 * have a Save of their own. The value is here only while the user has it showing.
 */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { t } from "../../i18n";
import { HubButton, HubGlyphButton, HubTextLink, Spinner } from "../components/buttons";
import { HubHiddenField } from "../components/fields";
import { HubMenuPicker } from "../components/menus";
import { HubDialogBody, HubModalHeader } from "../components/modal";
import { HubInlineStatus } from "../components/states";
import { HubRadio, HubRadioGroup, HubSegments, HubSwitch } from "../components/toggles";
import { problemOf, type FormProblem } from "./AddDialog";
import type { VaultChanges } from "./changes";
import { approvalOf, approvalOptions, approvalPatch, isAsk, isNotify, notifyOptions, silenceOptions, subjectOptions, type ApprovalChoice } from "./choices";
import { editPatch, FormIssue, formOf } from "./form";
import { NameField, NoteField, TargetFields } from "./FormFields";
import { attachText, destinationText, requestsText } from "./list";
import { CodeRow, OtpDialog } from "./OtpDialog";
import { Badge, SummaryBox, SummaryRow } from "./parts";
import type { FailureCode, OtpKey, VaultActions, VaultData, VaultItem, VaultItemPatch, VaultUse } from "./types";
import { failureText, grantText, logRow, logTime } from "./words";

const [RECENT_USES, MOST_USES] = [5, 50];
const DOTS = "\u2022".repeat(24);

type Notice = { tone: "error" | "success"; text: string };
interface DetailProps {
  item: VaultItem;
  data: VaultData;
  actions: VaultActions;
  changes: VaultChanges;
  now: () => number;
  onClose: () => void;
}
type Say = (notice: Notice | undefined) => void;

// MARK: The value and the OTP

function ValueRow({ item, isMissing, actions: { value }, onSay }: { item: VaultItem; isMissing: boolean; actions: VaultActions; onSay: Say }): JSX.Element {
  const [draft, setDraft] = useState<string>();
  // It goes with this row: when the dialog closes, or shows its other sides.
  const [shown, setShown] = useState<string>();
  const isLogin = item.kind === "login";
  const label = isLogin ? t("vault.detail.password") : t("vault.detail.token");
  const run = (action: Promise<FailureCode | undefined>, done?: string): void => {
    onSay(undefined);
    void action.then((failure) => { if (failure || done) onSay(failure ? { tone: "error", text: failureText(failure) } : { tone: "success", text: done! }); });
  };
  const toggle = async (): Promise<void> => {
    onSay(undefined);
    if (shown !== undefined) return setShown(undefined);
    const found = await value.show(item.id);
    if ("failure" in found) onSay({ tone: "error", text: failureText(found.failure) });
    else if (found.value === undefined) onSay({ tone: "error", text: failureText("noValue") });
    else setShown(found.value);
  };
  const open = (): void => {
    onSay(undefined);
    setShown(undefined);
    setDraft("");
  };
  const save = async (): Promise<void> => {
    const failure = await value.replace(item.id, draft!);
    if (failure) return onSay({ tone: "error", text: failureText(failure) });
    setDraft(undefined);
    onSay({ tone: "success", text: isMissing ? t("vault.detail.token.added") : t("vault.detail.token.replaced") });
  };
  if (draft !== undefined) return (
    <div class="vt-replace">
      <span class="vt-hint">{label}</span>
      <HubHiddenField label={isLogin ? t("vault.detail.password.new") : t("vault.detail.token.new")} value={draft} placeholder={isLogin ? t("vault.field.password.placeholder") : t("vault.field.token.placeholder")} onInput={setDraft} />
      <footer class="vt-buttons"><HubButton title={t("common.cancel")} role="secondary" onPress={() => setDraft(undefined)} /><HubButton title={t("vault.detail.token.save")} isEnabled={draft.trim() !== ""} onPress={() => void save()} /></footer>
    </div>
  );
  if (isMissing) return <Missing label={label} text={t("vault.detail.token.missing")} detail={t("vault.detail.token.missing.detail")} action={t("vault.detail.token.add")} onPress={open} />;
  return (
    <SummaryRow label={label} value={shown ?? DOTS}>
      <HubGlyphButton icon={shown === undefined ? "eye" : "eye.slash"} label={shown === undefined ? t("vault.detail.value.show") : t("vault.detail.value.hide")} onPress={() => void toggle()} />
      <HubGlyphButton icon="doc.on.doc" label={t("vault.detail.value.copy")} onPress={() => run(value.copy(item.id), t("vault.detail.value.copied"))} />
      <HubTextLink title={t("vault.detail.token.replace")} onPress={open} />
    </SummaryRow>
  );
}
const Missing = ({ label, text, detail, action, onPress }: { label: string; text: string; detail: string; action: string; onPress: () => void }): JSX.Element => <div class="vt-missing"><SummaryRow label={label} value={text} isCode={false} tone="warning"><HubTextLink title={action} onPress={onPress} /></SummaryRow><p class="vt-hint">{detail}</p></div>;

function OtpRow({ item, isMissing, otp, onAdd, onSay }: { item: Extract<VaultItem, { kind: "login" }>; isMissing: boolean; otp: VaultActions["otp"]; onAdd: () => void; onSay: Say }): JSX.Element {
  const [key, setKey] = useState<OtpKey>();
  const isHere = item.otp !== undefined && !isMissing;
  useEffect(() => {
    setKey(undefined);
    if (!isHere) return;
    let isCurrent = true;
    void otp.describe(item.id).then((found) => { if (isCurrent) setKey(found); });
    return () => { isCurrent = false; };
  }, [isHere, item.id]);
  const label = t("vault.detail.otp");
  if (!item.otp) return <SummaryRow label={label} value={t("vault.detail.otp.none")} isCode={false} tone="tertiary"><HubTextLink title={t("vault.detail.otp.add")} onPress={onAdd} /></SummaryRow>;
  if (isMissing) return <Missing label={label} text={t("vault.detail.otp.missing")} detail={t("vault.detail.otp.missing.detail")} action={t("vault.detail.otp.readd")} onPress={onAdd} />;
  const { copyCode } = otp;
  if (!key || !copyCode) return <SummaryRow label={label} value={"\u2022\u2022\u2022 \u2022\u2022\u2022"} tone="tertiary" />;
  return <CodeRow label={label} period={key.period} onCopy={() => void copyCode(item.id).then((failure) => onSay(failure ? { tone: "error", text: failureText(failure) } : { tone: "success", text: t("vault.detail.value.copied") }))} />;
}

// MARK: Who may use it

function AgentUse({ item, onChange }: { item: VaultItem; onChange: (patch: VaultItemPatch) => void }): JSX.Element {
  const approval = approvalOf(item);
  const choose = (choice: ApprovalChoice): void => onChange(approvalPatch(choice));
  const otp = item.kind === "login" ? item.otp : undefined;
  return (
    <section class="vt-use">
      <div class="vt-switch-row"><h3 class="vt-title">{t("vault.agentUse.title")}</h3><HubSwitch label={t("vault.agentUse.title")} size="small" isOn={item.enabled} onChange={(enabled) => onChange({ enabled })} /></div>
      {!item.enabled ? <p class="vt-hint">{t("vault.agentUse.off")}</p> : (
        <>
          <div class="vt-use-row"><span>{t("vault.subject.label")}</span><HubSegments size="large" label={t("vault.subject.label")} options={subjectOptions()} value={item.subject} onChange={(subject) => onChange({ subject })} /></div>
          <div class="vt-use-row vt-top">
            <span>{t("vault.approval.label")}</span>
            <HubRadioGroup label={t("vault.approval.label")} class="vt-radios">
              <HubRadio look="plain" title={t("vault.approval.direct")} detail={t("vault.approval.direct.detail")} isOn={approval === "direct"} onChoose={() => choose("direct")} />
              <HubRadio look="plain" title={t("vault.approval.notify.title")} detail={t("vault.approval.notify.detail")} isOn={isNotify(approval)} onChoose={() => choose(`notify:${item.notifySeconds}`)}>
                <HubMenuPicker isFitted label={t("vault.approval.notify.title")} options={notifyOptions(item.notifySeconds)} value={approval} onChange={choose} />
              </HubRadio>
              <HubRadio look="plain" title={t("vault.approval.ask")} detail={t("vault.approval.ask.detail")} isOn={isAsk(approval)} onChoose={() => choose("ask")}>
                {t("vault.approval.ask.noAnswer")}<HubMenuPicker isFitted label={t("vault.approval.ask.noAnswer")} options={silenceOptions(item.askTimeoutSeconds)} value={approval} onChange={choose} />
              </HubRadio>
            </HubRadioGroup>
          </div>
          {otp && <div class="vt-use-row"><span>{t("vault.otp.approval.label")}</span><HubMenuPicker isFitted label={t("vault.otp.approval.label")} options={approvalOptions(approvalOf(otp))} value={approvalOf(otp)} onChange={(choice) => onChange({ otp: approvalPatch(choice) })} /><span class="vt-hint">{t("vault.otp.approval.hint")}</span></div>}
        </>
      )}
    </section>
  );
}

// MARK: Uses

function Uses({ item, actions, now }: { item: VaultItem; actions: VaultActions; now: number }): JSX.Element {
  const [uses, setUses] = useState<readonly VaultUse[]>();
  const [hasFailed, setFailed] = useState(false);
  const [showsAll, setShowsAll] = useState(false);
  useEffect(() => {
    let isCurrent = true;
    void actions.listUses(item.id, MOST_USES).then((found) => {
      if (!isCurrent) return;
      if (found) setUses(found);
      setFailed(!found);
    });
    return () => { isCurrent = false; };
  }, [item.id, item.lastUsedAt]);
  return (
    <section class="vt-uses">
      <div class="vt-switch-row"><h3 class="vt-title">{t("vault.uses.title")}</h3>{uses && uses.length > RECENT_USES && <HubTextLink title={showsAll ? t("vault.uses.showRecent") : t("vault.uses.showAll")} onPress={() => setShowsAll(!showsAll)} />}</div>
      {!uses ? (hasFailed ? <p class="vt-hint">{t("vault.uses.failed")}</p> : <div class="vt-waiting vt-hint" role="status"><Spinner />{t("vault.uses.loading")}</div>) : uses.length === 0 ? <p class="vt-hint">{t("vault.uses.empty")}</p> : uses.slice(0, showsAll ? MOST_USES : RECENT_USES).map((use) => {
        const { who, what, result, tone } = logRow(use);
        return <div key={use.id} class="vt-log"><time>{logTime(Date.parse(use.at), now)}</time><div><strong class="hb-cut">{who}</strong><span class="hb-selectable">{what}</span></div><Badge text={result} tone={tone} /></div>;
      })}
    </section>
  );
}

// MARK: The item

/** A question in the footer's place: a second dialog would close this one. */
const Question = ({ title, message, action, isBusy, onCancel, onConfirm }: { title: string; message: string; action: string; isBusy: boolean; onCancel: () => void; onConfirm: () => void }): JSX.Element => (
  <div class="vt-question" role="group" aria-label={title}>
    <strong>{title}</strong><p>{message}</p>
    <footer class="vt-buttons"><HubButton title={t("common.cancel")} role="secondary" isEnabled={!isBusy} onPress={onCancel} /><HubButton title={action} role="danger" isBusy={isBusy} onPress={onConfirm} /></footer>
  </div>
);

function Overview({ item, data, actions, changes, now, notice, onSay, onEdit, onAddOtp, onClose }: DetailProps & { notice: Notice | undefined; onSay: Say; onEdit: (focus?: "note") => void; onAddOtp: () => void }): JSX.Element {
  const [asks, setAsks] = useState<"delete" | "removeOtp">();
  const [isBusy, setBusy] = useState(false);
  const report = (action: Promise<FailureCode | undefined>): void => {
    onSay(undefined);
    void action.then((failure) => { if (failure) onSay({ tone: "error", text: failureText(failure) }); });
  };
  const confirmed = async (action: Promise<FailureCode | undefined>, done: () => void): Promise<void> => {
    setBusy(true);
    const failure = await action;
    setBusy(false);
    setAsks(undefined);
    if (failure) onSay({ tone: "error", text: failureText(failure) });
    else done();
  };
  const ask = (what: typeof asks): void => {
    onSay(undefined);
    setAsks(what);
  };
  const grants = data.grants.filter(({ itemId }) => itemId === item.id);
  const value = <ValueRow item={item} isMissing={data.withoutValue.includes(item.id)} actions={actions} onSay={onSay} />;
  return (
    <>
      <HubModalHeader title={item.name} meta={item.kind === "login" ? t("vault.detail.meta.login") : t("vault.detail.meta")} onClose={onClose} />
      <div class="vt-lead">
        <SummaryBox>
          {item.kind === "login" ? (
            <>
              <SummaryRow label={t("vault.detail.sites")} value={item.target.hosts.join(", ")} />
              <SummaryRow label={t("vault.detail.username")} value={item.target.username || t("vault.detail.username.none")} isCode={item.target.username !== ""} />
              {value}
              <OtpRow item={item} isMissing={data.withoutOtp.includes(item.id)} otp={actions.otp} onAdd={onAddOtp} onSay={onSay} />
            </>
          ) : (
            <>
              {value}
              <SummaryRow label={t("vault.detail.hosts")} value={destinationText(item)} isCode={item.target.hosts.length > 0} />
              <SummaryRow label={t("vault.detail.attach")} value={attachText(item)} />
              <SummaryRow label={t("vault.detail.requests")} value={requestsText(item)} isCode={false} />
            </>
          )}
          {item.note ? <SummaryRow label={t("vault.detail.note")} value={item.note} isCode={false} /> : <SummaryRow label={t("vault.detail.note")} value={t("vault.detail.note.none")} isCode={false} tone="tertiary"><HubTextLink title={t("vault.detail.note.add")} onPress={() => onEdit("note")} /></SummaryRow>}
        </SummaryBox>
        {item.kind === "login" && <p class="vt-hint">{t("vault.detail.login.caption")}</p>}
      </div>
      <hr class="vt-line" />
      <AgentUse item={item} onChange={(patch) => report(changes.change(item.id, patch))} />
      {grants.length > 0 && (
        <>
          <hr class="vt-line" />
          <section class="vt-grants">
            <h3 class="vt-title">{t("vault.grants.title")}</h3>
            <p class="vt-hint">{t("vault.grants.detail")}</p>
            {grants.map((grant) => <div key={`${grant.sessionId}|${grant.secret}`} class="vt-switch-row"><strong class="hb-cut">{grantText(grant, item)}</strong><HubTextLink title={t("vault.grants.revoke")} onPress={() => report(actions.revokeGrant(grant))} /></div>)}
          </section>
        </>
      )}
      <hr class="vt-line" />
      <Uses item={item} actions={actions} now={now()} />
      {notice && <HubInlineStatus tone={notice.tone} message={notice.text} />}
      {asks === "removeOtp" ? <Question title={t("vault.otp.remove.confirm.title", item.name)} message={t("vault.otp.remove.confirm.message")} action={t("vault.otp.remove.confirm.action")} isBusy={isBusy} onCancel={() => setAsks(undefined)} onConfirm={() => void confirmed(actions.otp.remove(item.id), () => onSay({ tone: "success", text: t("vault.otp.removed") }))} />
        : asks === "delete" ? <Question title={t("vault.delete.confirm.title", item.name)} message={t("vault.delete.confirm.message")} action={t("vault.delete.confirm.action")} isBusy={isBusy} onCancel={() => setAsks(undefined)} onConfirm={() => void confirmed(actions.remove(item.id), onClose)} />
          : (
            <footer class="vt-buttons">
              <HubButton title={t("vault.delete.action")} role="danger" onPress={() => ask("delete")} />
              {item.kind === "login" && item.otp && <HubButton title={t("vault.otp.remove.action")} role="secondary" onPress={() => ask("removeOtp")} />}
              <i />
              <HubButton title={t("vault.detail.edit")} role="secondary" onPress={() => onEdit()} />
              <HubButton title={t("common.close")} role="secondary" onPress={onClose} />
            </footer>
          )}
    </>
  );
}

function EditForm({ item, changes, focus, onClose, onDone }: Pick<DetailProps, "item" | "changes" | "onClose"> & { focus: "note" | undefined; onDone: () => void }): JSX.Element {
  const [values, setValues] = useState(() => formOf(item));
  const [problem, setProblem] = useState<FormProblem>();
  const [isSaving, setSaving] = useState(false);
  const fields = { values, wrong: problem?.field, onChange: (part: Partial<typeof values>) => { setValues({ ...values, ...part }); setProblem(undefined); } };
  const save = async (): Promise<void> => {
    const patch = editPatch(values, item);
    if (patch instanceof FormIssue) return setProblem({ text: patch.message, field: patch.field });
    if (Object.keys(patch).length === 0) return onDone();
    setSaving(true);
    const failure = await changes.change(item.id, patch);
    setSaving(false);
    if (failure) setProblem(problemOf(failure));
    else onDone();
  };
  return (
    <>
      <HubModalHeader title={t("vault.edit.title")} meta={item.name} onClose={onClose} />
      <NameField {...fields} />
      <TargetFields {...fields} />
      <NoteField {...fields} isFocused={focus === "note"} />
      {problem && <HubInlineStatus tone="error" message={problem.text} />}
      <footer class="vt-buttons"><HubButton title={t("common.cancel")} role="secondary" isEnabled={!isSaving} onPress={onDone} /><HubButton title={t("vault.edit.save")} isBusy={isSaving} onPress={() => void save()} /></footer>
    </>
  );
}

export function DetailDialog({ id, current, ...props }: Omit<DetailProps, "item" | "data"> & { id: string; current: () => VaultData }): JSX.Element {
  const [mode, setMode] = useState<{ kind: "view" | "otp" } | { kind: "edit"; focus: "note" | undefined }>({ kind: "view" });
  const [notice, setNotice] = useState<Notice>();
  const data = current();
  const item = props.changes.shown(data.items ?? []).find((each) => each.id === id);
  const { actions, changes, onClose } = props;
  useEffect(() => actions.checkValues(), []);
  const view = (): void => setMode({ kind: "view" });
  const leave = (next: typeof mode): void => {
    setNotice(undefined);
    setMode(next);
  };
  if (!item) return <HubDialogBody><HubInlineStatus tone="neutral" message={t("vault.detail.gone")} /><footer class="vt-buttons"><HubButton title={t("common.close")} onPress={onClose} /></footer></HubDialogBody>;
  return (
    <HubDialogBody>
      {mode.kind === "edit" ? <EditForm item={item} changes={changes} focus={mode.focus} onClose={onClose} onDone={view} />
        : mode.kind === "otp" ? <OtpDialog item={item} otp={actions.otp} onClose={onClose} onBack={view} />
          : <Overview {...props} item={item} data={data} notice={notice} onSay={setNotice} onEdit={(focus) => leave({ kind: "edit", focus })} onAddOtp={() => leave({ kind: "otp" })} />}
    </HubDialogBody>
  );
}
