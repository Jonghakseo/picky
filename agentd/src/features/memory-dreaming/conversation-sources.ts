import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { PickySessionMessageSchema, type PickyAgentSession, type PickySessionMessage } from "../../protocol.js";
import type { MemoryDreamingConversations } from "./dreaming-service.js";

/**
 * Reads conversations from the primary's own files without taking part in
 * their lifecycle: Pickle sessions through the statistics loader, and the main
 * conversation from `picky.json`. An unreadable file reads as no conversation;
 * nothing here moves or repairs it (the session store owns that).
 */
export function fileConversationSources(appSupportDir: string, loadSessions: () => Promise<PickyAgentSession[]>): MemoryDreamingConversations {
  return {
    sessions: loadSessions,
    mainMessages: async (): Promise<PickySessionMessage[]> => {
      try {
        const raw = JSON.parse(await readFile(join(appSupportDir, "picky.json"), "utf8")) as { messages?: unknown };
        const parsed = z.array(z.unknown()).safeParse(raw.messages);
        if (!parsed.success) return [];
        return parsed.data.flatMap((message) => {
          const result = PickySessionMessageSchema.safeParse(message);
          return result.success ? [result.data] : [];
        });
      } catch {
        return [];
      }
    },
  };
}
