/**
 * Devices the gateway revoked on its own because nobody used them (docs/remote-pwa-plan.md decision 28), remembered by their
 * token's hash so that phone, opening the app with its old cookie, is told why it has to pair again instead of meeting a
 * blank pairing screen.
 *
 * Only the cookie itself unlocks the reason: `/api/me` looks up the hash of the cookie it was sent, so a request without one,
 * or with any other cookie, learns nothing. A device removed on the Mac (or by its own "disconnect") is not remembered: those
 * keep the plain answer. Entries go after `REVOKED_DEVICE_MEMORY_MS` and at most `MAX_REVOKED_DEVICES` are kept, oldest first
 * out. `Remote/revoked-devices.json` holds only hashes, a reason and a time: no name, no address.
 */
import { timingSafeEqual } from "node:crypto";
import { dataPath, ensureDirectory, readJsonFile, writeJsonFileAtomic } from "./storage.js";

export const REVOKED_DEVICES_FILE = "revoked-devices.json";
/** How long a revoked cookie is still answered with its reason. */
export const REVOKED_DEVICE_MEMORY_MS = 180 * 24 * 60 * 60 * 1000;
/** How many revoked cookies are remembered at most. */
export const MAX_REVOKED_DEVICES = 100;

/** Why a device's pairing ended without the person asking for it. Only one reason today. */
export type RevokedReason = "inactivity";

interface RevokedEntry {
  tokenHash: string;
  reason: RevokedReason;
  revokedAt: string;
}

interface RevokedDevicesFile {
  version: 1;
  entries: RevokedEntry[];
}

export class RevokedDevices {
  private entries: RevokedEntry[] = [];
  private readonly path: string;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly dataDir: string) {
    this.path = dataPath(dataDir, REVOKED_DEVICES_FILE);
  }

  async load(): Promise<void> {
    const file = await readJsonFile<Partial<RevokedDevicesFile>>(this.path);
    this.entries = (Array.isArray(file?.entries) ? file.entries : []).filter(
      (entry): entry is RevokedEntry =>
        typeof entry?.tokenHash === "string" && /^[0-9a-f]{64}$/.test(entry.tokenHash) && entry.reason === "inactivity" && typeof entry.revokedAt === "string",
    );
  }

  /** Remembers a device the gateway revoked on its own. */
  async remember(tokenHash: string, reason: RevokedReason, at: Date): Promise<void> {
    this.entries = [...this.entries.filter((entry) => entry.tokenHash !== tokenHash), { tokenHash, reason, revokedAt: at.toISOString() }];
    this.prune(at.getTime());
    await this.persist();
  }

  /** The reason this cookie's device was revoked, while it is remembered. Constant-time over each stored hash. */
  reasonFor(tokenHash: string, nowMs: number): RevokedReason | undefined {
    const candidate = Buffer.from(tokenHash, "hex");
    const match = this.entries.find((entry) => {
      const stored = Buffer.from(entry.tokenHash, "hex");
      return stored.length === candidate.length && timingSafeEqual(stored, candidate);
    });
    if (!match) return undefined;
    const revokedAt = Date.parse(match.revokedAt);
    return Number.isFinite(revokedAt) && nowMs - revokedAt < REVOKED_DEVICE_MEMORY_MS ? match.reason : undefined;
  }

  /** Drops entries past their time (the hourly maintenance). */
  async pruneExpired(nowMs: number): Promise<void> {
    const before = this.entries.length;
    this.prune(nowMs);
    if (this.entries.length !== before) await this.persist();
  }

  private prune(nowMs: number): void {
    this.entries = this.entries
      .filter((entry) => {
        const revokedAt = Date.parse(entry.revokedAt);
        return Number.isFinite(revokedAt) && nowMs - revokedAt < REVOKED_DEVICE_MEMORY_MS;
      })
      .slice(-MAX_REVOKED_DEVICES);
  }

  private async persist(): Promise<void> {
    const file: RevokedDevicesFile = { version: 1, entries: this.entries };
    // A write that failed (a full disk) must not stop every later one.
    this.writing = this.writing.catch(() => {}).then(async () => {
      await ensureDirectory(this.dataDir);
      await writeJsonFileAtomic(this.path, file);
    });
    await this.writing;
  }
}
