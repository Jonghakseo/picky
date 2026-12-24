/** Random conversations for the talk machine, and texts for the rules of the speech services (`contracts/voice/README.md`, "Generated sequences"). */
import type { PureCase } from "../../interaction/scenario/generate-pure";
import { written } from "../../interaction/scenario/canonical";
import { Random } from "../../interaction/scenario/random";
import { httpProblem, identityOf, parseRateLimit, rateLimitMessage } from "../provider-errors";
import { hasSpeechLevel, isSilencePhrase } from "../speech-audio";
import { speechRequest } from "../speech-services";
import { readingSeconds } from "../speech-voice";
import type { TalkInput } from "../talk-machine";
import { INITIAL_TALK_STATE, reduceTalk } from "../talk-machine";
import { azureMissing, azureURL, parseAzureEndpoint, parseBaseURL, serviceURL, speechChoice } from "../voice-settings";
import { keyterms } from "../vocabulary";

function talkInput(random: Random, turn: number, index: number): TalkInput {
  const near = (value: number): number => value + random.pick([0, 0, 0, 0, 0, 1, -1]);
  const kind = random.pick(["text", "text", "text", "text", "done", "error"] as const);
  const chunk = { generation: near(1), turn: near(turn), index: near(index), kind, text: random.pick([" 답입니다. ", "Yes.", "", undefined]) };
  const heard = { text: random.pick(["그래", "  ", " stop "]), startMs: random.below(5_000), endMs: random.below(5_000), typed: random.chance(0.3) };
  const inputs: readonly (readonly [weight: number, input: TalkInput])[] = [
    [1, { type: "start", generation: 1, turn, replyPending: random.chance(0.5) }],
    [1, { type: "pauseRequested" }],
    [2, { type: "resumeRequested", turn: near(turn), replyPending: random.chance(0.5) }],
    [0.3, { type: "stopRequested" }],
    [9, { type: "reply", chunk }],
    [5, { type: "sentenceStarted" }],
    [4, { type: "sentenceEnded", played: random.chance(0.8) }],
    [1, { type: "sentenceCut" }],
    [3, { type: "userBegan" }],
    [4, { type: "userEnded", ...(random.chance(0.8) ? { heard } : {}) }],
  ];
  let left = random.next() * inputs.reduce((sum, [weight]) => sum + weight, 0);
  return (inputs.find(([weight]) => (left -= weight) < 0) ?? inputs[0])[1];
}

export function talkCase(seed: number): PureCase {
  const random = new Random(seed);
  const steps: { readonly at: number; readonly input: TalkInput }[] = [{ at: 0, input: { type: "start", generation: 1, turn: 0, replyPending: random.chance(0.5) } }];
  const answers: string[] = [];
  let state = INITIAL_TALK_STATE;
  let at = 0;
  for (let step = 0; step < 40; step += 1) {
    if (step > 0) {
      at += random.below(900);
      steps.push({ at, input: talkInput(random, state.turn, state.nextIndex) });
    }
    const transition = reduceTalk(state, steps[step].input, steps[step].at);
    ({ state } = transition);
    const { nextIndex: _, ...visible } = state;
    answers.push(written({ ...visible, effects: transition.effects }));
  }
  return { input: { machine: "talk", steps }, answers };
}

const SILENCE = ["시청해 주셔서 감사합니다.", "시청하여주셔서 정말 고맙습니다", "구독과 좋아요 그리고 알림설정까지 부탁드려요!", "다음 영상에서 만나요", "MBC 뉴스 이덕영입니다.", "Thank you for watching!", "Thanks so much for watching", "Please subscribe to my channel", "ご視聴ありがとうございました", "谢谢大家收看"];
const SPOKEN = ["영상 끝에", "문구를 넣어 줘", "오늘 일정", "", "…", "Picky", "é", "①"];
const TERMS = ["Picky", "picky ", "피클", "Next.js", "", "K8s", "뽀모도로", "İstanbul"];
const BASES = ["https://api.openai.com", "https://api.openai.com/", "http://localhost:5050/v1", "http://localhost:5050/v1/", "https://proxy.test/api/v1", "https://proxy.test/v1/api", " https://proxy.test ", "", "  ", "not a url", "/v1", "https://"];
const AZURES = [
  "https://res.openai.azure.com/openai/deployments/whisper-stt/audio/transcriptions?api-version=2024-02-01", "https://res.openai.azure.com/openai/deployments/tts/audio/speech?api-version=2025-04-01-preview",
  "https://res.openai.azure.com/openai/deployments/whisper%20stt/audio/transcriptions/?ignored=true&API-Version=2024-02-01&extra=1", "https://res.openai.azure.com", "https://res.openai.azure.com/",
  "https://gate.test/base/OpenAI/Deployments/a/Audio/Speech", "https://res.openai.azure.com/openai/deployments/a/chat/completions?api-version=1", " ", "res.openai.azure.com",
];
const LIMIT_BODIES = [
  "", "{\"error\":{\"message\":\"Rate limit reached on requests per day (RPD): Limit 100. Please try again in 2m59.5s.\"}}", "on seconds of audio per hour (ASH): Limit 7200. Please try again in 6m31.2s.",
  "seconds of audio per day", "Rate limit on requests per min (RPM). Please try again in 120ms", "{\"code\":\"insufficient_quota\"}", "try again in 1h2m.", "try again in soon", "audio per hour",
];
const RETRY = [undefined, "170", "2.5", "0", "-3", "inf", "99999999999999999999", "Fri, 15 Jan 2027 08:01:00 GMT", "soon", " 7200 ", "7199"];
const FAILURES = ["", "  ", "upstream down", "Authorization: Bearer abc.def", "{\"apiKey\":\"secret value\",\"detail\":\"no\"}", "Incorrect API key provided: sk-abcdefghijklmnopqrstuvwxyz", "token=abc, then", "x".repeat(230), "가".repeat(201), "/Users/someone/file"];

function rateLimitCase(random: Random): { readonly base: string; readonly headers: Record<string, string>; readonly body: string } {
  const headers = {
    "retry-after": random.pick(RETRY),
    "x-ratelimit-remaining-requests": random.pick([undefined, "0", "3"]),
    "x-ratelimit-limit-requests": random.maybe(0.5, () => "100"),
    "x-ratelimit-reset-requests": random.pick([undefined, "2m59.5s", "7.66s", "x"]),
  };
  const present = Object.entries(headers).filter((entry): entry is [string, string] => entry[1] !== undefined);
  return { base: random.pick(["https://api.openai.com", "https://api.groq.com/openai", "https://proxy.example.com"]), headers: Object.fromEntries(present), body: random.pick(LIMIT_BODIES) };
}

const NOW = new Date(1_800_000_000_000);

/** The harness has no catalog: a message there is its key and arguments. */
function asKey(message: string): string {
  const [service] = message.split(" speech recognition hit its usage limit");
  const [, amount, unit] = /in about (\d+) (hr|min)/.exec(message) ?? [];
  const key = { none: "dictation.rateLimited", hr: "dictation.rateLimited.retryHours", min: "dictation.rateLimited.retryMinutes" }[unit ?? "none"];
  return [key, service, amount].filter((part) => part !== undefined).join("|");
}

function limitAnswer({ base, headers, body }: ReturnType<typeof rateLimitCase>): string {
  const service = identityOf(new URL(base));
  const { kind, retryAfter, headers: summary } = parseRateLimit(new Headers(headers), body, service, NOW);
  return written({ log: service.logName, name: service.displayName, kind, retryAfter, headers: summary, message: asKey(rateLimitMessage("en", service.displayName, retryAfter)) });
}

function azureAnswer(text: string): string {
  const heard = parseAzureEndpoint(text, "transcriptions");
  const parsed = parseAzureEndpoint(text, "speech");
  const spoken = { ...parsed, apiVersion: parsed.apiVersion ?? "2025-04-01-preview" };
  return written({
    transcriptions: { url: azureURL(heard, "audio/transcriptions"), missing: azureMissing(heard, true) },
    speech: { url: azureURL(spoken, "audio/speech"), missing: azureMissing(spoken, false) },
  });
}

function elevenLabsAnswer({ voice, model, format }: { readonly voice: string; readonly model: string; readonly format: string }): string {
  const settings = { ttsEnabled: true, ttsProvider: "elevenLabs", elevenLabsTTSVoiceID: voice, elevenLabsTTSModel: model, elevenLabsTTSOutputFormat: format, elevenLabsTTSBaseURL: "" } as Parameters<typeof speechChoice>[0];
  const choice = speechChoice(settings);
  if (choice.service !== "elevenLabs") throw new Error("not ElevenLabs");
  return written(speechRequest(choice, "k", "x").url);
}

export function servicesCase(seed: number): PureCase {
  const random = new Random(seed);
  const phrase = (): string => random.times(1 + random.below(3), () => random.pick(random.chance(0.7) ? SILENCE : SPOKEN)).join(random.pick([" ", "", "\n"]));
  const recording = () => {
    const samples = random.times(random.below(180), () => 0).map((_, index) => Math.round(Math.sin(index) * random.pick([0, 80, 145, 160, 9_000])));
    return { samples, sampleRate: random.pick([1_000, 500]) };
  };
  const vocabulary = () => ({
    text: random.times(random.below(50), () => random.pick([...TERMS, `t${random.below(60)}`])).join(random.pick([",", "，", "、", ";", "\n", " , "])),
    includes: random.chance(0.6), name: random.pick(["Picky", " 루미 ", ""]), context: random.times(random.below(8), () => random.pick(TERMS)),
  });
  const input = {
    machine: "services",
    transcripts: random.times(6, phrase),
    recordings: random.times(4, recording),
    vocabularies: random.times(3, vocabulary),
    limits: random.times(6, () => rateLimitCase(random)),
    failures: random.times(3, () => ({ status: random.pick([400, 401, 500]), body: random.times(1 + random.below(2), () => random.pick(FAILURES)).join(" ") })),
    bases: random.times(3, () => random.pick(BASES)),
    azures: random.times(3, () => random.pick(AZURES)),
    elevenLabs: random.times(3, () => ({ voice: random.pick(["voice-ko", "a b"]), model: random.pick(["eleven_v4", " Eleven_V4 ", "eleven_turbo_v2", "eleven_v3"]), format: random.pick(["mp3_44100_128", "pcm_16000", "PCM_44100", "pcm_11025", " "]) })),
    replies: random.times(3, () => " 답👩‍💻é".repeat(random.below(30))),
  };
  const answers = [
    ...input.transcripts.map((text) => written(isSilencePhrase(text))),
    ...input.recordings.map(({ samples, sampleRate }) => written(hasSpeechLevel(new Uint8Array(Int16Array.from(samples).buffer), sampleRate))),
    ...input.vocabularies.map(({ text, includes, name, context }) => written(keyterms({ agentName: name, contextTerms: context }, { sttVocabulary: text, sttIncludesContextTerms: includes }))),
    ...input.limits.map(limitAnswer),
    ...input.failures.map(({ status, body }) => written(httpProblem("OpenAI", status, body).message)),
    ...input.bases.map((text) => { const base = parseBaseURL(text); return base ? written(serviceURL(base, "v1/audio/speech").href) : written("nil"); }),
    ...input.azures.map(azureAnswer),
    ...input.elevenLabs.map(elevenLabsAnswer),
    ...input.replies.map((text) => written(readingSeconds(text))),
  ];
  return { input, answers };
}
