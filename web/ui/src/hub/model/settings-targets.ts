/** Places on the Settings page that links lead to (`PickyHubSettingsGroup`, `PickyHubSettingsLeaf`, PickyHubNavigator.swift). */

export const SETTINGS_GROUPS = ["general", "agents", "voice", "overlay", "workspace", "privacy", "advanced"] as const;
export type SettingsGroup = (typeof SETTINGS_GROUPS)[number];

export type SettingsLeaf = "cursorBubbles" | "notifications" | "builtinTools" | "mainAgentName" | "meetingTranscriber" | "meetingHelpers" | "taskModels";

export const LEAF_GROUP: Record<SettingsLeaf, SettingsGroup> = {
  cursorBubbles: "overlay",
  notifications: "privacy",
  mainAgentName: "agents",
  meetingTranscriber: "voice",
  meetingHelpers: "voice",
  taskModels: "agents",
  builtinTools: "advanced",
};

export const GROUP_TITLE_KEY: Record<SettingsGroup, string> = {
  general: "hub.settings.group.general.title",
  agents: "hub.settings.group.agents.title",
  voice: "hub.settings.group.voice.title",
  overlay: "hub.settings.group.overlay.title",
  workspace: "hub.settings.group.workspace.title",
  privacy: "hub.settings.group.privacy.title",
  advanced: "hub.settings.group.advanced.title",
};

export const GROUP_SUBTITLE_KEY: Record<SettingsGroup, string> = {
  general: "hub.settings.group.general.subtitle",
  agents: "hub.settings.group.agents.subtitle",
  voice: "hub.settings.group.voice.subtitle",
  overlay: "hub.settings.group.overlay.subtitle",
  workspace: "hub.settings.group.workspace.subtitle",
  privacy: "hub.settings.group.privacy.subtitle",
  advanced: "hub.settings.group.advanced.subtitle",
};

/** The fold that has to be open before a leaf can be scrolled to. */
export const leafDisclosure = (leaf: SettingsLeaf | undefined): "builtinTools" | undefined => (leaf === "builtinTools" ? "builtinTools" : undefined);

/** The element id of a group or a leaf. */
export const scrollTargetId = (group: SettingsGroup, leaf?: SettingsLeaf): string => (leaf ? `hub-settings-leaf-${leaf}` : `hub-settings-${group}`);

/**
 * The group whose badge is outlined (`updateActiveSettingsGroup`): the last heading at or above the line under the pinned
 * badges, or the first one before any has reached it. `offsets` are measured from the top of the scroll area.
 */
export function activeGroup(offsets: Partial<Record<SettingsGroup, number>>, activationLine: number): SettingsGroup | undefined {
  const known = SETTINGS_GROUPS.flatMap((group) => (offsets[group] === undefined ? [] : [{ group, top: offsets[group] }]));
  const passed = known.filter(({ top }) => top <= activationLine);
  if (passed.length > 0) return passed.reduce((best, item) => (item.top >= best.top ? item : best)).group;
  return known.length > 0 ? known.reduce((best, item) => (item.top < best.top ? item : best)).group : undefined;
}
