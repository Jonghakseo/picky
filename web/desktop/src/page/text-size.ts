/** The app's text size (`PickyAppFontScaleStore`): 90 to 130% in steps of ten, one for every window of Picky. */
import { appTokens } from "@ui/desktop/tokens/shared";
import type { CommandFailure } from "../../../client-core/src/page/protocol";
import { appSetting, type AppSetting } from "./app-setting";
import type { PageSource } from "./source";

export type TextSizeAction = "textLarger" | "textSmaller" | "textReset";
export const isTextSizeAction = (action: string): action is TextSizeAction => action === "textLarger" || action === "textSmaller" || action === "textReset";

const { appMinimum, appMaximum, appStep, defaults } = appTokens.fontScales;

export function clampedScale(scale: number): number {
  // Steps of a tenth, without what adding tenths leaves behind.
  return Number.isFinite(scale) ? Math.min(appMaximum, Math.max(appMinimum, Math.round(scale / appStep) / Math.round(1 / appStep))) : defaults.app;
}

export function nextFontScale(scale: number, change: TextSizeAction): number {
  return change === "textReset" ? defaults.app : clampedScale(scale + (change === "textLarger" ? appStep : -appStep));
}

/** A size chosen here shows at once in this window, and in every other one when the Host has saved it. At a limit nothing happens. */
export function textSize(source: PageSource, onFailure: (failure: CommandFailure) => void): Omit<AppSetting<number>, "set"> & { change(action: TextSizeAction): void } {
  const setting = appSetting(source, ["fontScales", "app"], ({ fontScales }) => clampedScale(fontScales?.app ?? defaults.app), onFailure);
  return { ...setting, change: (action) => { if (setting.value.value !== undefined) setting.set(nextFontScale(setting.value.value, action)); } };
}
