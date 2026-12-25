/**
 * The Vault page's data and actions. The Host keeps the values. One comes to the page only for `value.show`, after the shell had the
 * system verify the user. The key of a one-time code is in this page from its reading until it is added or dropped, as typed text is; no
 * code ever comes, so there is none to copy.
 */
import { computed, signal, type ReadonlySignal } from "@preact/signals";
import { t } from "@ui/i18n";
import { sourceKey } from "@ui/hub/vault/list";
import type { FailureCode, ImportState, OtpIssue, OtpRead, Outcome, VaultActions, VaultData } from "@ui/hub/vault/types";
import { failureText } from "@ui/hub/vault/words";
import type { CommandFailure, VaultItemsState } from "../../../../client-core/src/page/protocol";
import type { HubHost } from "../host";
import { choosePicture, clipboard, pasted, readQr } from "./otp-picture";

/** What the page has a sentence for. */
const KNOWN: ReadonlySet<string> = new Set(["vaultNameTaken", "vaultNotFound", "vaultInvalid", "vaultWriteFailed", "emptyValue"] satisfies FailureCode[]);

export function vaultFailure({ code }: Pick<CommandFailure, "code">): FailureCode {
  if (KNOWN.has(code)) return code as FailureCode;
  switch (code) {
    case "notConnected": case "vaultNotRegistered": return "disconnected";
    case "noAnswer": return "timedOut";
    // Beside a Mac app its own window changes the values. A user the system did not verify reads as on the Mac: the store refused.
    case "vaultAppUnavailable": case "vaultKeychainFailed": case "vaultHostValuesNotRegistered": case "vaultRevealNotRegistered": case "userNotVerified": return "keyStore";
    default: return "other";
  }
}

const OTP_ISSUES: Readonly<Record<string, OtpIssue>> = {
  vaultOtpNotAKey: "notAKey", vaultOtpNotTimeBased: "notTimeBased", vaultOtpMigrationExport: "migrationExport", vaultOtpUnsupported: "unsupported", vaultOtpInvalidSecret: "invalidSecret",
};

export interface VaultModel {
  data: ReadonlySignal<VaultData>;
  actions: VaultActions;
  /** From the first drawing on, also while the window is hidden: an import goes on then. Returns how to stop. */
  follow(): () => void;
}

export function createVault({ source, shell, isConnected, say, navigator, openPickle }: Pick<HubHost, "source" | "shell" | "isConnected" | "say" | "navigator" | "openPickle">): VaultModel {
  const list = signal<VaultItemsState>({ loaded: false, items: [], grants: [] });
  const importing = signal<ImportState>({ kind: "choose" });
  const data = computed((): VaultData => ({
    isConnected: isConnected.value, ...(isConnected.value && list.value.loaded ? { items: list.value.items } : {}), grants: list.value.grants,
    // Unknown until the Host looked, and beside a Mac app: then nothing is said to be missing.
    withoutValue: list.value.withoutValue ?? [], withoutOtp: list.value.withoutOtp ?? [], importing: importing.value,
  }));

  const outcomeOf = async (work: Promise<{ ok: true } | { ok: false; error: CommandFailure }>): Outcome => {
    const outcome = await work;
    return outcome.ok ? undefined : vaultFailure(outcome.error);
  };
  /** The key read last, as text. */
  let key: string | undefined;
  const read = async (from: OtpRead["from"], text: string): Promise<OtpRead | undefined> => {
    const outcome = await source.command("vaultItems.readOtpKey", { key: text });
    if (outcome.ok) {
      key = text;
      return { from, key: outcome.value };
    }
    const issue = OTP_ISSUES[outcome.error.code];
    if (issue) return { from, issue };
    say(failureText(vaultFailure(outcome.error)));
    return undefined;
  };
  const readPicture = async (picture: Blob): Promise<OtpRead | undefined> => {
    const found = await readQr(picture);
    if (found === "unreadable") return { from: "image", issue: "imageUnreadable" };
    if (found.text === undefined) return { from: "image", issue: "noQR" };
    // A word that happens to be Base32 in some other QR code is no key.
    return /^otpauth/i.test(found.text) ? await read("image", found.text) : { from: "image", issue: "notAKey" };
  };
  const readAny = async (what: Blob | string): Promise<OtpRead | undefined> => {
    if (typeof what !== "string") return await readPicture(what);
    return what.trim() === "" ? { from: "image", issue: "clipboardEmpty" } : await read("key", what);
  };
  const clipboardText = async (): Promise<string> => {
    const outcome = await source.command("shell.readClipboard", {});
    return outcome.ok ? outcome.value.text : await globalThis.navigator.clipboard.readText().catch(() => "");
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
    // Beside a Mac app it is refused, and there is nothing to tell.
    checkValues: () => void source.command("vaultItems.checkValues", {}),
    value: {
      async show(itemId) {
        const outcome = await source.command("vaultItems.showValue", { itemId });
        return outcome.ok ? { value: outcome.value.value } : { failure: vaultFailure(outcome.error) };
      },
      async copy(itemId) {
        const outcome = await source.command("vaultItems.copyValue", { itemId });
        if (!outcome.ok) return vaultFailure(outcome.error);
        return outcome.value.isCopied ? undefined : "noValue";
      },
      replace: (itemId, value) => outcomeOf(source.command("vaultItems.replaceValue", { itemId, value })),
    },
    otp: {
      describe: async () => undefined,
      async chooseImage() {
        const picture = await choosePicture();
        return picture && await readPicture(picture);
      },
      dropped: async (file) => (file ? await readPicture(file) : { from: "image", issue: "dropUnreadable" }),
      paste: async (data) => await readAny(data ? pasted(data) : await clipboard(clipboardText)),
      typed: (text) => read("key", text),
      async add(itemId) {
        if (key === undefined) return "other";
        const failure = await outcomeOf(source.command("vaultItems.registerOtp", { itemId, key }));
        if (failure === undefined) key = undefined;
        return failure;
      },
      discard: () => { key = undefined; },
      // The Host drops the key when the item has no code any more.
      remove: (itemId) => outcomeOf(source.command("vaultItems.update", { itemId, patch: { otp: null } })),
      async handOver(itemId) {
        const outcome = await source.command("vaultItems.handOverOtp", { itemId });
        if (!outcome.ok) return undefined;
        return outcome.value.kind === "main" ? { kind: "main" } : { kind: "pickle", id: outcome.value.sessionId };
      },
      openHelper(helper) {
        if (helper.kind === "main") navigator.send({ type: "showConversation" });
        else void openPickle(helper.id);
      },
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
