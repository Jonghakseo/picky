/** "Keep running after quitting" (`PickyBackgroundHostRowPresentation`). */

export interface BackgroundHostState {
  /** An installed release whose start can hand over to a Host that is already running. */
  isAvailable: boolean;
  isOn: boolean;
  registration: "enabled" | "notRegistered" | "requiresApproval" | "notFound";
  /** This run's Host outlives the app. */
  hostRunsInBackground: boolean;
  /** It is being stopped, started or restarted. */
  isBusy: boolean;
  stopFailed: boolean;
  error?: string;
}

export interface BackgroundHostRow {
  /** Why the switch is on and the Host still ends with the app. */
  statusKey?: string;
  showsOpenLoginItems: boolean;
  showsRestart: boolean;
  /** Turning it off stops running work, so it asks first. */
  confirmsTurnOff: boolean;
  hasFollowUp: boolean;
}

function statusKey({ isOn, registration, hostRunsInBackground }: BackgroundHostState): string | undefined {
  if (!isOn) return undefined;
  if (registration === "requiresApproval") return "settings.general.backgroundHost.requiresApproval";
  if (registration === "notFound") return "settings.general.backgroundHost.notFound";
  return hostRunsInBackground ? undefined : "settings.general.backgroundHost.pendingRestart";
}

/** Undefined where the row is not offered. */
export function backgroundHostRow(state: BackgroundHostState | undefined): BackgroundHostRow | undefined {
  if (!state?.isAvailable) return undefined;
  const status = statusKey(state);
  const showsOpenLoginItems = state.isOn && state.registration === "requiresApproval";
  return {
    ...(status ? { statusKey: status } : {}), showsOpenLoginItems, showsRestart: state.hostRunsInBackground, confirmsTurnOff: state.hostRunsInBackground,
    hasFollowUp: status !== undefined || showsOpenLoginItems || state.hostRunsInBackground || state.stopFailed || state.error !== undefined,
  };
}
