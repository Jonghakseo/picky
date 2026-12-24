/** What the system must allow (`PickyHubPermissionAction`). The shell says which of these its system has. */
import type { SymbolName } from "../../../icon/Icon";

export type PermissionTarget = "screenRecording" | "microphone" | "accessibility" | "browserContent";
export interface PermissionRow {
  target: PermissionTarget;
  isGranted: boolean;
  isBusy?: boolean;
}

export const PERMISSION_TEXT: Record<PermissionTarget, { titleKey: string; purposeKey: string }> = {
  screenRecording: { titleKey: "permission.screenRecording.title.macOS15", purposeKey: "onboarding.permission.screenRecording.purpose" },
  microphone: { titleKey: "hub.settings.permission.microphone", purposeKey: "onboarding.permission.microphone.purpose" },
  accessibility: { titleKey: "permission.accessibility.title.macOS27", purposeKey: "onboarding.permission.accessibility.purpose" },
  browserContent: { titleKey: "hub.settings.permission.browser", purposeKey: "onboarding.permission.screenContent.purpose" },
};

export interface PermissionView {
  stateKey: string;
  tone: "success" | "warning";
  /** Only while there is something to do. */
  button?: { titleKey: string; icon: SymbolName };
}
export function permissionView({ target, isGranted }: PermissionRow): PermissionView {
  if (isGranted) return { stateKey: "hub.settings.permission.state.granted", tone: "success" };
  // Screen content is asked for by Picky's own capture; the others have a page in the system's settings.
  const button = target === "browserContent" ? ({ titleKey: "hub.settings.permission.request", icon: "eye" } as const) : ({ titleKey: "hub.settings.permission.required", icon: "gear" } as const);
  return { stateKey: "hub.settings.permission.state.missing", tone: "warning", button };
}
