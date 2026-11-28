import { PiTextCompleter } from "../src/runtime/pi-text-completer.js";
import { buildMeetingBriefingPrompt, MEETING_BRIEFING_SYSTEM_PROMPT, MEETING_BRIEFING_TOOL } from "../src/features/meeting-notes/briefing-prompt.js";
import { buildMeetingCandidatesPrompt, CANDIDATE_MAX_TOKENS, MEETING_CANDIDATES_SYSTEM_PROMPT, MEETING_CANDIDATES_TOOL } from "../src/features/meeting-notes/candidates-prompt.js";
import { buildMeetingSummaryPrompt, MEETING_SUMMARY_TOOL, meetingSummarySystemPrompt } from "../src/features/meeting-notes/summary-prompt.js";
import { budgetTranscript, DEFAULT_TRANSCRIPT_TOKEN_BUDGET } from "../src/features/meeting-notes/transcript-budget.js";
import type { MeetingSummaryRequest } from "../src/domain/meeting.js";

// Which language a model answers the meeting prompts in: the notes, the live candidates, and the plain briefing, each
// asked through the product's own prompt builders, tools, and completer, for an English and a Korean meeting. A small
// model wrote English meetings up in other languages (src/features/meeting-notes/language.ts); run this when a model
// bundle's fast model changes or a language rule is reworded.
//
//   pnpm --dir agentd exec tsx scripts/meeting-language-probe.ts openai-codex/gpt-6-luna high 5
//
// It spends real tokens on the account Picky (or Pi) is signed in to: inside a Pickle's shell that is Picky's own
// sign-in (PI_CODING_AGENT_AUTH_PATH), elsewhere Pi's. Nothing is written anywhere.

const [pattern = "openai-codex/gpt-6-luna", thinking = "high", runsText = "3"] = process.argv.slice(2);
const runs = Number(runsText);

const MEETINGS = {
  en: {
    title: "Weekly ops sync",
    attendees: ["Pico Lee", "Ruki Han"],
    transcript: [
      "[00:00] Doki: We just need to settle two things today: the product page shoot schedule and the refund notice wording.",
      "[00:08] Pico: For the shoot, the studio is free next Thursday morning. That's December 3.",
      "[00:15] Doki: Great, let's lock in the morning of the 3rd. I'll put together the list of items to shoot and get it to you by tomorrow.",
      "[00:24] Pico: Okay. And I'll have the props ready by Tuesday.",
      "[00:30] Doki: On the refund notice, a lot of people have told us the current wording is too long. Let's cut it to three lines and put the \"within 7 days\" condition first.",
      "[00:42] Pico: Then could you write the three lines up as plain text? I'll look them over and update the site.",
      "[00:49] Doki: Sure, I'll write up the three-line draft today. Please get it on the site sometime next week.",
      "[00:56] Pico: Will do. Last thing: we got packing box quotes from three places, and we need to pick one by Wednesday.",
      "[01:06] Doki: I'll compare them and let you know Wednesday morning.",
    ].join("\n"),
  },
  ko: {
    title: "주간 운영 회의",
    attendees: ["이피코", "한루키"],
    transcript: [
      "[00:00] 도키: 오늘은 두 가지만 정하면 돼요. 상세 페이지 촬영 일정이랑 환불 안내 문구요.",
      "[00:08] 피코: 촬영은 스튜디오가 다음 주 목요일 오전에 비어 있어요. 12월 3일이에요.",
      "[00:15] 도키: 좋아요, 3일 오전으로 확정하죠. 촬영할 품목 목록은 제가 정리해서 내일까지 보낼게요.",
      "[00:24] 피코: 네. 소품은 제가 화요일까지 준비할게요.",
      "[00:30] 도키: 환불 안내는 지금 문구가 너무 길다는 말이 많아요. 세 줄로 줄이고 \"7일 이내\" 조건을 맨 앞에 두죠.",
      "[00:42] 피코: 그럼 세 줄 초안을 글로 써 주실래요? 제가 보고 사이트에 반영할게요.",
      "[00:49] 도키: 네, 오늘 중으로 세 줄 초안을 쓸게요. 다음 주 안에 사이트에 올려 주세요.",
      "[00:56] 피코: 알겠어요. 마지막으로 포장 박스 견적이 세 군데서 왔는데, 수요일까지 한 곳을 골라야 해요.",
      "[01:06] 도키: 제가 비교해서 수요일 오전에 알려 드릴게요.",
    ].join("\n"),
  },
} as const;
type Language = keyof typeof MEETINGS;
type Kind = "notes" | "candidates" | "briefing";

/** A rough guess, enough to tell a Korean, English, Spanish, Russian, or Japanese answer apart. */
function guess(text: string): string {
  const withoutNames = text.replace(/Pico Lee|Ruki Han|Doki|Pico|Ruki/g, "");
  if (/[\uac00-\ud7a3]/.test(text)) return /(?:[A-Za-z]{3,}\s+){3}/.test(withoutNames) ? "ko+en" : "ko";
  if (/[\u0400-\u04ff]/.test(text)) return "ru";
  if (/[\u3040-\u30ff]/.test(text)) return "ja";
  if (/[\u4e00-\u9fff]/.test(text)) return "zh";
  const words: string[] = text.toLowerCase().match(/[a-záéíóúñü']+/g) ?? [];
  const count = (list: string[]): number => words.filter((word) => list.includes(word)).length;
  const english = count(["the", "and", "to", "of", "for", "by", "will", "on", "is"]);
  const spanish = count(["el", "la", "de", "que", "se", "para", "los", "las", "del", "y", "una"]);
  if (english === 0 && spanish === 0) return "other";
  return english >= spanish ? "en" : "es";
}

async function ask(completer: PiTextCompleter, kind: Kind, language: Language): Promise<{ named: string; text: string }> {
  const meeting = MEETINGS[language];
  if (kind === "notes") {
    const request: MeetingSummaryRequest = { meetingId: "probe", title: meeting.title, attendees: [...meeting.attendees], transcript: meeting.transcript, keptActions: [] };
    const reply = JSON.parse(await completer.complete({
      system: meetingSummarySystemPrompt(request),
      prompt: buildMeetingSummaryPrompt(request, budgetTranscript(request.transcript, DEFAULT_TRANSCRIPT_TOKEN_BUDGET), []),
      tool: MEETING_SUMMARY_TOOL,
    })) as { language?: string; summary?: string; decisions?: string[]; actions?: Array<{ title?: string }> };
    return { named: reply.language ?? "", text: [reply.summary ?? "", ...(reply.decisions ?? []), ...(reply.actions ?? []).map((action) => action.title ?? "")].join(" | ") };
  }
  if (kind === "candidates") {
    const reply = JSON.parse(await completer.complete({
      system: MEETING_CANDIDATES_SYSTEM_PROMPT,
      prompt: buildMeetingCandidatesPrompt({ meetingId: "probe", title: meeting.title, attendees: [...meeting.attendees], recent: meeting.transcript, known: [] }),
      maxTokens: CANDIDATE_MAX_TOKENS,
      tool: MEETING_CANDIDATES_TOOL,
    })) as { language?: string; candidates?: Array<{ title?: string }> };
    return { named: reply.language ?? "", text: (reply.candidates ?? []).map((candidate) => candidate.title ?? "").join(" | ") };
  }
  const reply = JSON.parse(await completer.complete({
    system: MEETING_BRIEFING_SYSTEM_PROMPT,
    prompt: buildMeetingBriefingPrompt({ meetingId: "probe", title: meeting.title, start: "2026-12-03T10:00:00+09:00", attendees: [...meeting.attendees], pastMeetings: [] }, []),
    maxTokens: 2000,
    tool: MEETING_BRIEFING_TOOL,
  })) as { language?: string; body?: string };
  return { named: reply.language ?? "", text: (reply.body ?? "").replace(/\s+/g, " ") };
}

async function main(): Promise<void> {
  const completer = (kind: Kind): PiTextCompleter => new PiTextCompleter({
    cwd: process.cwd(),
    modelSelection: () => ({ pattern, thinking: thinking as never }),
    maxTokensCap: kind === "candidates" ? CANDIDATE_MAX_TOKENS : "model",
  });
  console.log(`model=${pattern} thinking=${thinking} runs=${runs}`);
  let wrong = 0;
  for (const kind of ["notes", "candidates", "briefing"] as const) {
    for (const language of ["en", "ko"] as const) {
      const tally: Record<string, number> = {};
      for (let run = 0; run < runs; run += 1) {
        try {
          const { named, text } = await ask(completer(kind), kind, language);
          const got = guess(text);
          tally[got] = (tally[got] ?? 0) + 1;
          if (got !== language) wrong += 1;
          console.log(`  ${kind} ${language} #${run + 1} [${named}] ${got}: ${text.slice(0, 100)}`);
        } catch (error) {
          tally.error = (tally.error ?? 0) + 1;
          wrong += 1;
          console.log(`  ${kind} ${language} #${run + 1} ERROR ${error instanceof Error ? error.message.slice(0, 200) : String(error)}`);
        }
      }
      console.log(`${kind} for a ${language} meeting: ${JSON.stringify(tally)}`);
    }
  }
  console.log(wrong === 0 ? "Every answer came back in the meeting's language." : `${wrong} answer(s) were not in the meeting's language.`);
  process.exitCode = wrong === 0 ? 0 : 1;
}

await main();
