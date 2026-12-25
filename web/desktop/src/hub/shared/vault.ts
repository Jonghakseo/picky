/**
 * The Vault page's data and actions. Nothing on Windows keeps values yet: the Host then refuses a new item, and what shows, copies or
 * replaces a value, or reads an OTP key, says that it cannot be done here.
 */
import { computed, signal, type ReadonlySignal } from "@preact/signals";
import { t } from "@ui/i18n";
import { sourceKey } from "@ui/hub/vault/list";
import type { FailureCode, ImportState, Outcome, VaultActions, VaultData } from "@ui/hub/vault/types";
import { failureText } from "@ui/hub/vault/words";
import type { CommandFailure, VaultItemsState } from "../../../../client-core/src/page/protocol";
import type { HubHost } from "../host";

/** What the page has a sentence for. */
const KNOWN: ReadonlySet<string> = new Set(["vaultNameTaken", "vaultNotFound", "vaultInvalid", "vaultWriteFailed", "emptyValue"] satisfies FailureCode[]);

export function vaultFailure({ code }: Pick<CommandFailure, "code">): FailureCode {
  if (KNOWN.has(code)) return code as FailureCode;
  switch (code) {
    case "notConnected": case "vaultNotRegistered": return "disconnected";
    case "noAnswer": return "timedOut";
    case "vaultAppUnavailable": case "vaultKeychainFailed": return "keyStore";
    default: return "other";
  }
}

export interface VaultModel {
  data: ReadonlySignal<VaultData>;
  actions: VaultActions;
  /** From the first drawing on, also while the window is hidden: an import goes on then. Returns how to stop. */
  follow(): () => void;
}

export function createVault({ source, shell, isConnected, say }: Pick<HubHost, "source" | "shell" | "isConnected" | "say">): VaultModel {
  const list = signal<VaultItemsState>({ loaded: false, items: [], grants: [] });
  const importing = signal<ImportState>({ kind: "choose" });
  const data = computed((): VaultData => ({
    isConnected: isConnected.value, ...(isConnected.value && list.value.loaded ? { items: list.value.items } : {}), grants: list.value.grants,
    // Whoever keeps the values says which are missing. Until there is someone, no item can be made here either.
    withoutValue: [], withoutOtp: [], importing: importing.value,
  }));

  const outcomeOf = async (work: Promise<{ ok: true } | { ok: false; error: CommandFailure }>): Outcome => {
    const outcome = await work;
    return outcome.ok ? undefined : vaultFailure(outcome.error);
  };
  const unavailable = async (): Promise<undefined> => say(t("desktop.hub.actionPending")) as undefined;
  const refused = async (): Outcome => {
    await unavailable();
    return "other";
  };
  /** The import dialog shows where the Host is, and has no place for a command that did not go through. */
  const forImport = async (work: Promise<{ ok: true } | { ok: false; error: CommandFailure }>): Promise<void> => {
    const outcome = await work;
    if (outcome.ok || outcome.error.code === "vaultImportBusy") return;
    if (outcome.error.code === "noShell") return say(t("desktop.hub.needsApp"));
    say(failureText(outcome.error.code === "vaultImportNotReady" ? "keyStore" : vaultFailure(outcome.error)));
  };

  const actions: VaultActions = {
    update: (itemId, patch) => outcomeOf(source.command("vaultItems.update", { itemId, patch })),
    async updateMany(ids, patch) {
      const outcome = await source.command("vaultItems.updateMany", { itemIds: [...ids], patch });
      return outcome.ok ? outcome.value : { done: 0, failed: ids.length };
    },
    create: (item, value) => outcomeOf(source.command("vaultItems.create", { item, value })),
    remove: (itemId) => outcomeOf(source.command("vaultItems.remove", { itemId })),
    async removeDisabled(from) {
      const outcome = await source.command("vaultItems.removeDisabled", { source: from });
      return outcome.ok ? outcome.value : { done: 0, failed: list.peek().items.filter((item) => !item.enabled && item.source && sourceKey(item.source) === sourceKey(from)).length };
    },
    async listUses(itemId, limit) {
      const outcome = await source.command("vaultItems.uses", { itemId, limit });
      return outcome.ok ? outcome.value.uses : undefined;
    },
    revokeGrant: ({ itemId, sessionId, secret }) => outcomeOf(source.command("vaultItems.revokeGrant", { itemId, sessionId, secret })),
    checkValues: () => {},
    value: { show: refused, copy: refused, replace: refused },
    otp: {
      describe: async () => undefined, copyCode: refused, chooseImage: unavailable, dropped: unavailable, paste: unavailable, typed: unavailable, add: refused, discard: () => {},
      // Whoever keeps the key drops it when the list shows the item without a code.
      remove: (itemId) => outcomeOf(source.command("vaultItems.update", { itemId, patch: { otp: null } })),
      openHelper: () => {},
    },
    imports: {
      chooseFile: () => void forImport(source.command("vaultImport.chooseFile", {})),
      dropped(file) {
        const path = shell.pathOf?.(file);
        if (path === undefined) say(t("desktop.hub.needsApp"));
        else void forImport(source.command("vaultImport.read", { path }));
      },
      start: (options) => void forImport(source.command("vaultImport.start", options)),
      reset: () => void forImport(source.command("vaultImport.reset", {})),
      close: () => void source.command("vaultImport.close", {}),
    },
  };
  return {
    data, actions,
    follow() {
      const stops = [source.subscribe("vaultItems", (state) => { list.value = state; }), source.subscribe("vaultImport", (state) => { importing.value = state; })];
      return () => { for (const stop of stops) stop(); };
    },
  };
}
