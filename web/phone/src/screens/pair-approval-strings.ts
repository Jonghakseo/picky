/**
 * The pairing screen's wait-for-the-Mac copy (`pairApproval.*`, web/phone/i18n/lazy/pair-approval.json) joins the string tables
 * when the pairing chunk runs, so the first load does not carry it (web/phone/build.mjs).
 */
import { addStrings } from "../app/i18n";
import strings from "../../i18n/lazy/pair-approval.json";

addStrings(strings);
