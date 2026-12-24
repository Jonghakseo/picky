/**
 * The share screen's copy for a share whose origin was not confirmed (`shareConfirm.*`, web/phone/i18n/lazy/share-confirm.json)
 * joins the string tables with the share screen's chunk, so the first load does not carry it (web/phone/build.mjs).
 */
import { addStrings } from "../app/i18n";
import strings from "../../i18n/lazy/share-confirm.json";

addStrings(strings);
