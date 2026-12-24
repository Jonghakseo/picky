import type { PickySlashCommand } from "../page/protocol";

interface Known {
  /** Grows when the commands may have changed. */
  revision: number;
  commands?: PickySlashCommand[];
  loading?: Promise<PickySlashCommand[]>;
}

/**
 * The commands a Pickle offers after `/`, asked for once and kept until its folder, Pi session, or plugins change
 * (`Picky/Sessions/PickySessionSlashCommandController.swift`). Nothing is asked for by itself, so a plugin change wakes no
 * sleeping Pickle: a page with an open composer sees `resourcesRevision` grow and asks again.
 */
export class SlashCommands {
  private readonly known = new Map<string, Known>();

  constructor(private readonly onChanged: (sessionId: string) => void) {}

  revision(sessionId: string): number {
    return this.known.get(sessionId)?.revision ?? 0;
  }

  async load(sessionId: string, ask: () => Promise<PickySlashCommand[]>): Promise<PickySlashCommand[]> {
    const entry = this.entry(sessionId);
    if (entry.commands) return entry.commands;
    entry.loading ??= this.ask(entry, ask).finally(() => { entry.loading = undefined; });
    return await entry.loading;
  }

  invalidate(sessionId: string): void {
    const entry = this.entry(sessionId);
    entry.revision += 1;
    entry.commands = undefined;
    this.onChanged(sessionId);
  }

  invalidateAll(): void {
    for (const sessionId of this.known.keys()) this.invalidate(sessionId);
  }

  forget(sessionIds: readonly string[]): void {
    for (const sessionId of sessionIds) this.known.delete(sessionId);
  }

  /** An answer to a question from before a change describes the old commands: asked again, so nobody waits for nothing. */
  private async ask(entry: Known, ask: () => Promise<PickySlashCommand[]>): Promise<PickySlashCommand[]> {
    for (;;) {
      const { revision } = entry;
      const commands = await ask();
      if (revision !== entry.revision) continue;
      entry.commands = commands;
      return commands;
    }
  }

  private entry(sessionId: string): Known {
    let entry = this.known.get(sessionId);
    if (!entry) this.known.set(sessionId, entry = { revision: 0 });
    return entry;
  }
}
