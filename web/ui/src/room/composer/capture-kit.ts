/**
 * What the quick capture sheet (web/phone/src/screens/InboxAddSheet.tsx) borrows from the room's composer: the chips, the attach menu,
 * dictation and its row. The room list hands it over as a value, so the sheet's chunk imports none of these modules. An
 * import from a lazy chunk would move them out of the first load's entry file into shared chunks, which compress worse:
 * 0.7 KB gzip more on the first load, measured 2026-12-13, against a budget with about 1 KB left (web/phone/build.mjs).
 */
import { currentPlatform } from "picky:platform";
import { Mic, Paperclip, Waveform } from "../icons";
import { ANY_ATTACHMENT_ACCEPT, FILE_ACCEPT, attachChoices } from "../policy/attachment";
import { draftAppendingTranscript } from "../policy/composer";
import { AttachmentChipList, attachmentFailureText, useAttachmentChips } from "./attachments";
import { AttachMenu, VoiceRow } from "./Composer";
import { useDictation } from "./useDictation";

export const captureKit = {
  AttachMenu,
  AttachmentChipList,
  VoiceRow,
  Mic,
  Paperclip,
  Waveform,
  ANY_ATTACHMENT_ACCEPT,
  FILE_ACCEPT,
  attachmentFailureText,
  draftAppendingTranscript,
  useAttachmentChips,
  useDictation,
  /** The paperclip's choices as the composer offers them: a menu on an Android phone, one picker elsewhere. */
  attachChoices: () => attachChoices({ touchScreen: !globalThis.matchMedia?.("(hover: hover) and (pointer: fine)").matches, ios: currentPlatform().ios }),
};

export type CaptureKit = typeof captureKit;
