/**
 * The recording that is sent to a speech service: `BuddyWAVFileBuilder` and `BuddyTranscriptionSilenceGuard`. Whisper-like models write
 * text for a recording without speech, most often the end of a video, so the recording is checked before it is sent and the text after.
 */
export const RECORDED_SAMPLE_RATE = 16_000;

/** Signed 16-bit little-endian mono samples as a WAV file. */
export function wavFile(pcm: Uint8Array, sampleRate = RECORDED_SAMPLE_RATE): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** The samples of a file `wavFile` would have made, or a phone's own (16 kHz, mono, 16 bits). Undefined for any other file. */
export function recordedSamples(file: Buffer): Buffer | undefined {
  const isSame = file.length >= 44 && file.toString("ascii", 0, 4) === "RIFF" && file.toString("ascii", 8, 16) === "WAVEfmt " && file.readUInt16LE(20) === 1 && file.readUInt16LE(22) === 1
    && file.readUInt32LE(24) === RECORDED_SAMPLE_RATE && file.readUInt16LE(34) === 16 && file.toString("ascii", 36, 40) === "data";
  return isSame ? file.subarray(44) : undefined;
}

const WINDOW_SECONDS = 0.02;
/** -50 dBFS: a quiet room stays below, soft speech near the microphone does not. */
const SPEECH_LEVEL = 32_768 * 0.003_162;
/** 100 ms, so a click or a bump of the desk is no speech. */
const SPEECH_WINDOWS = 5;

export function hasSpeechLevel(pcm: Uint8Array, sampleRate = RECORDED_SAMPLE_RATE): boolean {
  const samples = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const count = Math.floor(pcm.byteLength / 2);
  const size = Math.max(1, Math.floor(sampleRate * WINDOW_SECONDS));
  let loud = 0;
  for (let start = 0; start < count; start += size) {
    const end = Math.min(start + size, count);
    let sum = 0;
    for (let index = start; index < end; index += 1) sum += samples.getInt16(index * 2, true) ** 2;
    if (sum / (end - start) < SPEECH_LEVEL ** 2) continue;
    loud += 1;
    if (loud >= SPEECH_WINDOWS) return true;
  }
  return false;
}

/** Compared with the whole text without spaces and punctuation: a request that only contains one of them is kept. */
const SILENCE_PHRASES = new RegExp(`^(?:${[
  "시청(해|하여)?주셔서(정말)?(대단히)?(감사|고맙)(합|습)니다",
  "구독(과|이랑|하고)?좋아요(그리고)?(알림설정(까지)?)?부탁(드립니다|드려요|해요)",
  "다음영상에서(만나요|뵙겠습니다|봐요)",
  "(mbc|kbs|sbs|ytn|jtbc)뉴스[가-힣]{2,4}입니다",
  "thank(s|you)(verymuch|somuch)?forwatching",
  "pleasesubscribe(tomychannel)?",
  "ご視聴ありがとうございました",
  "谢谢(大家)?(收看|观看)",
].join("|")})+$`, "u");

export function isSilencePhrase(transcript: string): boolean {
  return SILENCE_PHRASES.test(transcript.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, ""));
}
