/**
 * A failed main turn, worded for the messenger: the same catalog sentences the Mac and the phone draw from the code
 * (`failure.*` and `main.reply.*` in Localizable.xcstrings; `failure-copy.test.ts` keeps them equal). The raw error never goes out.
 * Signing in happens on the Mac, so a sign-in failure says so.
 */
import { isAccountProviderId, providerDisplayName } from "../../domain/provider-names.js";
import type { PickyMessagePresentation } from "../../protocol-message-presentation.js";
import type { MessengerLanguage } from "./copy.js";

type RequestFailureReason = Extract<PickyMessagePresentation, { code: "requestFailed" }>["params"]["reason"];

interface FailureCopy {
  account(provider: string, label: string): string;
  signInOnMac(account: string): string;
  signedOutOnMac(account: string): string;
  signInUnsupported(account: string): string;
  providerAuthRequired: string;
  request: Record<RequestFailureReason, string>;
  explanation(line: string): string;
}

const ko: FailureCopy = {
  account: (provider, label) => `${provider}(${label})`,
  signInOnMac: (account) => `${account} 로그인이 만료돼 요청을 처리하지 못했어요. Mac의 Picky에서 다시 로그인한 뒤 이어가 주세요.`,
  signedOutOnMac: (account) => `${account} 계정이 로그아웃돼 요청을 처리하지 못했어요. Mac의 Picky에서 로그인한 뒤 이어가 주세요.`,
  signInUnsupported: (account) => `${account} 로그인이 만료돼 요청을 처리하지 못했어요. 이 계정은 Picky에서 다시 로그인할 수 없어요. 다른 모델을 골라 주세요.`,
  providerAuthRequired: "AI 계정 연결이 필요해 요청을 보내지 못했어요. 설정의 계정 연결에서 계정을 연결한 뒤 다시 요청해 주세요.",
  request: {
    offline: "네트워크 연결이 끊겨 요청을 마치지 못했어요. 인터넷 연결을 확인한 뒤 이어가 주세요.",
    timedOut: "AI 서비스가 제때 응답하지 않아 요청을 마치지 못했어요. 잠시 뒤 이어가 주세요.",
    serverUnavailable: "AI 서비스에 문제가 있거나 사용이 몰려 요청을 마치지 못했어요. 잠시 뒤 이어가 주세요.",
    rateLimited: "짧은 시간에 요청이 너무 많이 몰렸어요. 몇 분 뒤 이어가 주세요.",
    usageLimit: "AI 계정의 사용 한도에 도달했어요. 한도가 초기화된 뒤 이어가거나 다른 모델을 골라 주세요.",
    forbidden: "이 AI 계정에는 요청을 처리할 권한이 없어요. 설정의 계정 연결에서 계정을 확인하거나 다른 모델을 골라 주세요.",
    modelUnavailable: "선택한 모델을 쓸 수 없어요. 다른 모델을 골라 주세요.",
    contextTooLong: "대화가 너무 길어 모델이 처리하지 못했어요. 대화를 압축하거나 새 대화를 시작해 주세요.",
    busy: "다른 요청이 진행 중이라 메시지를 전달하지 못했어요. 다시 시도해 주세요.",
    unknown: "문제가 생겨 요청을 마치지 못했어요. 잠시 뒤 다시 시도해 주세요.",
  },
  explanation: (line) => `오류 메시지: ${line}`,
};

const en: FailureCopy = {
  account: (provider, label) => `${provider} (${label})`,
  signInOnMac: (account) => `Your ${account} sign-in has expired, so this request couldn’t be completed. Sign in again in Picky on your Mac, then continue.`,
  signedOutOnMac: (account) => `You’re signed out of ${account}, so this request couldn’t be completed. Sign in in Picky on your Mac, then continue.`,
  signInUnsupported: (account) => `Your ${account} sign-in has expired, so this request couldn’t be completed. Picky can’t sign in to this account again. Choose another model.`,
  providerAuthRequired: "Couldn’t send your request because an AI account needs to be connected. Connect one under Connected accounts in Settings, then ask again.",
  request: {
    offline: "The connection dropped before this request finished. Check your internet connection, then continue.",
    timedOut: "The AI service took too long to respond. Continue in a moment.",
    serverUnavailable: "The AI service is having trouble or is overloaded. Continue in a moment.",
    rateLimited: "Too many requests were sent in a short time. Continue in a few minutes.",
    usageLimit: "This AI account has reached its usage limit. Continue after it resets, or choose another model.",
    forbidden: "This AI account isn’t allowed to make this request. Check the account under Connected accounts in Settings, or choose another model.",
    modelUnavailable: "The selected model isn’t available. Choose another model.",
    contextTooLong: "This conversation is too long for the model. Compact it or start a new one.",
    busy: "Another request was still running, so this message wasn’t delivered. Try again.",
    unknown: "Something went wrong and this request couldn’t be completed. Try again in a moment.",
  },
  explanation: (line) => `Error message: ${line}`,
};

export function failureCopy(language: MessengerLanguage): FailureCopy {
  return language === "ko" ? ko : en;
}

/** What the messenger says for a reply Picky authored about a failure. An unknown code reads as an unknown failure. */
export function messengerFailureText(presentation: PickyMessagePresentation, language: MessengerLanguage): string {
  const copy = failureCopy(language);
  if (presentation.code === "providerAuthRequired") return copy.providerAuthRequired;
  if (presentation.code === "providerSignInRequired") return signInText(presentation.params, copy);
  if (presentation.code === "googleAiUltraSignInRequired") return signInText({ provider: "google-ai-ultra", accountLabel: presentation.params.accountLabel }, copy);
  if (presentation.code === "googleAiUltraAllowanceReached") return copy.request.usageLimit;
  if (presentation.code === "googleAiUltraNotEligible") return copy.request.forbidden;
  if (presentation.code === "googleAiUltraUnavailable") return copy.request.modelUnavailable;
  if (presentation.code !== "requestFailed") return copy.request.unknown;
  const { reason, explanation } = presentation.params;
  return explanation ? `${copy.request[reason]}\n\n${copy.explanation(explanation)}` : copy.request[reason];
}

function signInText(params: { provider: string; cause?: "expired" | "signedOut"; accountLabel?: string | undefined }, copy: FailureCopy): string {
  const name = providerDisplayName(params.provider);
  const account = params.accountLabel ? copy.account(name, params.accountLabel) : name;
  if (!isAccountProviderId(params.provider)) return copy.signInUnsupported(account);
  return params.cause === "signedOut" ? copy.signedOutOnMac(account) : copy.signInOnMac(account);
}
