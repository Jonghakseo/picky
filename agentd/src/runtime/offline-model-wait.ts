import { connect, isIP } from "node:net";
import type { AssistantMessage, AssistantMessageEvent } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import type { AgentSessionServices } from "@earendil-works/pi-coding-agent";
import { logAgentd, type LogField } from "../local-log.js";

/**
 * Keeps a model request waiting while this Mac is offline instead of failing it.
 *
 * A Pickle that was mid-turn when the lid closed or Wi-Fi dropped used to fail: Pi retries a network error three
 * times within about 14 s (7 s for the main agent), and after a wake Wi-Fi often takes longer than that. Each
 * `streamSimple` call now goes through here. When a request fails with a transport error before any of its output
 * reached the agent loop, and neither the internet nor the model's own host answers, the request waits and is sent
 * again once the network is back. The agent loop sees one slower response, not an error.
 *
 * Output that already reached the agent loop cannot be withdrawn: a second `start` would add a second assistant
 * message to the context. So the leading `start` event is held back until the first content event, and a failure
 * after content passes through to Pi's own retry, whose next attempt comes through here and waits if needed.
 *
 * Requests to a model on this Mac or its local network, and Pi's one-token cache warmers, are left alone.
 * Approach studied from jeffton/batty `src/server/network-recovery.ts` at c1106ef (MIT); no code copied.
 */

type ModelRuntime = AgentSessionServices["modelRuntime"];
type StreamSimple = ModelRuntime["streamSimple"];
type StreamModel = Parameters<StreamSimple>[0];
type StreamOptions = NonNullable<Parameters<StreamSimple>[2]>;

const INSTALLED = Symbol("picky.offlineModelWait");
/** Present on options this module already handles: Pi routes a virtual model by calling `streamSimple` again. */
const HANDLED = Symbol("picky.offlineModelWait.handled");

/** Pauses between connectivity checks while offline; the last one repeats. Short first, for a Mac that just woke. */
export const OFFLINE_RECHECK_MS: readonly number[] = [2_000, 5_000, 10_000, 20_000, 30_000];
const PROBE_TIMEOUT_MS = 3_000;
/** Reached by IP, so a broken DNS server alone does not read as offline. */
const PUBLIC_PROBES: readonly ProbeTarget[] = [{ host: "1.1.1.1", port: 443 }, { host: "8.8.8.8", port: 443 }];

interface ProbeTarget {
  host: string;
  port: number;
}

export interface OfflineModelWaitOptions {
  sessionId: string;
  /** Called once per request when it starts waiting, with the failed attempt's error. */
  onWaiting?: (errorMessage: string) => void;
  /** Whether this Mac can reach the internet or the model's host. Replaced in tests. */
  online?: (model: StreamModel, signal?: AbortSignal) => Promise<boolean>;
  /** Pause between checks; rejects when `signal` aborts. Replaced in tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  log?: (event: string, fields: Record<string, LogField>) => void;
}

export function waitOutOfflineModelRequests(runtime: ModelRuntime | undefined, options: OfflineModelWaitOptions): void {
  if (typeof runtime?.streamSimple !== "function") return;
  const marked = runtime as ModelRuntime & { [INSTALLED]?: true };
  if (marked[INSTALLED]) return;
  marked[INSTALLED] = true;
  const original: StreamSimple = runtime.streamSimple.bind(runtime);
  const online = options.online ?? modelHostReachable;
  const sleep = options.sleep ?? abortableSleep;
  const log = options.log ?? logAgentd;

  runtime.streamSimple = ((model, context, callOptions) => {
    if (callOptions && HANDLED in callOptions) return original(model, context, callOptions);
    if (isCacheWarmRequest(callOptions) || isLocalModelHost(model.baseUrl)) return original(model, context, callOptions);
    const handled = { ...callOptions, [HANDLED]: true } as StreamOptions;
    const signal = callOptions?.signal;
    const output = new AssistantMessageEventStream();
    let last: AssistantMessage | undefined;

    const pump = async (): Promise<void> => {
      let waitingSince: number | undefined;
      for (;;) {
        const attempt = await relayAttempt(original(model, context, handled), output);
        const message = attempt.message;
        last = message;
        const mayWait = !attempt.reachedAgent && message.stopReason === "error" && isTransportFailure(message.errorMessage) && !signal?.aborted;
        if (!mayWait || await online(model, signal)) {
          if (waitingSince !== undefined) log("model request network back", { sessionId: options.sessionId, waitedMs: Date.now() - waitingSince, provider: model.provider, model: model.id });
          attempt.deliver();
          return;
        }
        if (waitingSince === undefined) {
          waitingSince = Date.now();
          log("model request waiting for the network", { sessionId: options.sessionId, provider: model.provider, model: model.id, error: message.errorMessage ?? "" });
          options.onWaiting?.(message.errorMessage ?? "");
        }
        if (!await waitForNetwork(model, signal, online, sleep)) {
          output.push({ type: "error", reason: "aborted", error: abortedMessage(message) });
          return;
        }
      }
    };

    void pump().catch((error: unknown) => {
      // Never leave the agent loop waiting on a stream that will not end.
      const base = last ?? emptyAssistantMessage(model);
      const failed: AssistantMessage = signal?.aborted
        ? abortedMessage(base)
        : { ...base, stopReason: "error", errorMessage: error instanceof Error ? error.message : String(error) };
      output.push({ type: "error", reason: failed.stopReason === "aborted" ? "aborted" : "error", error: failed });
    });
    return output;
  }) as StreamSimple;
}

interface RelayedAttempt {
  /** Some of this attempt's output already reached the agent loop. */
  reachedAgent: boolean;
  message: AssistantMessage;
  /** Sends what was held back (the leading `start`) and the attempt's ending to the agent loop. */
  deliver(): void;
}

/**
 * Forwards one attempt to `output`, holding its leading `start` back until the first content event: a request that
 * fails before then can be sent again without the agent loop seeing two starts. The ending is kept for `deliver`.
 */
async function relayAttempt(attempt: AssistantMessageEventStream, output: AssistantMessageEventStream): Promise<RelayedAttempt> {
  const held: AssistantMessageEvent[] = [];
  let reachedAgent = false;
  let ending: AssistantMessageEvent | undefined;
  for await (const event of attempt) {
    if (event.type === "done" || event.type === "error") {
      ending = event;
      break;
    }
    if (!reachedAgent && event.type === "start") {
      held.push(event);
      continue;
    }
    if (!reachedAgent) {
      reachedAgent = true;
      for (const leading of held.splice(0)) output.push(leading);
    }
    output.push(event);
  }
  const message = await attempt.result();
  return {
    reachedAgent,
    message,
    deliver: () => {
      for (const leading of held) output.push(leading);
      if (ending) output.push(ending);
      else output.end(message);
    },
  };
}

/** False once the request is aborted; true when a check finds the network back. */
async function waitForNetwork(
  model: StreamModel,
  signal: AbortSignal | undefined,
  online: (model: StreamModel, signal?: AbortSignal) => Promise<boolean>,
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>,
): Promise<boolean> {
  for (let check = 0; ; check += 1) {
    try {
      await sleep(OFFLINE_RECHECK_MS[Math.min(check, OFFLINE_RECHECK_MS.length - 1)] ?? 30_000, signal);
    } catch {
      return false;
    }
    if (signal?.aborted) return false;
    if (await online(model, signal)) return true;
  }
}

/**
 * A failure of the connection itself, as Pi's providers word it, as opposed to an answer from the provider. An HTTP
 * status (`429 ...`, `503 ...`) proves the provider answered, so it never counts. Whether the Mac is really offline
 * is decided by a connectivity check afterwards; this only picks the errors worth checking.
 */
export function isTransportFailure(errorMessage: string | undefined): boolean {
  if (!errorMessage) return false;
  const text = errorMessage.replace(/^OAuth refresh failed for [^:\s]+:\s*/i, "").trim();
  if (/^\d{3}\b/.test(text)) return false;
  return /fetch failed|\bterminated\b|connection (?:error|lost|closed|refused)|network (?:error|request failed)|request timed out|socket hang up|other side closed|websocket (?:error|closed)|stream disconnected|\b(?:ENETUNREACH|EHOSTUNREACH|ENETDOWN|ECONNREFUSED|ECONNRESET|ECONNABORTED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|UND_ERR_CONNECT_TIMEOUT|UND_ERR_SOCKET)\b/i.test(text);
}

/**
 * A model served from this Mac or its local network does not need the internet, so waiting for it would only hide
 * a stopped server. Covers loopback, `.local` names, and private, link-local and unique-local addresses.
 */
export function isLocalModelHost(baseUrl: string | undefined): boolean {
  let host: string;
  try {
    host = new URL(baseUrl ?? "").hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return false;
  }
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  const version = isIP(host);
  if (version === 4) return isPrivateIPv4(host);
  return version === 6 && (host === "::1" || /^f[cd]/.test(host) || /^fe[89ab]/.test(host));
}

/** Loopback, the RFC 1918 ranges, and link-local. */
function isPrivateIPv4(host: string): boolean {
  const [a = 0, b = 0] = host.split(".").map(Number);
  if (a === 127 || a === 10) return true;
  if (a === 172) return b >= 16 && b <= 31;
  return (a === 192 && b === 168) || (a === 169 && b === 254);
}

/** Pi's cache warmer asks for one token with retries off; turn and summary requests never do both. */
function isCacheWarmRequest(options: StreamOptions | undefined): boolean {
  return options?.maxTokens === 1 && options.maxRetries === 0;
}

/**
 * Online when any of these accepts a TCP connection: the model's own host, the proxy from the environment, or a
 * public resolver by IP. Including the model's host keeps a network that blocks the public probes from reading as
 * offline while the provider is reachable.
 */
export async function modelHostReachable(model: StreamModel, signal?: AbortSignal): Promise<boolean> {
  const targets = [targetOf(model.baseUrl), proxyTarget(), ...PUBLIC_PROBES].filter((target): target is ProbeTarget => target !== undefined);
  return await new Promise<boolean>((resolve) => {
    let pending = targets.length;
    if (pending === 0) resolve(false);
    for (const target of targets) {
      void tcpConnects(target, signal).then((reached) => {
        pending -= 1;
        if (reached) resolve(true);
        else if (pending === 0) resolve(false);
      });
    }
  });
}

function targetOf(url: string | undefined): ProbeTarget | undefined {
  try {
    const parsed = new URL(url ?? "");
    if (!parsed.hostname) return undefined;
    const port = parsed.port ? Number(parsed.port) : parsed.protocol === "http:" || parsed.protocol === "ws:" ? 80 : 443;
    return { host: parsed.hostname.replace(/^\[|\]$/g, ""), port };
  } catch {
    return undefined;
  }
}

function proxyTarget(): ProbeTarget | undefined {
  const env = process.env;
  return targetOf(env.HTTPS_PROXY ?? env.https_proxy ?? env.ALL_PROXY ?? env.all_proxy);
}

function tcpConnects(target: ProbeTarget, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(false);
      return;
    }
    const socket = connect({ host: target.host, port: target.port });
    const finish = (reached: boolean) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      resolve(reached);
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(false), PROBE_TIMEOUT_MS);
    timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function abortedMessage(base: AssistantMessage): AssistantMessage {
  return { ...base, stopReason: "aborted", errorMessage: "Request was aborted." };
}

function emptyAssistantMessage(model: StreamModel): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "error",
    timestamp: Date.now(),
  } as AssistantMessage;
}
