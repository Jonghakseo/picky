/** Built-in tools of the main agent (`PickyBuiltinTool`), and choices of app control. */
import type { AppSettings } from "@src/features/app-settings/catalog.generated";
import { t } from "../../../i18n";
import type { MenuOption } from "../../components/menus";

export const BUILTIN_TOOLS = [
  { name: "picky_screen_overlay", titleKey: "settings.builtinTools.tool.screenOverlay.name", detailKey: "settings.builtinTools.tool.screenOverlay.description" },
  { name: "read_picky_user_guide", titleKey: "settings.builtinTools.tool.readUserGuide.name", detailKey: "settings.builtinTools.tool.readUserGuide.description" },
  { name: "picky_device_control", titleKey: "settings.builtinTools.tool.deviceControl.name", detailKey: "settings.builtinTools.tool.deviceControl.description" },
] as const;

/** The list of tools that are off, with one turned on or off. A name this build does not know is kept. */
export const withTool = (disabled: readonly string[], name: string, isOn: boolean): string[] => (isOn ? disabled.filter((tool) => tool !== name) : [...new Set([...disabled, name])].sort());
export const enabledToolCount = (disabled: readonly string[]): number => BUILTIN_TOOLS.filter(({ name }) => !disabled.includes(name)).length;
/** Nothing on the app control card applies while its tool is off. */
export const showsDeviceControl = (disabled: readonly string[]): boolean => !disabled.includes("picky_device_control");

export const actionSpeedOptions = (): MenuOption<AppSettings["deviceControlActionSpeed"]>[] => [
  { value: "deliberate", title: t("settings.deviceControl.actionSpeed.deliberate") }, { value: "balanced", title: t("settings.deviceControl.actionSpeed.balanced") }, { value: "fast", title: t("settings.deviceControl.actionSpeed.fast") },
];
export const chromeAnswerOptions = (): MenuOption<AppSettings["chromeAutoAllow"]>[] => [
  { value: "off", title: t("settings.deviceControl.chromeAutoAllow.off") },
  { value: "after3s", title: t("settings.deviceControl.chromeAutoAllow.after3") }, { value: "after5s", title: t("settings.deviceControl.chromeAutoAllow.after5") }, { value: "after10s", title: t("settings.deviceControl.chromeAutoAllow.after10") },
  { value: "instant", title: t("settings.deviceControl.chromeAutoAllow.instant") },
  { value: "denyAfter3s", title: t("settings.deviceControl.chromeAutoAllow.denyAfter3") }, { value: "denyAfter5s", title: t("settings.deviceControl.chromeAutoAllow.denyAfter5") }, { value: "denyAfter10s", title: t("settings.deviceControl.chromeAutoAllow.denyAfter10") },
];
export const awayDelayOptions = (): MenuOption<AppSettings["deviceControlAwayDelay"]>[] => ([2, 5, 10, 15] as const).map((minutes) => ({ value: minutes, title: t("settings.deviceControl.awayDelay.minutes", minutes) }));

/** Text sizes in percent (`PickyFontScales`): the app from 90 to 130, reports and command output from 70 to 250. */
const percents = (from: number, to: number): MenuOption<number>[] => Array.from({ length: to - from + 1 }, (_, index) => ({ value: (from + index) / 10, title: `${(from + index) * 10}%` }));
export const appScaleOptions = percents(9, 13);
export const contentScaleOptions = percents(7, 25);
