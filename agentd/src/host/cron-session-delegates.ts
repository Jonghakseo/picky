import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { renameWithRetry } from "../platform/atomic-file.js";
import { CRON_SESSION_RESERVATION_ENV, CronSessionDelegateInfoSchema, type CronSessionDelegateInfo } from "../domain/cron-session-delegate.js";
import { KeyedSerialQueue } from "../domain/keyed-serial-queue.js";
import type { LogField } from "../local-log.js";
import type { WakeOutcome } from "./scheduled-message-wake.js";

/**
 * Holds a sleeping Pickle's cron session lease (docs/per-pickle-daemon-topology.md, "Cron deliveries wake their child").
 *
 * A Pickle child that releases itself takes its Pi runtime, and with it the cron extension's live bridge, along. The cron daemon then
 * resumes the session with its own `pi --mode rpc` process, whose turn Picky never shows. So the Host holds the lease with the
 * extension's own delegate module while the child is gone:
 *
 * - After the child exits, the Host claims the lease (`claimDelegatedSessionOwner`). The extension told the child where the module is,
 *   and the child sent that with its idle release request.
 * - A cron delivery to the Host is answered `deferred` by the module (the daemon retries on its next tick), and the Host wakes the child.
 * - Before any child of the session starts, the Host turns the lease into a reservation and passes it in the child's environment. The
 *   extension in the child adopts it as it adopts a cron RPC reservation, and the daemon's retry reaches the child's own bridge: the turn
 *   runs there as a delivery to an awake Pickle does.
 * - A reservation the child did not adopt (it failed to start, or runs without the extension) is removed when that child exits or after
 *   `adoptionTimeoutMs`, and the Host quitting removes every lease it holds: the daemon falls back to its RPC resume, as before.
 *
 * Where each session's module is stays in `file`, so a Host started later holds the leases of Pickles that sleep across an app restart.
 */

export interface DelegatedSessionOwner {
  readonly state: string;
  reserveForSuccessor(): Promise<string>;
  releaseReservation(): "released" | "adopted" | "none";
  stop(): Promise<void>;
}

export interface CronSessionDelegateModule {
  claimDelegatedSessionOwner(options: { agentDir: string; sessionId: string; sessionFile: string; onDeferred?: (delivery: { id: string }) => void }): Promise<DelegatedSessionOwner>;
}

export interface CronSessionDelegatesOptions {
  /** Where the Host keeps each session's delegate between runs. */
  file: string;
  /** Whether the session has a child process now (starting, ready, or stopping). */
  hasChild(sessionId: string): boolean;
  /** The session's own file: nothing when it is gone, `archived` when nothing should wake it. */
  readSession(sessionId: string): Promise<{ archived?: true } | undefined>;
  /** Starts the session's child, as `warmSession` does. */
  wake(sessionId: string): WakeOutcome;
  /** Loads the cron package's delegate module; tests give a stand-in for the package. */
  loadModule?: (modulePath: string) => Promise<CronSessionDelegateModule>;
  /** A reservation no child adopted within this long is removed. Default 60 s: a child resumes its runtime within seconds of starting. */
  adoptionTimeoutMs?: number;
  /** While another owner holds the lease (the daemon's RPC run, a terminal Pi), the claim is tried again this often, up to `maxClaimRetries`. */
  claimRetryMs?: number;
  maxClaimRetries?: number;
  log?: (event: string, fields?: Record<string, LogField>) => void;
}

const DEFAULT_ADOPTION_TIMEOUT_MS = 60_000;
const DEFAULT_CLAIM_RETRY_MS = 30_000;
const DEFAULT_MAX_CLAIM_RETRIES = 20;

const StoredDelegatesSchema = z.object({ version: z.literal(1), sessions: z.record(z.string(), CronSessionDelegateInfoSchema) });

export class CronSessionDelegates {
  readonly ready: Promise<void>;
  private readonly infos = new Map<string, CronSessionDelegateInfo>();
  private readonly owners = new Map<string, DelegatedSessionOwner>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly queue = new KeyedSerialQueue();
  private persistChain: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(private readonly options: CronSessionDelegatesOptions) {
    this.ready = this.load();
  }

  /** The child sent its idle release request: where its session's delegate is, or nothing when its runtime has no cron bridge. */
  noteIdleRelease(sessionId: string, info: CronSessionDelegateInfo | undefined): void {
    const known = this.infos.get(sessionId);
    if (info) this.infos.set(sessionId, info);
    else this.infos.delete(sessionId);
    if (JSON.stringify(known) !== JSON.stringify(info)) this.persist();
  }

  /** A child of the session exited: a reservation it did not adopt goes, and the Host holds the lease while the Pickle sleeps. */
  childExited(sessionId: string): Promise<void> {
    return this.queue.run(sessionId, async () => {
      this.releaseReservation(sessionId, "child exited");
      await this.claim(sessionId, 0);
    });
  }

  /**
   * Right before a child of the session starts: the lease the Host holds becomes a reservation for that child, passed in its
   * environment. Nothing when the Host holds none.
   */
  environmentForChild(sessionId: string): Promise<Record<string, string>> {
    return this.queue.run(sessionId, async (): Promise<Record<string, string>> => {
      this.clearTimer(sessionId);
      const owner = this.owners.get(sessionId);
      if (!owner || owner.state !== "active") return {};
      try {
        const reservation = await owner.reserveForSuccessor();
        this.log("cron session lease reserved for child", { sessionId });
        this.arm(sessionId, this.options.adoptionTimeoutMs ?? DEFAULT_ADOPTION_TIMEOUT_MS, () => {
          // A child that never started (its spawn failed before a process existed) leaves the Pickle asleep: the lease is taken again.
          void this.queue.run(sessionId, async () => {
            this.releaseReservation(sessionId, "adoption window ended");
            await this.claim(sessionId, 0);
          });
        });
        return { [CRON_SESSION_RESERVATION_ENV]: reservation };
      } catch (error) {
        this.log("cron session lease reservation failed", { sessionId, error: message(error) });
        await this.stopOwner(sessionId);
        return {};
      }
    });
  }

  /** Once the primary is ready (a wake lends the lease from it): the Host holds the lease of every Pickle that sleeps now. */
  async start(): Promise<void> {
    await this.ready;
    await Promise.all([...this.infos.keys()].map((sessionId) => this.queue.run(sessionId, () => this.claim(sessionId, 0))));
  }

  /** The Host quits: every lease it holds goes, so the cron daemon resumes those sessions itself. */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    await Promise.allSettled([...this.owners.keys()].map((sessionId) => this.stopOwner(sessionId)));
    await this.persistChain;
  }

  /** Whether the Host holds the session's lease (active or reserved for a starting child). */
  holds(sessionId: string): boolean {
    return this.owners.has(sessionId);
  }

  private async claim(sessionId: string, retries: number): Promise<void> {
    this.clearTimer(sessionId);
    const info = this.infos.get(sessionId);
    if (this.stopped || !info || this.owners.has(sessionId) || this.options.hasChild(sessionId)) return;
    const stored = await this.options.readSession(sessionId).catch(() => undefined);
    if (!stored) {
      // The Pickle is gone: nothing will ever wake it.
      this.infos.delete(sessionId);
      this.persist();
      return;
    }
    if (stored.archived === true) return;
    let owner: DelegatedSessionOwner;
    try {
      const module = await (this.options.loadModule ?? loadDelegateModule)(info.modulePath);
      owner = await module.claimDelegatedSessionOwner({
        agentDir: info.agentDir,
        sessionId: info.piSessionId,
        sessionFile: info.piSessionFile,
        onDeferred: () => this.deliveryDeferred(sessionId),
      });
    } catch (error) {
      const busy = (error as { code?: unknown } | null)?.code === "busy";
      this.log("cron session lease not taken", { sessionId, busy, error: message(error) });
      if (busy && retries < (this.options.maxClaimRetries ?? DEFAULT_MAX_CLAIM_RETRIES)) {
        this.arm(sessionId, this.options.claimRetryMs ?? DEFAULT_CLAIM_RETRY_MS, () => { void this.queue.run(sessionId, () => this.claim(sessionId, retries + 1)); });
      }
      return;
    }
    // A child may have started, or the Host begun to stop, while the module loaded: the lease is not kept then.
    if (this.stopped || this.options.hasChild(sessionId)) {
      await owner.stop().catch(() => undefined);
      return;
    }
    this.owners.set(sessionId, owner);
    this.log("cron session lease held for sleeping Pickle", { sessionId });
  }

  /**
   * The delegate answered a delivery `deferred`: the child is started so the daemon's retry finds it. A Pickle archived or deleted
   * while it slept is not woken; without the lease the daemon resumes it as it did before.
   */
  private deliveryDeferred(sessionId: string): void {
    void this.queue.run(sessionId, async () => {
      if (this.stopped || !this.owners.has(sessionId)) return;
      const stored = await this.options.readSession(sessionId).catch(() => undefined);
      const outcome = !stored || stored.archived === true ? "unavailable" : this.options.wake(sessionId);
      this.log("cron delivery wakes Pickle", { sessionId, outcome });
      // A Pickle that cannot have a child would make every delivery wait. A child that runs already did not get the lease (it started
      // some other way), and only its own bridge can take deliveries.
      if (outcome === "unavailable" || outcome === "awake") await this.stopOwner(sessionId);
    });
  }

  private releaseReservation(sessionId: string, reason: string): void {
    const owner = this.owners.get(sessionId);
    if (!owner || owner.state !== "reserved") return;
    this.clearTimer(sessionId);
    this.owners.delete(sessionId);
    let outcome: string;
    try {
      outcome = owner.releaseReservation();
    } catch (error) {
      outcome = `failed: ${message(error)}`;
    }
    this.log("cron session reservation ended", { sessionId, reason, outcome });
  }

  private async stopOwner(sessionId: string): Promise<void> {
    this.clearTimer(sessionId);
    const owner = this.owners.get(sessionId);
    if (!owner) return;
    this.owners.delete(sessionId);
    await owner.stop().catch((error: unknown) => this.log("cron session lease release failed", { sessionId, error: message(error) }));
  }

  private arm(sessionId: string, delayMs: number, fire: () => void): void {
    this.clearTimer(sessionId);
    if (this.stopped) return;
    const timer = setTimeout(() => {
      if (this.timers.get(sessionId) === timer) this.timers.delete(sessionId);
      fire();
    }, delayMs);
    timer.unref?.();
    this.timers.set(sessionId, timer);
  }

  private clearTimer(sessionId: string): void {
    const timer = this.timers.get(sessionId);
    if (timer) clearTimeout(timer);
    this.timers.delete(sessionId);
  }

  private async load(): Promise<void> {
    try {
      const parsed = StoredDelegatesSchema.safeParse(JSON.parse(await readFile(this.options.file, "utf8")));
      if (!parsed.success) return;
      for (const [sessionId, info] of Object.entries(parsed.data.sessions)) if (!this.infos.has(sessionId)) this.infos.set(sessionId, info);
    } catch {
      // No file yet, or one that cannot be read: the leases come back as Pickles go to sleep.
    }
  }

  private persist(): void {
    const body = `${JSON.stringify({ version: 1, sessions: Object.fromEntries(this.infos) })}\n`;
    this.persistChain = this.persistChain.then(async () => {
      try {
        await mkdir(path.dirname(this.options.file), { recursive: true });
        const temporary = `${this.options.file}.${process.pid}.tmp`;
        await writeFile(temporary, body, { mode: 0o600 });
        await renameWithRetry(temporary, this.options.file);
      } catch (error) {
        this.log("cron session delegates not saved", { error: message(error) });
      }
    });
  }

  private log(event: string, fields?: Record<string, LogField>): void {
    this.options.log?.(event, fields);
  }
}

/** The installed module, read again when the package was updated (its file changed) so a lease is never held with old code. */
async function loadDelegateModule(modulePath: string): Promise<CronSessionDelegateModule> {
  const { mtimeMs } = await stat(modulePath);
  const loaded = (await import(`${pathToFileURL(modulePath).href}?v=${Math.trunc(mtimeMs)}`)) as Partial<CronSessionDelegateModule>;
  if (typeof loaded.claimDelegatedSessionOwner !== "function") throw new Error("the cron package has no session delegate");
  return loaded as CronSessionDelegateModule;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function cronSessionDelegatesPath(appSupportDir: string): string {
  return path.join(appSupportDir, "cron-session-delegates.json");
}
