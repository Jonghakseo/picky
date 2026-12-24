/** Adds the catalog copy whose keys the builds' key pattern misses (web/ui/i18n/hub/plugins.json). */
import strings from "../../../i18n/hub/plugins.json";
import { addStrings } from "../../i18n";

export const addPluginStrings = (): void => addStrings(strings);
