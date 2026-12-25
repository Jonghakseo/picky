/**
 * Edge Read Aloud through the primary daemon's own HTTP route (`agentd/src/server.ts`): `EdgeTTSSpeechPlaybackProvider` and
 * `EdgeTTSVoiceCatalogClient`. The daemon talks to Microsoft; this client never does.
 */
import { readFile, stat } from "node:fs/promises";
import { z } from "zod";
import { connectionInfoPath } from "@src/connection-info-store";
import type { Log } from "../log";
import type { VoiceRequest } from "./http";
import { isSuccess, readAll, sendRequest } from "./http";
import type { Player, Sound } from "./player";
import type { Clock } from "./ports";
import { problemFields, VoiceProblem } from "./provider-errors";
import type { SpeechListener, SpeechVoice } from "./speech-voice";

export interface EdgeEndpoint {
  readonly base: URL;
  readonly token: string;
}

const ConnectionSchema = z.object({ url: z.string(), token: z.string().min(1), primaryHttpUrl: z.string().optional() });
const HTTP_SCHEMES: Readonly<Record<string, string>> = { "ws:": "http:", "http:": "http:", "wss:": "https:", "https:": "https:" };

function unavailable(): VoiceProblem {
  return new VoiceProblem("notConfigured", "Picky's connection information for Edge speech playback is unavailable.");
}

/** The primary's own address when the Host names one: the Host answers plain HTTP with 426. The token goes to this computer only. */
export function edgeEndpoint(connection: unknown): EdgeEndpoint {
  const parsed = ConnectionSchema.safeParse(connection);
  const address = parsed.data?.primaryHttpUrl ?? parsed.data?.url;
  if (!parsed.data || address === undefined || !URL.canParse(address)) throw unavailable();
  const { protocol, hostname, port } = new URL(address);
  const scheme = HTTP_SCHEMES[protocol];
  if (scheme === undefined || !["127.0.0.1", "[::1]"].includes(hostname)) throw unavailable();
  return { base: new URL(`${scheme}//${hostname}:${port}`), token: parsed.data.token };
}

/** Read for every request: a restarted Host has another port and token. */
export async function readEdgeEndpoint(supportDir: string): Promise<EdgeEndpoint> {
  const path = connectionInfoPath(supportDir);
  let text: string;
  try {
    // Windows keeps the file private by its access list, which the mode does not show.
    if (process.platform !== "win32" && ((await stat(path)).mode & 0o077) !== 0) throw new VoiceProblem("notConfigured", "Edge speech playback is unavailable because Picky's connection file permissions are unsafe.");
    text = await readFile(path, "utf8");
  } catch (error) {
    throw error instanceof VoiceProblem ? error : unavailable();
  }
  try {
    return edgeEndpoint(JSON.parse(text));
  } catch {
    throw unavailable();
  }
}

export interface EdgeVoiceOptions {
  readonly voice: string;
  readonly endpoint: () => Promise<EdgeEndpoint>;
  readonly player: Player;
  readonly clock: Clock;
  readonly log: Log;
}

const SPEECH_TIMEOUT_SECONDS = 35;
const LIST_TIMEOUT_SECONDS = 15;
const WARM_INTERVAL_SECONDS = 10;
const PREFETCHES = 3;

function edgeRequest({ base, token }: EdgeEndpoint, path: string, body?: Readonly<Record<string, string>>): VoiceRequest {
  const headers = { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) };
  return { url: new URL(path, base).href, method: body ? "POST" : "GET", headers, ...(body ? { body: JSON.stringify(body) } : {}), timeoutSeconds: body ? SPEECH_TIMEOUT_SECONDS : LIST_TIMEOUT_SECONDS };
}

/** The daemon's answer, whose text is never shown: only its number. */
async function answerOf(request: VoiceRequest, signal: AbortSignal): Promise<Buffer> {
  const response = await sendRequest(request, signal);
  const body = await readAll(response);
  if (!isSuccess(response)) throw new VoiceProblem("http", `The Edge speech service failed with HTTP ${response.status}.`, response.status);
  return body;
}

interface Synthesis {
  readonly audio: Promise<Buffer>;
  readonly control: AbortController;
}

export class EdgeVoice implements SpeechVoice {
  readonly isIncremental = true;
  private active?: { readonly control: AbortController; sound?: Sound };
  private readonly prefetched = new Map<string, Synthesis>();
  private warmedAt?: number;

  constructor(private readonly options: EdgeVoiceOptions) {}

  speak(text: string, listener: SpeechListener): boolean {
    const words = text.trim();
    // Out of the store before the stop empties it.
    const prefetched = this.prefetched.get(words);
    this.prefetched.delete(words);
    this.stop();
    if (words === "") return false;
    const { audio, control } = prefetched ?? this.synthesize(words);
    const { player, log } = this.options;
    const active: NonNullable<EdgeVoice["active"]> = { control };
    this.active = active;
    const finish = (isSaid: boolean): void => {
      if (this.active !== active) return;
      this.active = undefined;
      listener.over(isSaid);
    };
    audio.then(
      (data) => {
        if (this.active !== active) return;
        listener.synthesized?.("edge");
        active.sound = player.play({ encoding: "mp3" }, { started: () => listener.started?.("edge"), over: finish });
        active.sound.write(data);
        active.sound.end();
      },
      (error: unknown) => {
        if (this.active === active) log("ttsRequestFailed", { provider: "edge", ...problemFields(error) });
        finish(false);
      },
    );
    return true;
  }

  prefetch(text: string): void {
    const words = text.trim();
    if (words === "" || this.prefetched.has(words)) return;
    const [oldest] = this.prefetched;
    if (this.prefetched.size >= PREFETCHES && oldest) {
      oldest[1].control.abort();
      this.prefetched.delete(oldest[0]);
    }
    this.prefetched.set(words, this.synthesize(words));
  }

  /** The daemon opens its connection to Edge, which the first sentence would otherwise wait for. */
  warm(): void {
    const { clock, endpoint, voice, log } = this.options;
    if (this.warmedAt !== undefined && clock.now() - this.warmedAt < WARM_INTERVAL_SECONDS) return;
    this.warmedAt = clock.now();
    endpoint()
      .then((target) => answerOf(edgeRequest(target, "/v1/edge-tts/warm", { voice }), new AbortController().signal))
      .catch((error: unknown) => log("ttsWarmFailed", { provider: "edge", ...problemFields(error) }));
  }

  setReply(): void {}

  stop(): void {
    const { active } = this;
    this.active = undefined;
    active?.control.abort();
    active?.sound?.stop();
    for (const { control } of this.prefetched.values()) control.abort();
    this.prefetched.clear();
  }

  private synthesize(input: string): Synthesis {
    const { endpoint, voice } = this.options;
    const control = new AbortController();
    const audio = endpoint().then(async (target) => {
      const request = edgeRequest(target, "/v1/edge-tts/speech", { input, voice });
      const data = await answerOf({ ...request, headers: { ...request.headers, Accept: "audio/mpeg" } }, control.signal);
      if (data.length === 0) throw new VoiceProblem("noAudio", "The Edge speech service returned no audio to play.");
      return data;
    });
    // Its reader may come later or never.
    audio.catch(() => {});
    return { audio, control };
  }
}

const VoicesSchema = z.object({ voices: z.array(z.object({ shortName: z.string(), locale: z.string(), gender: z.string(), friendlyName: z.string() })) });
export type EdgeVoiceInfo = z.infer<typeof VoicesSchema>["voices"][number];

function byCodeUnits(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** For the voice picker in Settings: by locale, then by name. */
export async function listEdgeVoices(endpoint: () => Promise<EdgeEndpoint>, signal: AbortSignal): Promise<EdgeVoiceInfo[]> {
  const body = await answerOf(edgeRequest(await endpoint(), "/v1/edge-tts/voices"), signal);
  const { voices } = VoicesSchema.parse(JSON.parse(body.toString("utf8")));
  return voices.sort((left, right) => byCodeUnits(left.locale, right.locale) || byCodeUnits(left.friendlyName, right.friendlyName));
}
