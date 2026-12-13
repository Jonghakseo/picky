/**
 * The settings screen's inbox and alarm push switches (`pushKinds.*`, web/i18n/lazy/push-kinds.json) join the string tables
 * with the settings screen's chunk, so the first load does not carry them (web/build.mjs).
 */
import { addStrings } from "../app/i18n";
import strings from "../../i18n/lazy/push-kinds.json";

addStrings(strings);
