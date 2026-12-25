/** An agent asks to use a Vault item (`PickyQuestionBubbleView` with a `vaultApproval`): how long the answer holds, Deny and Allow. */
import type { JSX } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Icon } from "../icon/Icon";
import { t } from "../i18n";
import { QuestionBubble } from "../room/bubbles/QuestionBubble";
import { Markdown } from "../room/markdown/Markdown";
import { CANCELLED_ANSWER, formQuestionKey, inlineQuestionMarkdown } from "../room/policy/question";
import type { VaultApprovalCardProps } from "../room/vault-scope";
import { approvalOf, deadlineText, secondsUntil, type Scope } from "./approval";

function Deadline({ at }: { at: number }): JSX.Element | null {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const seconds = secondsUntil(at, now);
  return seconds > 0 ? <span class="q-foot-hint va-deadline"><Icon name="timer" size={11} />{deadlineText(seconds)}</span> : null;
}

export function ApprovalCard({ request, onAnswer, onOpenExternal, onOpenFile, note }: VaultApprovalCardProps): JSX.Element {
  const approval = approvalOf(request);
  const [scope, setScope] = useState<Scope | undefined>(approval?.scopes[0]!.scope);
  const [sending, setSending] = useState<"allow" | "deny">();
  /** The answer that did not arrive, as it was: another choice may be picked meanwhile. */
  const [failed, setFailed] = useState<{ how: "allow" | "deny"; answer: unknown }>();
  // What this build cannot word is asked in the daemon's words, with the note the room has for a plain question.
  if (!approval) return <QuestionBubble request={request} active onAnswer={onAnswer} note={note} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />;
  const { title, detail, scopes, showsScopes, allow, deadline } = approval;
  const question = request.questions?.[0];
  const answers = { deny: CANCELLED_ANSWER, allow: { value: { [question ? formQuestionKey(question, 0) : "scope"]: scope } } };
  const send = async (how: "allow" | "deny", answer: unknown = answers[how]): Promise<void> => {
    setSending(how);
    setFailed(undefined);
    const isTaken = await onAnswer(answer);
    // Taken, the card waits for the daemon to close the question.
    if (isTaken) return;
    setSending(undefined);
    setFailed({ how, answer });
  };
  const isBusy = sending !== undefined;
  const text = (source: string): JSX.Element => <Markdown class="md md--inline" line="text" text={inlineQuestionMarkdown(source)} onOpenExternal={onOpenExternal} onOpenFile={onOpenFile} />;
  return (
    // The card counts the seconds itself; the note only says that "go to the question" may give it the keyboard, as it does a plain one.
    <div class={`q-bubble${isBusy ? " is-sending" : ""}`} data-question-id={request.id} tabIndex={note ? -1 : undefined}>
      <div class="q-header"><Icon name="key.horizontal" size={12} class="q-head-icon" /><span class="q-status">{t("hud.question.needed")}</span></div>
      <div class="q-title">{text(title)}</div>
      <div class="q-description">{text(detail)}</div>
      {showsScopes && (
        <div class="q-q"><div class="q-opts" role="radiogroup">
          {scopes.map(({ scope: each, label, description }) => (
            <button key={each} class={`q-opt${each === scope ? " is-selected" : ""}`} type="button" role="radio" aria-checked={each === scope} disabled={isBusy} onClick={() => setScope(each)}>
              <span class="q-ind is-radio" aria-hidden="true" /><span class="q-opt-text"><span class="q-opt-label">{label}</span>{description !== undefined && <span class="q-opt-desc">{description}</span>}</span>
            </button>
          ))}
        </div></div>
      )}
      <div class="q-foot">
        {deadline !== undefined && !failed && <Deadline at={deadline} />}
        {failed ? <div class="q-failed"><span class="q-failed-text">{t("hud.question.sendFailed")}</span><button class="q-link" type="button" onClick={() => void send(failed.how, failed.answer)}>{t("hud.error.retry")}</button></div> : note?.(allow, true)}
        <button class="q-btn is-ghost" type="button" disabled={isBusy} onClick={() => void send("deny")}>{t("vault.approval.deny")}</button>
        <button class="q-btn is-primary" type="button" disabled={isBusy} onClick={() => void send("allow")}>{sending === "allow" && <span class="q-spinner" aria-hidden="true" />}<span>{allow}</span></button>
      </div>
    </div>
  );
}
