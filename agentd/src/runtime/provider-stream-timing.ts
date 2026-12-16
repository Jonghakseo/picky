import type { AgentSessionServices } from "@earendil-works/pi-coding-agent";
import { logAgentd, type LogField } from "../local-log.js";
import { isCacheWarmRequest } from "./cache-warm-request.js";
import type { ModelRequestPhase } from "./types.js";

/**
 * Logs how long each model request waited for its first provider event and the longest silence between two
 * events afterwards. Pi detects a dead provider stream only through its idle timeout, which restarts on every raw
 * provider event, so the spread of these two numbers across real requests is what a safe timeout has to exceed.
 *
 * One line per `streamSimple` call, written when the request settles. Pi's cache warmer calls the same model
 * runtime with the same callbacks, so the call's own options attribute each event to its request and warm-up
 * calls are labelled rather than mixed into turn requests.
 */

type ModelRuntime = AgentSessionServices["modelRuntime"];
type StreamSimple = ModelRuntime["streamSimple"];
type StreamOptions = NonNullable<Parameters<StreamSimple>[2]>;
type StreamModel = Parameters<StreamSimple>[0];

const INSTRUMENTED = Symbol("picky.providerStreamTiming");
/** Present on options this module already wraps: Pi routes a virtual model by calling `streamSimple` again. */
const TRACKED_OPTIONS = Symbol("picky.providerStreamTiming.tracked");

export interface ProviderStreamTimingOptions {
  sessionId: string;
  now?: () => number;
  log?: (event: string, fields: Record<string, LogField>) => void;
  /**
   * Called as a turn request (never a cache warm) starts, sees its first provider event, and settles, so the
   * session can attribute it to the turn it belongs to. `elapsedMs` is measured from the request's start.
   */
  onRequestPhase?: (phase: { requestId: string; phase: ModelRequestPhase; elapsedMs?: number; stopReason?: string }) => void;
}

export function instrumentProviderStreamTiming(runtime: ModelRuntime | undefined, options: ProviderStreamTimingOptions): void {
  if (typeof runtime?.streamSimple !== "function") return;
  const marked = runtime as ModelRuntime & { [INSTRUMENTED]?: true };
  if (marked[INSTRUMENTED]) return;
  marked[INSTRUMENTED] = true;
  // Monotonic, like the debug trace records these durations end up beside.
  const now = options.now ?? (() => performance.now());
  const log = options.log ?? logAgentd;
  const original: StreamSimple = runtime.streamSimple.bind(runtime);
  let requestCount = 0;

  runtime.streamSimple = ((model, context, callOptions) => {
    if (callOptions && TRACKED_OPTIONS in callOptions) return original(model, context, callOptions);
    const startedAt = now();
    const purpose = isCacheWarmRequest(callOptions) ? "cacheWarm" : "request";
    requestCount += 1;
    const requestId = `model#${requestCount}`;
    const listener = purpose === "request" ? options.onRequestPhase : undefined;
    // Diagnostics must never break the request they observe.
    const phase = listener ? (update: Parameters<typeof listener>[0]) => { try { listener(update); } catch { /* ignored */ } } : undefined;
    phase?.({ requestId, phase: "started" });
    let lastEventAt: number | undefined;
    let firstEventMs: number | undefined;
    let maxGapMs = 0;
    let events = 0;
    let eventModel: StreamModel | undefined;
    const callerCallback = callOptions?.onProviderStreamEvent;
    const tracked: StreamOptions = {
      ...callOptions,
      [TRACKED_OPTIONS]: true,
      onProviderStreamEvent: (data, streamModel) => {
        const at = now();
        if (lastEventAt === undefined) {
          firstEventMs = at - startedAt;
          phase?.({ requestId, phase: "firstEvent", elapsedMs: firstEventMs });
        } else maxGapMs = Math.max(maxGapMs, at - lastEventAt);
        lastEventAt = at;
        events += 1;
        eventModel = streamModel;
        return callerCallback?.(data, streamModel);
      },
    } as StreamOptions;
    const stream = original(model, context, tracked);
    void stream.result().then(
      (message) => report(message.stopReason),
      () => report("rejected"),
    );
    return stream;

    function report(stopReason: string): void {
      const reported = eventModel ?? model;
      const durationMs = now() - startedAt;
      phase?.({ requestId, phase: "settled", elapsedMs: durationMs, stopReason });
      log("pi provider stream timing", {
        sessionId: options.sessionId,
        purpose,
        provider: reported.provider,
        api: reported.api,
        model: reported.id,
        reasoning: callOptions?.reasoning ?? "off",
        stopReason,
        events,
        firstEventMs,
        maxGapMs: events > 1 ? maxGapMs : undefined,
        durationMs,
      });
    }
  }) as StreamSimple;
}
