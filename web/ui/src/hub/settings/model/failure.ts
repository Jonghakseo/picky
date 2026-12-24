/** The red line under a card (`PickySettingsValidationError`). */
import { t } from "../../../i18n";
import type { SettingsFailure } from "./types";

export function failureText({ code, path = "", detail }: SettingsFailure): string {
  switch (code) {
    case "appSettingsInvalidMainFolder": return t("settings.validation.mainFolder", path);
    case "appSettingsInvalidPiFolder": return t("settings.validation.piFolder", path);
    case "appSettingsInvalidPiExecutable": return t("settings.validation.piExecutable", path);
    case "coreSettingsInvalidFolder": return t("settings.validation.pickleFolder", path);
    case "shortcutInvalid": return t("settings.shortcut.invalid");
    case "shortcutConflict": return t("settings.shortcut.conflict");
    // The Mac shows the system's own words here, and there is no sentence of ours to use instead.
    default: return detail ?? code;
  }
}
