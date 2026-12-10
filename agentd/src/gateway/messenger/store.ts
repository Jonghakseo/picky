/**
 * What a messenger channel keeps on disk: `<Remote>/messenger/<channel>.json`
 * (0600, written atomically like `devices.json`).
 *
 * The account the credential belongs to, where receiving left off, and the
 * owner. Never the credential: it lives in the app's Keychain and in this
 * process's memory only (docs/remote-messenger-plan.md, "봇 토큰").
 */
import { join } from "node:path";
import { dataPath, ensureDirectory, readJsonFile, writeJsonFileAtomic } from "../storage.js";
import type { MessengerOwner } from "./policy.js";
import type { MessengerAccount, MessengerChannelId } from "./types.js";

export interface MessengerChannelRecord {
  version: 1;
  account?: MessengerAccount;
  cursor?: string;
  owner?: MessengerOwner;
}

export class MessengerStore {
  private readonly directory: string;
  private readonly path: string;
  private record: MessengerChannelRecord = { version: 1 };
  private writing: Promise<void> = Promise.resolve();

  constructor(dataDir: string, channel: MessengerChannelId) {
    this.directory = dataPath(dataDir, "messenger");
    this.path = join(this.directory, `${channel}.json`);
  }

  async load(): Promise<void> {
    const saved = await readJsonFile<Partial<MessengerChannelRecord>>(this.path);
    this.record = sanitize(saved);
  }

  get account(): MessengerAccount | undefined {
    return this.record.account;
  }

  get cursor(): string | undefined {
    return this.record.cursor;
  }

  get owner(): MessengerOwner | undefined {
    return this.record.owner;
  }

  /**
   * The credential now belongs to `account`. Another account's owner and cursor
   * mean nothing for this one (a cursor is per bot, and the owner approved a
   * different bot), so they go.
   */
  async useAccount(account: MessengerAccount): Promise<{ changed: boolean }> {
    const previous = this.record.account;
    if (previous && previous.id !== account.id) {
      this.record = { version: 1, account };
      await this.save();
      return { changed: true };
    }
    this.record = { ...this.record, account };
    await this.save();
    return { changed: false };
  }

  async setCursor(cursor: string): Promise<void> {
    this.record = { ...this.record, cursor };
    await this.save();
  }

  /**
   * An approval that could not be written is taken back, so the account is not an owner this process alone believes in.
   * A removal stays in effect even when its write fails: denying now is the safe side.
   */
  async setOwner(owner: MessengerOwner | undefined): Promise<void> {
    const { owner: previous, ...rest } = this.record;
    const next: MessengerChannelRecord = owner ? { ...rest, owner } : rest;
    this.record = next;
    try {
      await this.save();
    } catch (error) {
      // A cursor saved meanwhile copied this owner into its own record (and may have written it), so the owner is taken
      // back from whatever the record is now, and that state is written again.
      if (owner && this.record.owner === owner) {
        const { owner: _failed, ...current } = this.record;
        this.record = previous ? { ...current, owner: previous } : current;
        void this.save().catch(() => {});
      }
      throw error;
    }
  }

  /** Writes are serialized so a cursor save cannot overtake an owner save. */
  private save(): Promise<void> {
    const snapshot = this.record;
    const next = this.writing.then(async () => {
      await ensureDirectory(this.directory);
      await writeJsonFileAtomic(this.path, snapshot);
    });
    // A failed write must not poison every later one.
    this.writing = next.catch(() => {});
    return next;
  }
}

function sanitize(saved: Partial<MessengerChannelRecord> | undefined): MessengerChannelRecord {
  if (!saved || typeof saved !== "object") return { version: 1 };
  const record: MessengerChannelRecord = { version: 1 };
  const account = saved.account;
  if (account && typeof account.id === "string" && typeof account.name === "string") {
    record.account = { id: account.id, name: account.name, ...(typeof account.username === "string" ? { username: account.username } : {}) };
  }
  if (typeof saved.cursor === "string") record.cursor = saved.cursor;
  const owner = saved.owner;
  if (owner && typeof owner.userId === "string" && typeof owner.chatId === "string" && typeof owner.name === "string" && typeof owner.approvedAt === "string") {
    record.owner = {
      userId: owner.userId,
      chatId: owner.chatId,
      name: owner.name,
      approvedAt: owner.approvedAt,
      ...(typeof owner.username === "string" ? { username: owner.username } : {}),
      ...(typeof owner.languageCode === "string" ? { languageCode: owner.languageCode } : {}),
    };
  }
  return record;
}
