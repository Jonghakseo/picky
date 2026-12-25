/**
 * What the bot says in the messenger (docs/remote-messenger-plan.md). Korean
 * for a sender whose messenger reports Korean, English otherwise. Written
 * with design/UX_WRITING.md: what happened and what the person can do next.
 *
 * These are the bot's own lines. Agent replies are forwarded as they are.
 */
import { forComputer } from "../computer-copy.js";

export type MessengerLanguage = "ko" | "en";

export function messengerLanguage(languageCode: string | undefined): MessengerLanguage {
  return languageCode?.toLowerCase().startsWith("ko") ? "ko" : "en";
}

const ko = {
  pairingCode: (code: string, minutes: number) =>
    `Picky 연결 코드: ${code}\n\nMac의 Picky Hub > 원격 접속 > 메신저에서 이 코드를 입력하면 이 계정이 연결돼요. ${minutes}분 동안 쓸 수 있어요.`,
  pairingRepeated: (code: string) => `이미 보낸 연결 코드예요: ${code}\nMac의 Picky Hub에서 입력해 주세요.`,
  /** Sent right before the help, which already says where messages go and lists the commands. */
  paired: "이 계정을 Picky에 연결했어요.",
  help: (agentName: string) => [
    `여기서 보낸 메시지는 Mac의 ${agentName}에게 가고, 답이 오면 이 대화로 보내 드려요.`,
    "",
    "/status 지금 상태 보기",
    "/stop 진행 중인 대화 멈추기",
    "/new 새 대화 시작하기",
    "/lock 폰·웹 원격 접속 잠그기",
    "/help 이 안내 보기",
    "",
    "글, 사진, 음성 메모를 보낼 수 있어요. 질문이 오면 버튼이나 메시지로 답해요.",
    "",
    "이 계정은 Mac에서 직접 입력하는 것과 같은 권한으로 Picky를 써요. 봇 대화는 Telegram 서버를 거치고 종단간 암호화가 아니에요.",
  ].join("\n"),
  queued: "Mac에서 진행 중인 대화가 끝나면 보낼게요.",
  queueFull: "보낼 메시지가 너무 많이 쌓였어요. 앞의 답을 받은 뒤 다시 보내 주세요.",
  macOffline: "Mac의 Picky와 연결돼 있지 않아요. Mac이 깨어 있고 Picky가 실행 중인지 확인해 주세요.",
  sendFailed: "메시지를 Mac에 보내지 못했어요. 잠시 뒤 다시 보내 주세요.",
  sendUnconfirmed: "Mac이 아직 받았다고 알리지 않았어요. 답이 오면 보내 드릴게요. 같은 메시지를 다시 보내지 마세요.",
  messengerRestarted: (count: number) => `Picky의 메신저 연결을 다시 시작해서 보내지 못한 메시지가 ${count}개 있어요. 필요하면 다시 보내 주세요.`,
  noReply: "답 없이 끝났어요.",
  interrupted: "Mac에서 새 입력이 들어와 이 요청은 중단됐어요. 필요하면 다시 보내 주세요.",
  stoppedOnMac: "Mac에서 이 요청을 멈췄어요.",
  disconnected: "Mac과 연결이 끊겨서 이 요청의 답을 받지 못했어요.",
  stopped: (dropped: number) => (dropped > 0 ? `진행 중인 대화를 멈추고, 기다리던 메시지 ${dropped}개를 보내지 않았어요.` : "진행 중인 대화를 멈췄어요."),
  nothingToStop: "멈출 대화가 없어요.",
  stopFailed: "멈추지 못했어요. Mac에서 확인해 주세요.",
  unknownCommand: "모르는 명령이에요. /help 로 쓸 수 있는 명령을 볼 수 있어요.",
  unsupportedAttachment: "글, 사진, 음성 메모만 받을 수 있어요.",
  voiceTooLong: "10분, 20MB가 넘는 음성 메모는 받을 수 없어요. 나눠 보내거나 글로 보내 주세요.",
  voiceQuote: (transcript: string) => `🎙️ “${transcript}”`,
  voiceNoSpeech: "음성 메모에서 말을 알아듣지 못했어요. 다시 보내거나 글로 보내 주세요.",
  voiceMacPermission: "Mac에서 받아쓰기 권한이 꺼져 있어 음성 메모를 받아쓰지 못했어요. 글로 보내 주세요.",
  voiceMacService: "Mac의 받아쓰기 서비스를 쓸 수 없어 음성 메모를 받아쓰지 못했어요. 글로 보내 주세요.",
  voiceMacUnavailable: "지금은 Mac에서 받아쓰기를 할 수 없어요. 글로 보내 주세요.",
  voiceAppClosed: "음성 메모는 Mac에서 Picky가 열려 있어야 받아쓸 수 있어요. 글로 보내 주세요.",
  voiceFailed: "이 Mac에서 음성 메모를 받아쓰지 못했어요. 글로 보내 주세요.",
  newStarted: "새 대화를 시작했어요.",
  newFailed: "새 대화를 시작하지 못했어요. 잠시 뒤 다시 보내 주세요.",
  newBusy: "진행 중인 일이 있어요. 끝나거나 /stop 으로 멈춘 뒤 다시 보내 주세요.",
  photoFailed: "사진을 받지 못했어요. 다시 보내 주세요.",
  staleMessage: "Mac에 연결되지 않은 동안 온 메시지라 실행하지 않았어요. 필요하면 다시 보내 주세요.",
  status: (lines: { mac: boolean; mainBusy: boolean; queued: number; question: boolean; running: number; waiting: number; remoteLocked?: boolean }) => [
    lines.mac ? "Mac: 연결됨" : "Mac: 연결 안 됨",
    ...(lines.remoteLocked ? ["폰·웹 원격 접속: 잠김 (Mac에서 다시 켤 수 있어요)"] : []),
    `대화: ${lines.mainBusy ? "답하는 중" : "쉬는 중"}${lines.queued > 0 ? ` · 보낼 메시지 ${lines.queued}개` : ""}`,
    ...(lines.question ? ["답을 기다리는 질문이 있어요."] : []),
    `피클: 실행 중 ${lines.running}개 · 응답 대기 ${lines.waiting}개`,
  ].join("\n"),
  // Questions
  questionHeading: "질문",
  questionStep: (index: number, total: number) => `(${index}/${total})`,
  questionTypeAnswer: "답을 메시지로 보내 주세요.",
  questionPickOrType: "고르거나 직접 입력해 메시지로 보내 주세요.",
  questionPick: "아래에서 골라 주세요.",
  questionPickMany: "여러 개를 고른 뒤 ‘제출’을 눌러 주세요.",
  questionSubmit: "제출",
  questionSkip: "건너뛰기",
  questionYes: "예",
  questionNo: "아니요",
  questionAnswered: (summary: string) => `답했어요: ${summary}`,
  questionSkipped: "건너뛰었어요.",
  questionClosed: "이 질문은 Mac에서 답했거나 닫혔어요.",
  questionStale: "이미 지난 질문이에요.",
  questionRequired: "답이 필요해요.",
  questionAnswerFailed: "답을 보내지 못했어요. 다시 눌러 주세요.",
  questionUnsupported: "이 질문은 여기서 답할 수 없어요. Mac이나 웹에서 답해 주세요.",
  answerQuestionFirst: "먼저 위 질문에 답해 주세요. 건너뛰려면 ‘건너뛰기’를 눌러요.",
  /** For a question answered only with buttons and without a Skip button (a confirm, a Vault or Gmail confirmation). */
  answerWithButtonsFirst: "먼저 위 질문에 버튼으로 답해 주세요.",
  // Notifications
  notifyCompleted: (title: string) => `✅ 피클 완료: ${title}`,
  notifyFailed: (title: string) => `⚠️ 피클이 멈췄어요: ${title}`,
  notifyQuestion: (title: string) => `❓ 피클이 답을 기다려요: ${title}\nMac이나 웹에서 답해 주세요.`,
  inboxItem: (title: string) => `📬 ${title}`,
  inboxAttachments: (count: number) => `첨부 ${count}개`,
  inboxWhere: "Picky 수신함에 왔어요. 내용은 여기서 Picky에게 읽어 달라고 하면 돼요.",
  alarmRang: (text: string) => `⏰ ${text}`,
  // Emergency lock of the phone and web channel (docs/remote-pwa-plan.md decision 26)
  lockConfirm: [
    "폰과 웹의 원격 접속을 모두 잠글까요?",
    "",
    "이 Mac에 연결된 모든 폰과 브라우저가 바로 끊기고, Mac에서 다시 켤 때까지 쓸 수 없어요. 기기 연결은 지워지지 않아요. Telegram은 계속 쓸 수 있어요.",
  ].join("\n"),
  lockButton: "잠그기",
  lockCancelButton: "취소",
  locked: "폰과 웹의 원격 접속을 잠갔어요. 다시 켜기는 Mac의 Picky Hub > 원격 접속에서만 할 수 있어요.",
  lockedUnsaved: "폰과 웹의 원격 접속을 잠갔지만 Mac에 저장하지 못했어요. Mac이 다시 시작되면 풀릴 수 있으니 Mac의 Picky Hub > 원격 접속에서 확인해 주세요.",
  lockAlready: "폰과 웹의 원격 접속은 이미 잠겨 있어요. 다시 켜기는 Mac의 Picky Hub > 원격 접속에서만 할 수 있어요.",
  lockCancelled: "잠그지 않았어요.",
  lockStale: "지난 확인이에요. 잠그려면 /lock 을 다시 보내 주세요.",
  lockWebOff: "폰과 웹의 원격 접속이 꺼져 있어서 잠글 것이 없어요.",
  lockUnavailable: "Mac의 Picky가 이 기능보다 오래된 버전이라 지금은 잠글 수 없어요. Mac에서 원격 접속을 끄거나 Picky를 업데이트해 주세요.",
  lockFailed: "잠그지 못했어요. 다시 보내 주세요.",
  unlockMacOnly: "다시 켜기는 Mac의 Picky Hub > 원격 접속에서만 할 수 있어요.",
  remoteLockedElsewhere: "🔒 폰과 웹의 원격 접속이 잠겼어요. 다시 켜기는 Mac의 Picky Hub > 원격 접속에서만 할 수 있어요. Telegram은 계속 쓸 수 있어요.",
  // The command menu (Telegram `setMyCommands`); short, as the menu shows one line.
  menuStart: "Picky 연결과 도움말",
  menuNew: "새 대화 시작하기",
  menuStatus: "지금 상태 보기",
  menuStop: "진행 중인 대화 멈추기",
  menuHelp: "할 수 있는 일 보기",
  menuLock: "폰·웹 원격 접속 잠그기",
  partLabel: (index: number, total: number) => `(${index}/${total})`,
};

type Copy = typeof ko;

const en: Copy = {
  pairingCode: (code, minutes) =>
    `Picky connection code: ${code}\n\nEnter this code in Picky Hub > Remote access > Messengers on your Mac to connect this account. It works for ${minutes} minutes.`,
  pairingRepeated: (code) => `This is the code we already sent: ${code}\nEnter it in Picky Hub on your Mac.`,
  paired: "This account is now connected to Picky.",
  help: (agentName) => [
    `Messages you send here go to ${agentName} on your Mac, and the reply comes back to this chat.`,
    "",
    "/status See what's happening",
    "/stop Stop the current conversation",
    "/new Start a new conversation",
    "/lock Lock remote access from phones and the web",
    "/help Show this help",
    "",
    "You can send text, photos, and voice messages. When a question comes, answer with the buttons or a message.",
    "",
    "This account uses Picky with the same permissions as typing on the Mac. Bot chats go through Telegram's servers and aren't end-to-end encrypted.",
  ].join("\n"),
  queued: "I'll send this once the conversation on the Mac finishes.",
  queueFull: "Too many messages are waiting. Send this again after the earlier replies arrive.",
  macOffline: "Picky on your Mac isn't connected. Check that the Mac is awake and Picky is running.",
  sendFailed: "Couldn't send the message to your Mac. Try again in a moment.",
  sendUnconfirmed: "The Mac hasn't confirmed it got this yet. The reply will come here if it arrives; don't send the same message again.",
  messengerRestarted: (count) => (count === 1
    ? "Picky restarted its messenger connection, so 1 message wasn't sent. Send it again if you still need it."
    : `Picky restarted its messenger connection, so ${count} messages weren't sent. Send them again if you still need them.`),
  noReply: "Finished without a reply.",
  interrupted: "New input on the Mac interrupted this request. Send it again if you still need it.",
  stoppedOnMac: "This request was stopped on the Mac.",
  disconnected: "The connection to your Mac dropped, so the reply to this request didn't arrive.",
  stopped: (dropped) => (dropped > 0 ? `Stopped the conversation and didn't send ${dropped} waiting message${dropped === 1 ? "" : "s"}.` : "Stopped the conversation."),
  nothingToStop: "There's nothing to stop.",
  stopFailed: "Couldn't stop. Check on the Mac.",
  unknownCommand: "Unknown command. Send /help to see the commands you can use.",
  unsupportedAttachment: "Only text, photos, and voice messages can be sent.",
  voiceTooLong: "Voice messages over 10 minutes or 20 MB can't be received. Split it up or send text instead.",
  voiceQuote: (transcript) => `🎙️ “${transcript}”`,
  voiceNoSpeech: "Couldn't make out any speech in the voice message. Send it again or send text instead.",
  voiceMacPermission: "Dictation permission is off on the Mac, so the voice message couldn't be transcribed. Send text instead.",
  voiceMacService: "The Mac's dictation service isn't available, so the voice message couldn't be transcribed. Send text instead.",
  voiceMacUnavailable: "The Mac can't transcribe right now. Send text instead.",
  voiceAppClosed: "Voice messages can be transcribed only while Picky is open on your Mac. Send text instead.",
  voiceFailed: "This Mac couldn't transcribe the voice message. Send text instead.",
  newStarted: "Started a new conversation.",
  newFailed: "Couldn't start a new conversation. Try again in a moment.",
  newBusy: "Something is still in progress. Send this again once it finishes, or after stopping it with /stop.",
  photoFailed: "Couldn't receive the photo. Send it again.",
  staleMessage: "This message arrived while the Mac wasn't connected, so it wasn't run. Send it again if you still need it.",
  status: (lines) => [
    lines.mac ? "Mac: Connected" : "Mac: Not connected",
    ...(lines.remoteLocked ? ["Remote access from phones and the web: Locked (turn it back on from your Mac)"] : []),
    `Conversation: ${lines.mainBusy ? "Replying" : "Idle"}${lines.queued > 0 ? ` · ${lines.queued} waiting to send` : ""}`,
    ...(lines.question ? ["A question is waiting for your answer."] : []),
    `Pickles: ${lines.running} running · ${lines.waiting} waiting for input`,
  ].join("\n"),
  questionHeading: "Question",
  questionStep: (index, total) => `(${index}/${total})`,
  questionTypeAnswer: "Send your answer as a message.",
  questionPickOrType: "Pick one, or type your own answer as a message.",
  questionPick: "Pick one below.",
  questionPickMany: "Pick any, then tap Submit.",
  questionSubmit: "Submit",
  questionSkip: "Skip",
  questionYes: "Yes",
  questionNo: "No",
  questionAnswered: (summary) => `Answered: ${summary}`,
  questionSkipped: "Skipped.",
  questionClosed: "This question was answered or closed on the Mac.",
  questionStale: "This question has passed.",
  questionRequired: "An answer is required.",
  questionAnswerFailed: "Couldn't send the answer. Tap again.",
  questionUnsupported: "This question can't be answered here. Answer it on the Mac or the web.",
  answerQuestionFirst: "Answer the question above first, or tap Skip.",
  answerWithButtonsFirst: "Answer the question above with its buttons first.",
  notifyCompleted: (title) => `✅ Pickle finished: ${title}`,
  notifyFailed: (title) => `⚠️ Pickle stopped: ${title}`,
  notifyQuestion: (title) => `❓ Pickle is waiting for your answer: ${title}\nAnswer it on the Mac or the web.`,
  inboxItem: (title) => `📬 ${title}`,
  inboxAttachments: (count) => (count === 1 ? "1 attachment" : `${count} attachments`),
  inboxWhere: "It's in Picky's inbox. Ask Picky here to read it to you.",
  alarmRang: (text) => `⏰ ${text}`,
  lockConfirm: [
    "Lock remote access from every phone and browser?",
    "",
    "Every phone and browser connected to this Mac disconnects right away and can't be used until it's turned back on from your Mac. Their connections aren't removed. Telegram keeps working.",
  ].join("\n"),
  lockButton: "Lock",
  lockCancelButton: "Cancel",
  locked: "Locked remote access from phones and the web. It can be turned back on only in Picky Hub > Remote access on your Mac.",
  lockedUnsaved: "Locked remote access from phones and the web, but couldn't save it on your Mac. It may unlock if the Mac restarts, so check Picky Hub > Remote access on your Mac.",
  lockAlready: "Remote access from phones and the web is already locked. It can be turned back on only in Picky Hub > Remote access on your Mac.",
  lockCancelled: "Not locked.",
  lockStale: "This confirmation has passed. Send /lock again to lock.",
  lockWebOff: "Remote access from phones and the web is off, so there's nothing to lock.",
  lockUnavailable: "Picky on your Mac is older than this feature, so it can't be locked right now. Turn remote access off on the Mac or update Picky.",
  lockFailed: "Couldn't lock. Send it again.",
  unlockMacOnly: "Remote access can be turned back on only in Picky Hub > Remote access on your Mac.",
  remoteLockedElsewhere: "🔒 Remote access from phones and the web was locked. It can be turned back on only in Picky Hub > Remote access on your Mac. Telegram keeps working.",
  menuStart: "Connect to Picky and get help",
  menuNew: "Start a new conversation",
  menuStatus: "See what's happening",
  menuStop: "Stop the current conversation",
  menuHelp: "See what you can do",
  menuLock: "Lock remote access from phones and the web",
  partLabel: (index, total) => `(${index}/${total})`,
};

export type MessengerCopy = Copy;

const OWN = { ko: forComputer(ko), en: forComputer(en) };

export function messengerCopy(language: MessengerLanguage): MessengerCopy {
  return OWN[language];
}

/** As written, for a Mac. */
export const MESSENGER_COPY = { ko, en };
