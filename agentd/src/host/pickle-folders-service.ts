import type { LogField } from "../local-log.js";
import type { PickleFoldersCommand, PickleFoldersErrorCode } from "./pickle-folders-protocol.js";
import { countFolderStart, forgetFolderStarts, pinFolder, recordFolder, removeRecentFolder, reorderPinnedFolders, unpinFolder } from "./pickle-folders-policy.js";
import type { PickleFoldersSnapshot, PickleFoldersStore } from "./pickle-folders-store.js";

/** One session connection that registered `pickleFolders`: what the service sends it. */
export interface PickleFoldersClient {
  /** `commandId` is set on the copy that answers that client's own command. */
  sendPickleFoldersSnapshot(snapshot: PickleFoldersSnapshot, commandId?: string): void;
  ackPickleFoldersCommand(commandId: string): void;
  failPickleFoldersCommand(commandId: string, code: PickleFoldersErrorCode, message: string): void;
}

class PickleFoldersCommandError extends Error {
  constructor(readonly code: PickleFoldersErrorCode, message: string) {
    super(message);
  }
}

export interface PickleFoldersServiceOptions {
  store: PickleFoldersStore;
  /** The home folder `~` expands to; the store's by default. */
  home?: string;
  /** The clock a Pickle start is stamped with. */
  now?: () => number;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

/**
 * The Host's keeper of the recent and pinned Pickle folders (docs/multi-platform-plan.md step 2e): applies the commands
 * clients send and publishes every change to the clients that registered `pickleFolders`. A folder is recorded by whoever
 * creates a Pickle in it: a client that creates it itself sends `recordPickleFolder`, and the Host's own creations (the CLI,
 * the main agent, handoffs) call `recordPickleStart`. Until the app seeds the store no change is accepted, since the seed
 * replaces the lists wholesale.
 *
 * Commands run one at a time, each published before the next starts, so no client sees revisions out of order.
 */
export class PickleFoldersService {
  private readonly clients = new Set<PickleFoldersClient>();
  /** The newest revision the attached clients have been given; -1 until the first client attaches. */
  private published = -1;
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly options: PickleFoldersServiceOptions) {}

  /** Starts sending to a client, beginning with the current snapshot. Attaching twice sends nothing more. */
  attach(client: PickleFoldersClient): void {
    if (this.clients.has(client)) return;
    this.clients.add(client);
    const snapshot = this.options.store.snapshot();
    if (this.published < 0) this.published = snapshot.revision;
    client.sendPickleFoldersSnapshot(snapshot);
  }

  detach(client: PickleFoldersClient): void {
    this.clients.delete(client);
  }

  /** Applies one command, then answers: the snapshot that carries its id, then its ack; or an error carrying its id. */
  handle(client: PickleFoldersClient, command: PickleFoldersCommand): Promise<void> {
    return this.serialize(async () => {
      let snapshot: PickleFoldersSnapshot;
      try {
        snapshot = await this.apply(command);
      } catch (error) {
        if (error instanceof PickleFoldersCommandError) {
          client.failPickleFoldersCommand(command.id, error.code, error.message);
          return;
        }
        this.options.log?.("pickle folders write failed", { command: command.type, error: error instanceof Error ? error.message : String(error) });
        client.failPickleFoldersCommand(command.id, "pickleFoldersWriteFailed", "The Pickle folders could not be saved.");
        return;
      }
      this.publish(snapshot, { client, commandId: command.id });
      client.ackPickleFoldersCommand(command.id);
    });
  }

  /**
   * A Pickle the Host created started in this folder. Nobody asked, so nobody is answered: the change is published to every
   * client, and a store the app has not seeded yet is left alone (the seed would replace it anyway).
   */
  recordPickleStart(cwd: string): Promise<void> {
    return this.serialize(async () => {
      const { store } = this.options;
      if (!store.snapshot().seeded) return;
      const home = this.options.home ?? store.home;
      const now = (this.options.now ?? Date.now)();
      let snapshot: PickleFoldersSnapshot;
      try {
        snapshot = await store.update((folders) => countFolderStart(recordFolder(folders, cwd, home), cwd, now, home));
      } catch (error) {
        this.options.log?.("pickle folders write failed", { command: "recordPickleStart", error: error instanceof Error ? error.message : String(error) });
        return;
      }
      this.publish(snapshot);
    });
  }

  private async apply(command: PickleFoldersCommand): Promise<PickleFoldersSnapshot> {
    const { store } = this.options;
    const home = this.options.home ?? store.home;
    if (command.type === "seedPickleFolders") return (await store.seed({ pinned: command.pinned, recent: command.recent })).snapshot;
    return store.update((folders) => {
      if (!store.snapshot().seeded) throw new PickleFoldersCommandError("pickleFoldersNotSeeded", "The Pickle folders have not been handed over yet.");
      switch (command.type) {
        case "recordPickleFolder": return countFolderStart(recordFolder(folders, command.cwd, home), command.cwd, (this.options.now ?? Date.now)(), home);
        case "forgetFrequentPickleFolder": return forgetFolderStarts(folders, command.cwd, home);
        case "removeRecentPickleFolder": return removeRecentFolder(folders, command.cwd, home);
        case "pinPickleFolder": return pinFolder(folders, command.cwd, home);
        case "unpinPickleFolder": return unpinFolder(folders, command.cwd, home);
        case "reorderPinnedPickleFolders": return reorderPinnedFolders(folders, command.cwds, home);
      }
    });
  }

  /** Everyone attached gets a snapshot newer than the last they were given; the client that asked always gets its own copy. */
  private publish(snapshot: PickleFoldersSnapshot, origin?: { client: PickleFoldersClient; commandId: string }): void {
    const newer = snapshot.revision > this.published;
    if (newer) this.published = snapshot.revision;
    for (const client of [...this.clients]) {
      if (origin && client === origin.client) client.sendPickleFoldersSnapshot(snapshot, origin.commandId);
      else if (newer) client.sendPickleFoldersSnapshot(snapshot);
    }
  }

  private serialize(work: () => Promise<void>): Promise<void> {
    const run = this.tail.then(work);
    this.tail = run.catch(() => undefined);
    return run;
  }
}
