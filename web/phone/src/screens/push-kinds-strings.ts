/**
 * The settings screen's inbox and alarm push switches (`pushKinds.*`, web/phone/i18n/lazy/push-kinds.json) and its Android line
 * about Chrome's spam warning (`pushHelp.*`, web/phone/i18n/lazy/push-help.json) join the string tables with the settings
 * screen's chunk, so the first load does not carry them (web/phone/build.mjs).
 */
import { addStrings } from "../app/i18n";
import help from "../../i18n/lazy/push-help.json";
import strings from "../../i18n/lazy/push-kinds.json";

addStrings(strings);
addStrings(help);
