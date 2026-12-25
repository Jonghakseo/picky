/** Whether the running conversations have the last change (`PickyPluginReloadController`). client-core applies each by itself; the page only says when that failed. */
import type { ReadonlySignal } from "@preact/signals";
import { t } from "../../../i18n";

export interface ReloadState {
  hasPendingChanges: boolean;
  isReloading: boolean;
  /** `refused` carries the Host's words. */
  error: { code: "timeout" | "disconnected" | "sessions" | "refused"; message?: string } | null;
  /** Grows with every reload that ended, for lists that read load results again. */
  finished: number;
}

export interface PluginReloader {
  state: ReadonlySignal<ReloadState>;
  reload(): void;
}

/** What to say while a change is not in the conversations yet and nothing is under way. */
export function reloadProblem({ hasPendingChanges, isReloading, error }: ReloadState): string | undefined {
  if (!hasPendingChanges || isReloading || error === null) return undefined;
  switch (error.code) {
    case "timeout": return t("status.extensions.reload.error.timeout");
    case "disconnected": return t("status.extensions.reload.error.disconnected");
    case "sessions": return t("status.extensions.reload.error.sessions");
    case "refused": return error.message ?? "";
  }
}
