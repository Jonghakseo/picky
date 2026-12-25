/** What the voice itself says to the user, in the words of the app's catalog (`Picky/Resources/Localizable.xcstrings`; a test compares them). */
export type VoiceLanguage = "ko" | "en";

export const VOICE_TEXTS = {
  "agent.summary.preparingResponse": { en: "Preparing response…", ko: "응답 준비 중…" },
  "agent.summary.newConversation": { en: "Started a new conversation", ko: "새 대화를 시작했어요" },
  "agent.summary.pointingScreen": { en: "Pointing at: %@", ko: "가리키는 중: %@" },
  "agent.summary.pointingScreenAnon": { en: "Pointing at the screen…", ko: "화면 위치를 가리키는 중…" },
  "agent.summary.overlayFailed": { en: "Couldn't show this on screen.", ko: "화면에 표시하지 못했어요." },
  "guide.followUp.displayTranscript": { en: "Guide step %lld done", ko: "안내 %lld단계 완료" },
  "hud.conversation.status.running": { en: "Running", ko: "실행 중" },
  "hud.conversation.status.completed": { en: "Done", ko: "완료" },
  "hud.conversation.status.waiting": { en: "Waiting", ko: "입력 대기" },
  "hud.conversation.status.failed": { en: "Failed", ko: "실패" },
  "hud.conversation.status.blocked": { en: "Unable to continue", ko: "진행 불가" },
  "hud.conversation.status.cancelled": { en: "Cancelled", ko: "취소됨" },
  "hud.conversation.status.queued": { en: "Queued", ko: "대기 중" },
  "directMessage.steerDelivered": { en: "Sent guidance to the selected Pickle during its current work.", ko: "선택한 피클에 작업 중 지시를 전달했어요." },
  "directMessage.followUpDelivered": { en: "Added the follow-up message to the selected Pickle’s queue.", ko: "선택한 피클의 대기열에 후속 요청을 추가했어요." },
  "error.voice.targetRemoved": { en: "This Pickle is no longer available.", ko: "이 피클은 더 이상 사용할 수 없어요." },
  "error.directMessage.contextEmpty": {
    en: "Could not capture screen or task context for this message. Try sending your request again.",
    ko: "메시지와 함께 보낼 화면·작업 정보를 가져오지 못했어요. 다시 요청해 주세요.",
  },
  "error.directMessage.deliverFailed": { en: "Couldn’t deliver message: %@", ko: "메시지를 전달하지 못했어요: %@" },
  "error.directMessage.sendFailed": { en: "Couldn’t send message: %@", ko: "메시지를 전송하지 못했어요: %@" },
  "error.directMessage.startFailed": { en: "Couldn’t start a new conversation: %@", ko: "새 대화를 시작하지 못했어요: %@" },
  "error.screenCapture.permissionDenied": {
    en: "Couldn’t send your request because Screen Recording is off for Picky. Allow Picky in System Settings, then try again.",
    ko: "Picky의 화면 기록 권한이 꺼져 있어 요청을 보내지 못했어요. 시스템 설정에서 Picky를 허용한 뒤 다시 시도해 주세요.",
  },
  "error.screenCapture.noDisplay": {
    en: "Couldn’t send your request because no screen was available to capture. Try again in a moment.",
    ko: "캡처할 화면을 찾지 못해 요청을 보내지 못했어요. 잠시 뒤 다시 시도해 주세요.",
  },
  "dictation.noSpeech": {
    en: "No speech detected. Start voice input and try speaking again.",
    ko: "음성이 감지되지 않았어요. 음성 입력을 시작한 뒤 다시 말해 주세요.",
  },
  "settings.remote.error.dictationNoSpeech": { en: "No speech detected. Try speaking again.", ko: "음성이 감지되지 않았어요. 다시 말해 주세요." },
  "settings.remote.error.dictationUnreadable": { en: "The recording couldn't be read. Record again.", ko: "녹음 파일을 읽지 못했어요. 다시 녹음해 주세요." },
  "settings.remote.error.dictationTimedOut": { en: "Transcription took too long and stopped. Try a shorter recording.", ko: "받아쓰기가 너무 오래 걸려 멈췄어요. 더 짧게 녹음해 다시 시도해 주세요." },
  "dictation.rateLimited": {
    en: "%@ speech recognition hit its usage limit, so your voice input wasn't entered. Switch to another speech recognition service in Settings > Voice and input.",
    ko: "%@ 음성 인식 사용 한도에 도달해 입력하지 못했어요. 설정 > 음성 및 입력에서 다른 인식 서비스로 바꿔 주세요.",
  },
  "dictation.rateLimited.retryHours": {
    en: "%1$@ speech recognition hit its usage limit, so your voice input wasn't entered. Try again in about %2$lld hr, or switch to another speech recognition service in Settings > Voice and input.",
    ko: "%1$@ 음성 인식 사용 한도에 도달해 입력하지 못했어요. 약 %2$lld시간 뒤 다시 시도하거나, 설정 > 음성 및 입력에서 다른 인식 서비스로 바꿔 주세요.",
  },
  "dictation.rateLimited.retryMinutes": {
    en: "%1$@ speech recognition hit its usage limit, so your voice input wasn't entered. Try again in about %2$lld min, or switch to another speech recognition service in Settings > Voice and input.",
    ko: "%1$@ 음성 인식 사용 한도에 도달해 입력하지 못했어요. 약 %2$lld분 뒤 다시 시도하거나, 설정 > 음성 및 입력에서 다른 인식 서비스로 바꿔 주세요.",
  },
} as const;

export type VoiceTextKey = keyof typeof VOICE_TEXTS;

/** `%@`, `%1$@` and `%2$lld` take the arguments in their order. */
export function voiceText(language: VoiceLanguage, key: VoiceTextKey, ...args: readonly (string | number)[]): string {
  let next = 0;
  return VOICE_TEXTS[key][language].replace(/%(?:(\d)\$)?(?:@|lld)/g, (_, position: string | undefined) => String(args[position ? Number(position) - 1 : next++] ?? ""));
}
