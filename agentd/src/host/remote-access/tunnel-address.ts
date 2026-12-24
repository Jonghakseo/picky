/**
 * What the page says about the temporary Cloudflare address besides the tunnel's own state: whether it reaches Picky, and whether phones
 * were paired at another one (`PickyRemoteAccessController`, `reconcileReachability` and `handleQuickTunnelState`).
 */
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomicSync } from "../../platform/atomic-file.js";
import type { Reachability, ReachabilityCheck } from "./reachability.js";

/** Remembers the last temporary address across restarts, so that a new one can be called out while the old phones are still listed. */
export interface AddressMemory {
  load(): string | undefined;
  save(url: string): void;
}

/** The Mac app keeps this in its own defaults; the Host in `Remote/quick-tunnel-address.json`. */
export function fileAddressMemory(file: string): AddressMemory {
  return {
    load: () => {
      try {
        const value = JSON.parse(readFileSync(file, "utf8")) as { url?: unknown } | null;
        return typeof value?.url === "string" ? value.url : undefined;
      } catch {
        return undefined;
      }
    },
    save: (url) => {
      try {
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        writeFileAtomicSync(file, `${JSON.stringify({ version: 1, url })}\n`, { temporaryPath: `${file}.tmp`, mode: 0o600 });
      } catch {
        // The only loss is a notice after the next restart.
      }
    },
  };
}

export class TunnelAddress {
  private url?: string;
  private isServed = false;
  private changed = false;
  private reachability: Reachability = { kind: "unchecked" };
  /** The address the result, or the check under way, is for. */
  private checkedUrl?: string;
  private check?: AbortController;
  private rechecking = false;

  constructor(private readonly runCheck: ReachabilityCheck, private readonly memory: AddressMemory, private readonly onChange: () => void) {}

  get hasChanged(): boolean {
    return this.changed;
  }
  get isRechecking(): boolean {
    return this.rechecking;
  }
  /** Cloudflare answers the address with something other than Picky. */
  get strangerStatus(): number | undefined {
    return this.url !== undefined && this.reachability.kind === "unreachable" ? this.reachability.status : undefined;
  }

  /** `url`: the running tunnel's address, while the settings use one. `isServed`: the gateway behind it runs. */
  update(url: string | undefined, isServed: boolean): void {
    if (url !== undefined && url !== this.url) {
      const previous = this.memory.load();
      if (previous !== undefined && previous !== url) this.changed = true;
      if (previous !== url) this.memory.save(url);
    }
    this.url = url;
    this.isServed = isServed;
    this.reconcile(false);
  }

  /** The user closed the notice, or a phone was paired at the new address. */
  settleChange(): void {
    if (!this.changed) return;
    this.changed = false;
    this.onChange();
  }

  recheck(): void {
    if (this.strangerStatus !== undefined && !this.check) this.reconcile(true);
  }

  /** The tunnel gets time to reconnect, and answers from around the sleep are not counted. */
  recheckAfterWake(): void {
    if (this.check || this.strangerStatus !== undefined) this.reconcile(true);
  }

  stop(): void {
    this.check?.abort();
    this.check = undefined;
  }

  /**
   * Once per address, and only while the gateway runs. A gateway that stops in the middle leaves the address unchecked; a finished result
   * stays with its address.
   */
  private reconcile(again: boolean): void {
    const { url } = this;
    if (url === undefined || !this.isServed) {
      const wasUnfinished = this.check !== undefined;
      this.stop();
      this.rechecking = false;
      if (wasUnfinished || url !== this.checkedUrl) {
        this.checkedUrl = undefined;
        this.reachability = { kind: "unchecked" };
      }
      return;
    }
    if (!again && this.checkedUrl === url) return;
    this.stop();
    this.rechecking = this.checkedUrl === url && this.reachability.kind === "unreachable";
    this.checkedUrl = url;
    if (!this.rechecking) this.reachability = { kind: "unchecked" };
    const check = new AbortController();
    this.check = check;
    this.onChange();
    void this.runCheck(url, check.signal).then((result) => {
      if (this.check !== check) return;
      this.check = undefined;
      this.reachability = result;
      this.rechecking = false;
      this.onChange();
    });
  }
}
