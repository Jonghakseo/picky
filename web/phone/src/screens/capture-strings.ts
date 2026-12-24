/**
 * The quick capture copy (`capture.*`, web/phone/i18n/lazy/quick-capture.json) joins the string tables when the chunk that holds the
 * sheet and the share screen runs, so the first load does not carry it (web/phone/build.mjs).
 */
import { addStrings } from "../app/i18n";
import strings from "../../i18n/lazy/quick-capture.json";

addStrings(strings);
