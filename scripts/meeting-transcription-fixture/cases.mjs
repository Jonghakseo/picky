// The cases the Mac app's transcription rules answer (main.swift) and the client's port is compared with
// (web/client-core/src/meeting-transcription/swift-answers.test.ts). Written with a fixed seed: the same on every run.
let seed = 20261225;
const random = () => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const upTo = (count) => Math.floor(random() * count);
const several = (count, make) => Array.from({ length: count }, (_, index) => make(index));

/** Loudness as [frames, dB] stretches; `longest` in seconds, null for Groq's own limit. */
const plans = [
  { stretches: [], longest: null },
  { stretches: [[6_000, -80]], longest: null },
  { stretches: [[1_000, -80], [4_000, -20], [1_000, -80]], longest: null },
  { stretches: [[48_000, -20]], longest: null },
  { stretches: [[48_001, -20]], longest: null },
  { stretches: [[47_700, -20], [10, -80], [52_290, -20]], longest: null },
  { stretches: [[1, -20], [700, -80], [1, -44.9], [700, -45]], longest: 30 },
  ...several(40, () => ({ stretches: several(1 + upTo(12), () => [1 + upTo(400), -90 + upTo(80)]), longest: 1 + upTo(90) })),
];

/** Lines and turns that overlap, leave holes, and tie: every time is a multiple of 100 or 250 ms within half a minute. */
function voices() {
  const step = random() < 0.5 ? 100 : 250;
  const speakers = [["me", "them"], ["me"], [null], ["me", "them", null]][upTo(4)];
  let at = 0;
  const lines = several(1 + upTo(5), (line) => {
    const start = at;
    const words = several(random() < 0.2 ? 0 : 1 + upTo(7), (word) => {
      const from = at;
      at += upTo(12) * step;
      return { startMs: from, endMs: at, text: random() < 0.05 ? " " : `${word ? " " : ""}w${line}${word}` };
    });
    if (words.length === 0) at += (1 + upTo(20)) * step;
    const end = at;
    at += upTo(8) * step;
    return { startMs: start, endMs: end, speaker: speakers[upTo(speakers.length)], suspect: random() < 0.2, text: words.map(({ text }) => text).join("") || `line ${line}`, words };
  });
  const turns = several(upTo(8), () => {
    const startMs = upTo(Math.max(1, at / step)) * step;
    return { startMs, endMs: startMs + (1 + upTo(30)) * step, voice: upTo(4) };
  });
  return { lines, turns };
}

const minutes = (count) => count * 60;
/** Seconds since the start, and when a meeting asks to send `seconds`. */
const budgets = [
  { used: [], now: 0, seconds: 5_100 },
  { used: [[0, 2_000, "meeting"], [600, 2_800, "meeting"]], now: 1_200, seconds: 4_800 },
  { used: [[0, 5_000, "dictation"], [0, 2_200, "meeting"]], now: 0, seconds: 10 },
  { used: [[0, 4_800, "meeting"], [4_000, 4_800, "meeting"], [8_000, 4_800, "meeting"], [12_000, 4_800, "meeting"], [16_000, 2_400, "meeting"]], now: 19_700, seconds: 10 },
  ...several(40, () => {
    let at = 0;
    const used = several(upTo(9), () => [at += minutes(upTo(300)), 10 + upTo(2_400), random() < 0.5 ? "meeting" : "dictation"]);
    return { used, now: at + minutes(upTo(90)), seconds: 10 + upTo(4_900) };
  }),
];

const names = ["김피키", "Picky", "picky", " 오르빗랩 ", "", "Café Noir", "👩‍💻 데브", "A", "whisper-large-v3"];
const vocabularies = [[], ["", "  "], names, [...names, ...several(200, (index) => `참석자 ${index}번 홍길동`)], several(120, (index) => `term${index}`)];

const segment = (start, end, text, more = {}) => ({ start, end, text, ...more });
const verbose = [
  { offset: 100, seconds: 12.5, body: { text: "x", segments: [segment(0, 3.4, " 안녕하세요", { no_speech_prob: 0.01 }), segment(3.4, 8.25, " 가격표 보내드릴게요", { no_speech_prob: 0.2 }), segment(8.25, 10, "   "), segment(10, 12.5, " 시청해주셔서 감사합니다", { no_speech_prob: 0.93 })] } },
  { offset: 0, seconds: 11, body: { segments: [[0.1, -0.35, 1.4], [0.1, -1.3, 1.4], [0.1, -0.4, 2.9], [0.6, -1, 2.4], [0.61, null, null]].map(([no_speech_prob, avg_logprob, compression_ratio], index) => segment(index, index + 1, `line ${index}`, { no_speech_prob, avg_logprob, compression_ratio })) } },
  { offset: 4_770.7, seconds: 5, body: { text: " 안녕하세요" } },
  { offset: 1.2345, seconds: 5, body: { text: "", segments: [segment(2, 1, "backwards"), segment(-3, 0.0005, "before")] } },
  { offset: 0, seconds: 5, body: { text: " " } },
];

const plan = ["0.0-600.0", "600.0-1200.5", "1200.5-1800.0"];
const ends = [597_000, 4_000];
const progress = [
  ...[0, 1, 2, 3, 4].map((finishedChunks) => ({ plan, finishedChunks, ends })),
  { plan: [], finishedChunks: 1, ends }, { plan: ["garbage"], finishedChunks: 1, ends }, { plan: [], finishedChunks: 1, ends: [] },
];

const levels = [undefined, -100, -50.1, -50, -44, -20, -14, -13.9].flatMap((system) => [undefined, -100, -50.1, -50, -44, -20, -14, -13.9].map((mic) => ({ system: system ?? null, mic: mic ?? null })));

console.log(JSON.stringify({ plans, voices: several(150, voices), budgets, vocabularies, verbose, progress, levels }));
