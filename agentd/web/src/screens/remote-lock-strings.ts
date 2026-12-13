/**
 * The emergency lock's copy (`remoteLock.*`, web/i18n/lazy/remote-lock.json) joins the string tables when the screens that
 * use it run (settings and the lock screen), so the first load does not carry it (web/build.mjs).
 */
import { addStrings } from "../app/i18n";
import strings from "../../i18n/lazy/remote-lock.json";

addStrings(strings);
