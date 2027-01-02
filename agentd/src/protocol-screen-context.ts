import { z } from "zod";
import { isoTimestamp } from "./protocol-base.js";

/**
 * The screen context that actually travelled with one user message, kept on the journal entry
 * so the conversation can show it again. Only the local paths and a few plain fields are kept;
 * the image bytes stay in Picky's temporary screenshot folder and can disappear later, in which
 * case clients simply draw nothing. Built by `domain/screen-context-attachment.ts`.
 */
export const PickyScreenContextAttachmentSchema = z.object({
  screenshots: z.array(z.object({
    path: z.string().min(1),
    label: z.string().optional(),
    widthInPixels: z.number().int().positive().optional(),
    heightInPixels: z.number().int().positive().optional(),
    isCursorScreen: z.boolean().optional(),
  })).min(1),
  appName: z.string().optional(),
  windowTitle: z.string().optional(),
  url: z.string().optional(),
  selectedText: z.string().optional(),
  capturedAt: isoTimestamp.optional(),
});
export type PickyScreenContextAttachment = z.infer<typeof PickyScreenContextAttachmentSchema>;
