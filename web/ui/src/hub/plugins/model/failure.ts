/** The sentence for a package operation that did not succeed. npm's own output stays in the daemon's log. */
import { t } from "../../../i18n";
import { failureText } from "../shared/result";
import type { PackageOperation, PackageResult } from "./types";

export function packageFailureText(operation: PackageOperation, { failure, changed }: Extract<PackageResult, { ok: false }>): string {
  if (failure.kind === "timedOut" || failure.kind === "disconnected") return failureText(failure);
  switch (failure.kind === "rejected" ? failure.code : undefined) {
    case "duplicate": return t("hub.plugins.error.duplicate");
    case "held": return t("hub.plugins.error.held");
    case "timeout": return t("hub.plugins.error.timeout");
    default:
      if (changed) return t("hub.plugins.error.partial");
      return { install: t("hub.plugins.error.failed.install"), remove: t("hub.plugins.error.failed.remove"), update: t("hub.plugins.error.failed.update"), setup: t("hub.plugins.error.failed.setup") }[operation];
  }
}
