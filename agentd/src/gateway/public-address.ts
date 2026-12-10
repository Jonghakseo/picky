/**
 * The phone's address (an https origin) for pairing links and the Web Push subject.
 *
 * Picky.app works it out (Tailscale's name, the Cloudflare address) and sends it in `hub.config`. A gateway the Host
 * started also runs while the app is closed (docs/host-background-mode.md U6), so it needs the address without the app:
 * - the Host's `Remote/host-remote-access.json` names the address it knows itself (the temporary Cloudflare address it
 *   runs, or the user's own Cloudflare URL);
 * - `Remote/public-url.json` keeps the last address the app sent, which covers Tailscale, whose name only the app asks.
 *
 * While the app is connected its address wins; otherwise the Host's, then the remembered one. Without any, push is off.
 */
import { readFileSync, unwatchFile, watchFile } from "node:fs";
import { rm } from "node:fs/promises";
import { parseHostRemoteAccessState } from "../remote/host-remote-access.js";
import { dataPath, readJsonFile, writeJsonFileAtomic } from "./storage.js";
import { errorMessage, logGateway } from "./log.js";

/** How often the Host's state file is looked at; the Host rewrites it when the tunnel gets an address. */
export const HOST_STATE_POLL_MS = 1_000;

interface RememberedAddress {
  version: 1;
  publicUrl: string;
  savedAt: string;
}

export interface PublicAddressOptions {
  dataDir: string;
  hostStateFile?: string;
  hubConnected: () => boolean;
  onChange: (publicUrl: string | undefined) => void;
  pollIntervalMs?: number;
}

export class PublicAddress {
  private hubUrl?: string;
  private remembered?: string;
  private hostUrl?: string;
  private effective?: string;
  private watching = false;
  private readonly path: string;

  constructor(private readonly options: PublicAddressOptions) {
    this.path = dataPath(options.dataDir, "public-url.json");
  }

  async start(): Promise<void> {
    const saved = await readJsonFile<RememberedAddress>(this.path);
    if (saved?.version === 1 && typeof saved.publicUrl === "string" && saved.publicUrl.startsWith("https://")) this.remembered = saved.publicUrl;
    const stateFile = this.options.hostStateFile;
    if (stateFile) {
      this.readHostState();
      watchFile(stateFile, { interval: this.options.pollIntervalMs ?? HOST_STATE_POLL_MS, persistent: false }, () => {
        this.readHostState();
        this.refresh();
      });
      this.watching = true;
    }
    this.refresh(true);
  }

  stop(): void {
    if (this.watching && this.options.hostStateFile) unwatchFile(this.options.hostStateFile);
    this.watching = false;
  }

  current(): string | undefined {
    return this.effective;
  }

  /** The app's `hub.config.publicUrl`: used while the app is connected, and remembered for when it is not. */
  noteHubAddress(publicUrl: string | undefined): void {
    const value = publicUrl?.trim() || undefined;
    this.hubUrl = value;
    if (value !== this.remembered) {
      this.remembered = value;
      // The user switched the entrance off or to loopback only: forget the old address too.
      const write = value
        ? writeJsonFileAtomic(this.path, { version: 1, publicUrl: value, savedAt: new Date().toISOString() } satisfies RememberedAddress)
        : rm(this.path, { force: true });
      void write.catch((error: unknown) => logGateway("public address not saved", { error: errorMessage(error) }));
    }
    this.refresh();
  }

  /** Recomputes the address (the app connected or left, the Host's file changed) and reports a change. */
  refresh(force = false): void {
    const next = this.options.hubConnected() ? this.hubUrl : this.hostUrl ?? this.remembered;
    if (!force && next === this.effective) return;
    this.effective = next;
    this.options.onChange(next);
  }

  private readHostState(): void {
    const stateFile = this.options.hostStateFile;
    if (!stateFile) return;
    try {
      const state = parseHostRemoteAccessState(JSON.parse(readFileSync(stateFile, "utf8")));
      this.hostUrl = state?.publicUrl?.startsWith("https://") ? state.publicUrl : undefined;
    } catch {
      this.hostUrl = undefined;
    }
  }
}
