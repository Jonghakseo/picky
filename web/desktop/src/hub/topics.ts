/** How a page of the Hub reads and asks client-core, also for what client-core does not have yet. */
import { useEffect, useState } from "preact/hooks";
import type { CommandFailure, CommandName, Topic, TopicState } from "../../../client-core/src/page/protocol";
import type { HubHost } from "./host";

/**
 * A topic, from the first drawing of the page on; undefined until its first state. With `isActive` it follows the topic only while
 * the page is in view and keeps the last state meanwhile.
 */
export function useTopic<T extends Topic>({ source }: HubHost, topic: T, isActive = true): TopicState<T> | undefined {
  const [held, setHeld] = useState<{ topic: T; state: TopicState<T> }>();
  useEffect(() => (isActive ? source.subscribe(topic, (state) => setHeld({ topic, state })) : undefined), [topic, isActive]);
  return held?.topic === topic ? held.state : undefined;
}

/** A topic client-core is still to get. Undefined until it has it, as any topic without a state. */
export function usePendingTopic<State>(host: HubHost, topic: string, isActive = true): State | undefined {
  return useTopic(host, topic as Topic, isActive) as State | undefined;
}

export type PendingOutcome<Value> = { ok: true; value: Value } | { ok: false; error: CommandFailure };

/** A command client-core is still to get. Until then it is refused with the code `invalid`, or `notConnected` without a connection. */
export async function pendingCommand<Value>({ source }: HubHost, name: string, args: unknown, signal?: AbortSignal): Promise<PendingOutcome<Value>> {
  return await source.command(name as CommandName, args as never, signal) as PendingOutcome<Value>;
}
