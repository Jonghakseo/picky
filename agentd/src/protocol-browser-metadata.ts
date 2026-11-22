import { z } from "zod";

/** The browser page a context packet came from: its address, its title, and the text the user selected on it. */
export const BrowserMetadataSchema = z.object({
  url: z.string().url().optional(),
  title: z.string().optional(),
  selectedText: z.string().optional(),
});
