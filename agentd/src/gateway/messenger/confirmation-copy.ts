/**
 * Confirmations Picky authors itself (Vault approvals, Gmail actions), worded for the messenger
 * (docs/remote-messenger-plan.md, "질문 브리지"). The daemon sends them with a `presentation` code and
 * English text; the Mac and the web draw their own card from the code. This is the messenger's port of
 * `web/ui/src/room/policy/presentation-copy.ts`, with the same catalog sentences in Korean and English.
 *
 * Only labels and sentences change. Question ids and option values stay as the daemon sent them, so the
 * answer is the one the Mac would send: `{ value: { scope: "once" } }` for a Vault approval,
 * `{ value: { allow: "allow" } }` for Gmail, and `{ cancelled: true }` (a denial) for "Don't allow".
 * An unknown code, or a known code whose question is not the one radio question it should be, returns
 * undefined and the messenger points to the Mac as before.
 *
 * Two things differ from the Mac on purpose: a Vault approval offers no "Always allow" here (that stays a
 * choice made at the Mac), and the whole message goes out as plain text, because the item, the target,
 * and the Gmail fields come from the agent or a web page and must not turn into links or formatting.
 */
import type { PickyExtensionUiRequest } from "../../protocol.js";
import { remoteMayOfferVaultScope } from "../../remote/vault-approval.js";
import { forComputer } from "../computer-copy.js";
import type { MessengerLanguage } from "./copy.js";

type Presentation = NonNullable<PickyExtensionUiRequest["presentation"]>;
type VaultParams = Extract<Presentation, { code: "vaultUseApproval" }>["params"];

export interface MessengerConfirmation {
  /** The request with the messenger's title, description, and option labels; ids and values unchanged. */
  request: PickyExtensionUiRequest;
  /** The label of the button that answers `{ cancelled: true }`; absent when an option already says no. */
  skipLabel?: string;
  /** A line under the question, such as the time limit. */
  note?: string;
}

const ko = {
  allow: "허용",
  deny: "허용 안 함",
  gmailSearchTitle: "Picky가 Gmail을 검색할까요?",
  gmailSearchDetail: (query: string) => `검색어: ${query}`,
  gmailReadTitle: "Picky가 이 Gmail 대화를 읽을까요?",
  gmailReadDetail: (threadId: string) => `대화 ID: ${threadId}`,
  gmailDraftTitle: "Picky가 Gmail 초안을 저장할까요?",
  gmailDraftDetail: (to: string, subject: string) => `받는 사람: ${to}\n제목: ${subject}\n초안으로만 저장되고 보내지 않아요.`,
  tokenTitle: (item: string) => `‘${item}’ 토큰을 써도 될까요?`,
  tokenMain: (target: string) => `메인 에이전트가 ${target} 요청에 쓰려고 해요. 값은 대화에 넣지 않고 Picky가 요청에 붙여요.`,
  tokenTask: (task: string, target: string) => `메인 에이전트가 ‘${task}’ 작업에서 ${target} 요청에 쓰려고 해요. 값은 대화에 넣지 않고 Picky가 요청에 붙여요.`,
  tokenPickle: (label: string, target: string) => `‘${label}’ 피클이 ${target} 요청에 쓰려고 해요. 값은 피클에게 넘기지 않고 Picky가 요청에 붙여요.`,
  tokenPickleUnnamed: (target: string) => `피클이 ${target} 요청에 쓰려고 해요. 값은 피클에게 넘기지 않고 Picky가 요청에 붙여요.`,
  commandTitle: (item: string) => `‘${item}’ 토큰을 명령에 써도 될까요?`,
  commandMain: (target: string) => `메인 에이전트가 아래 명령에 쓰려고 해요. 값은 대화에 넣지 않고 이 명령의 환경 변수로 넣어요. 명령은 그 값을 읽을 수 있어요.\n\n${target}`,
  commandTask: (task: string, target: string) => `메인 에이전트가 ‘${task}’ 작업에서 아래 명령에 쓰려고 해요. 값은 대화에 넣지 않고 이 명령의 환경 변수로 넣어요. 명령은 그 값을 읽을 수 있어요.\n\n${target}`,
  commandPickle: (label: string, target: string) => `‘${label}’ 피클이 아래 명령에 쓰려고 해요. 값은 대화에 넣지 않고 이 명령의 환경 변수로 넣어요. 명령은 그 값을 읽을 수 있어요.\n\n${target}`,
  commandPickleUnnamed: (target: string) => `피클이 아래 명령에 쓰려고 해요. 값은 대화에 넣지 않고 이 명령의 환경 변수로 넣어요. 명령은 그 값을 읽을 수 있어요.\n\n${target}`,
  loginTitle: (item: string) => `‘${item}’ 로그인을 써도 될까요?`,
  loginMain: (target: string, what: string) => `메인 에이전트가 ${target} 페이지에 ${what} 입력하려고 해요. 값은 대화에 넣지 않고 Picky가 채워요.`,
  loginPickle: (label: string, target: string, what: string) => `‘${label}’ 피클이 ${target} 페이지에 ${what} 입력하려고 해요. 값은 대화에 넣지 않고 Picky가 채워요.`,
  loginPickleUnnamed: (target: string, what: string) => `피클이 ${target} 페이지에 ${what} 입력하려고 해요. 값은 대화에 넣지 않고 Picky가 채워요.`,
  whatPasswordAndOtp: "비밀번호와 OTP를",
  whatPassword: "비밀번호를",
  whatOtp: "OTP를",
  whatUsername: "아이디를",
  enrollTitle: (item: string) => `‘${item}’에 OTP를 등록할까요?`,
  enrollMain: (target: string) => `메인 에이전트가 ${target} 페이지의 QR을 읽어 OTP를 등록하려고 해요. 설정 키는 Picky가 이 Mac의 키체인에 보관해요.`,
  enrollPickle: (label: string, target: string) => `‘${label}’ 피클이 ${target} 페이지의 QR을 읽어 OTP를 등록하려고 해요. 설정 키는 Picky가 이 Mac의 키체인에 보관해요.`,
  enrollPickleUnnamed: (target: string) => `피클이 ${target} 페이지의 QR을 읽어 OTP를 등록하려고 해요. 설정 키는 Picky가 이 Mac의 키체인에 보관해요.`,
  enrollWarning: "이미 인증 앱을 쓰고 있다면 사이트가 새 QR을 만들면서 그 앱의 코드가 멈출 수 있어요.",
  scopeOnce: "이번만 허용",
  // A grant for that Pickle until it is removed or Picky restarts; only a Pickle's request offers it (`approvalScopes` in vault-policy.ts).
  scopeSession: "이 피클에서는 계속 허용",
  scopeAlways: "항상 허용",
  alwaysOnMac: "항상 허용은 Mac에서 할 수 있어요.",
  deadline: (seconds: number) => `답이 없으면 ${seconds}초 뒤 거절돼요.`,
};

type ConfirmationCopy = typeof ko;

const en: ConfirmationCopy = {
  allow: "Allow",
  deny: "Don't allow",
  gmailSearchTitle: "Let Picky search your Gmail?",
  gmailSearchDetail: (query) => `Search query: ${query}`,
  gmailReadTitle: "Let Picky read this Gmail thread?",
  gmailReadDetail: (threadId) => `Thread id: ${threadId}`,
  gmailDraftTitle: "Let Picky save a Gmail draft?",
  gmailDraftDetail: (to, subject) => `To: ${to}\nSubject: ${subject}\nIt will be saved as a draft and not sent.`,
  tokenTitle: (item) => `Use the “${item}” token?`,
  tokenMain: (target) => `The main agent wants to use it for a ${target} request. The value never enters the conversation, because Picky attaches it to the request.`,
  tokenTask: (task, target) => `The main agent wants to use it for a ${target} request in its “${task}” Task. The value never enters the conversation, because Picky attaches it to the request.`,
  tokenPickle: (label, target) => `The “${label}” Pickle wants to use it for a ${target} request. Picky attaches the value to the request, so the Pickle never sees it.`,
  tokenPickleUnnamed: (target) => `A Pickle wants to use it for a ${target} request. Picky attaches the value to the request, so the Pickle never sees it.`,
  commandTitle: (item) => `Use the “${item}” token in a command?`,
  commandMain: (target) => `The main agent wants to use it for the command below. The value never enters the conversation. Picky sets it as an environment variable for this command, and the command can read it.\n\n${target}`,
  commandTask: (task, target) => `The main agent wants to use it for the command below, in its “${task}” Task. The value never enters the conversation. Picky sets it as an environment variable for this command, and the command can read it.\n\n${target}`,
  commandPickle: (label, target) => `The “${label}” Pickle wants to use it for the command below. The value never enters the conversation. Picky sets it as an environment variable for this command, and the command can read it.\n\n${target}`,
  commandPickleUnnamed: (target) => `A Pickle wants to use it for the command below. The value never enters the conversation. Picky sets it as an environment variable for this command, and the command can read it.\n\n${target}`,
  loginTitle: (item) => `Use the “${item}” login?`,
  loginMain: (target, what) => `The main agent wants to enter ${what} on a page at ${target}. The value never enters the conversation, because Picky fills it in.`,
  loginPickle: (label, target, what) => `The “${label}” Pickle wants to enter ${what} on a page at ${target}. The value never enters the conversation, because Picky fills it in.`,
  loginPickleUnnamed: (target, what) => `A Pickle wants to enter ${what} on a page at ${target}. The value never enters the conversation, because Picky fills it in.`,
  whatPasswordAndOtp: "the password and OTP code",
  whatPassword: "the password",
  whatOtp: "the OTP code",
  whatUsername: "the username",
  enrollTitle: (item) => `Register an OTP for “${item}”?`,
  enrollMain: (target) => `The main agent wants to read the QR code on the page at ${target} and register an OTP. Picky keeps the setup key in this Mac's Keychain.`,
  enrollPickle: (label, target) => `The “${label}” Pickle wants to read the QR code on the page at ${target} and register an OTP. Picky keeps the setup key in this Mac's Keychain.`,
  enrollPickleUnnamed: (target) => `A Pickle wants to read the QR code on the page at ${target} and register an OTP. Picky keeps the setup key in this Mac's Keychain.`,
  enrollWarning: "If you already use an authenticator app, the site may issue a new QR code and that app's codes can stop working.",
  scopeOnce: "Allow once",
  scopeSession: "Keep allowing this Pickle",
  scopeAlways: "Always allow",
  alwaysOnMac: "You can choose Always allow on the Mac.",
  deadline: (seconds) => `Denied if there's no answer within ${seconds} seconds.`,
};

/** As written, for a Mac. */
export const CONFIRMATION_COPY = { ko, en };
const OWN = { ko: forComputer(ko), en: forComputer(en) };

/** The messenger's wording for a confirmation Picky authored, or undefined when it cannot be shown here. */
export function messengerConfirmation(request: PickyExtensionUiRequest, language: MessengerLanguage): MessengerConfirmation | undefined {
  const presentation = request.presentation;
  if (!presentation || request.method !== "askUserQuestion") return undefined;
  const question = request.questions?.length === 1 ? request.questions[0] : undefined;
  if (!question || question.type !== "radio" || !question.options || question.options.length === 0) return undefined;
  const copy = OWN[language];
  if (presentation.code === "vaultUseApproval") {
    if (question.id !== "scope") return undefined;
    const { title, detail } = vaultText(presentation.params, copy);
    const offered = question.options.filter((option) => remoteMayOfferVaultScope(option.value));
    if (offered.length === 0) return undefined;
    const options = offered.map((option) => ({ ...option, label: scopeLabel(option.value, copy) ?? option.label }));
    const notes = [
      ...(offered.length < question.options.length ? [copy.alwaysOnMac] : []),
      ...(presentation.params.timeoutSeconds !== undefined ? [copy.deadline(presentation.params.timeoutSeconds)] : []),
    ];
    return {
      request: { ...request, title, description: detail, questions: [{ ...question, prompt: title, options }] },
      skipLabel: copy.deny,
      ...(notes.length > 0 ? { note: notes.join("\n") } : {}),
    };
  }
  if (question.id !== "allow") return undefined;
  const text = gmailText(presentation, copy);
  if (!text) return undefined;
  const options = question.options.map((option) => (option.value === "allow" ? { ...option, label: copy.allow } : option.value === "deny" ? { ...option, label: copy.deny } : option));
  // "Don't allow" is already an option, so no second button says the same.
  return { request: { ...request, title: text.title, description: text.detail, questions: [{ ...question, prompt: text.title, options }] } };
}

function gmailText(presentation: Presentation, copy: ConfirmationCopy): { title: string; detail: string } | undefined {
  switch (presentation.code) {
    case "connectorGmailSearch":
      return { title: copy.gmailSearchTitle, detail: copy.gmailSearchDetail(presentation.params.query) };
    case "connectorGmailReadThread":
      return { title: copy.gmailReadTitle, detail: copy.gmailReadDetail(presentation.params.threadId) };
    case "connectorGmailCreateDraft":
      return { title: copy.gmailDraftTitle, detail: copy.gmailDraftDetail(presentation.params.to, presentation.params.subject) };
    case "vaultUseApproval":
      return undefined;
  }
}

function scopeLabel(value: string, copy: ConfirmationCopy): string | undefined {
  switch (value) {
    case "once": return copy.scopeOnce;
    case "session": return copy.scopeSession;
    case "always": return copy.scopeAlways;
    default: return undefined;
  }
}

/** Who asks to use which item for what, as the Mac's approval card says it. */
function vaultText(params: VaultParams, copy: ConfirmationCopy): { title: string; detail: string } {
  const who = requester(params);
  const { item, target } = params;
  switch (params.route) {
    case "browser": {
      const what = typedText(params.secrets ?? [], copy);
      return { title: copy.loginTitle(item), detail: by(who, () => copy.loginMain(target, what), (label) => copy.loginPickle(label, target, what), () => copy.loginPickleUnnamed(target, what)) };
    }
    case "otpEnroll": {
      const detail = by(who, () => copy.enrollMain(target), (label) => copy.enrollPickle(label, target), () => copy.enrollPickleUnnamed(target));
      return { title: copy.enrollTitle(item), detail: `${detail}\n\n${copy.enrollWarning}` };
    }
    case "command":
      return { title: copy.commandTitle(item), detail: by(who, (task) => (task ? copy.commandTask(task, target) : copy.commandMain(target)), (label) => copy.commandPickle(label, target), () => copy.commandPickleUnnamed(target)) };
    case undefined:
      return { title: copy.tokenTitle(item), detail: by(who, (task) => (task ? copy.tokenTask(task, target) : copy.tokenMain(target)), (label) => copy.tokenPickle(label, target), () => copy.tokenPickleUnnamed(target)) };
  }
}

type Requester = { kind: "main"; task?: string } | { kind: "pickle"; label?: string };

function requester(params: VaultParams): Requester {
  if (params.requesterKind === "pickle") {
    const label = params.requesterLabel?.trim();
    return label ? { kind: "pickle", label } : { kind: "pickle" };
  }
  const task = params.requesterTask?.trim();
  return task ? { kind: "main", task } : { kind: "main" };
}

/** The sentence for whoever asks: the main agent (in one of its Tasks or not), a named Pickle, or a Pickle without a title. */
function by(who: Requester, main: (task: string | undefined) => string, pickle: (label: string) => string, unnamed: () => string): string {
  if (who.kind === "main") return main(who.task);
  return who.label ? pickle(who.label) : unnamed();
}

function typedText(secrets: readonly string[], copy: ConfirmationCopy): string {
  const password = secrets.includes("password");
  const otp = secrets.includes("otp");
  if (password && otp) return copy.whatPasswordAndOtp;
  if (password) return copy.whatPassword;
  return otp ? copy.whatOtp : copy.whatUsername;
}
