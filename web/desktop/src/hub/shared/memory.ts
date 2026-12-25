/** The Memory page's model on client-core. */
import { effect } from "@preact/signals";
import { createMemory, type CleanupAnswer, type MemoryErrorCode, type MemoryModel } from "@ui/hub/memory/model/store";
import type { CommandArgs, CommandName } from "../../../../client-core/src/page/protocol";
import type { HubHost } from "../host";
import { topicSignal } from "../../page/source";
import { ask, done, refusal } from "./result";

type CleanupCommand = Extract<CommandName, `memory.cleanup.${string}`>;

export function memory(host: HubHost): MemoryModel {
  const { source } = host;
  const { value: topic } = topicSignal(source, "memory");
  /** The topic has the state after a command before its result, also after a refusal. */
  const cleanup = async <N extends CleanupCommand>(name: N, args: CommandArgs<N>): CleanupAnswer => {
    const outcome = await source.command(name, args);
    const state = topic.peek()?.cleanup;
    if (outcome.ok && state) return { ok: true, value: state };
    return { ...(outcome.ok ? { ok: false as const, failure: { kind: "disconnected" as const } } : refusal<MemoryErrorCode>(outcome.error)), ...(state ? { state } : {}) };
  };
  const model = createMemory({
    list: () => ask<"memory.list", MemoryErrorCode>(host, "memory.list", {}),
    save: (draft, memoryId) => done<"memory.save", MemoryErrorCode>(host, "memory.save", { draft, ...(memoryId === undefined ? {} : { memoryId }) }),
    remove: (memoryId) => done<"memory.delete", MemoryErrorCode>(host, "memory.delete", { memoryId }),
    setLocks: (memoryId, locks) => done<"memory.setLocks", MemoryErrorCode>(host, "memory.setLocks", { memoryId, locks }),
    cleanup: {
      read: () => cleanup("memory.cleanup.read", {}),
      setEnabled: (enabled) => cleanup("memory.cleanup.setEnabled", { enabled }),
      run: () => cleanup("memory.cleanup.run", {}),
      cancel: () => cleanup("memory.cleanup.cancel", {}),
      apply: (proposalId, changes) => cleanup("memory.cleanup.apply", { proposalId, changeIds: [...changes] }),
      discard: (proposalId) => cleanup("memory.cleanup.discard", { proposalId }),
      undo: (backupId) => cleanup("memory.cleanup.undo", { backupId }),
      addRule: (text, origin) => cleanup("memory.cleanup.addRule", { text, ...(origin === undefined ? {} : { origin }) }),
      updateRule: (ruleId, text) => cleanup("memory.cleanup.updateRule", { ruleId, text }),
      removeRule: (ruleId) => cleanup("memory.cleanup.removeRule", { ruleId }),
    },
  }, { get home() { return topic.value?.home; } });
  effect(() => { const state = topic.value?.cleanup; if (state) model.receiveCleanup(state); });
  return model;
}
