/** The Tailscale part of the Remote access page (`PickyRemoteAccessController`, "Tailscale"): what the rows say, and Serve on and off. */
import { serveIsEmpty, ServeOwnership, startServe, stopServe, TailscaleError, tailscaleStatus, type TailscaleFailure, type TailscaleRunner, type TailscaleStatus } from "./tailscale.js";
import type { RemoteAccessSettings } from "./settings.js";

export interface TailscaleView {
  setup: "connected" | "notConnected" | "notInstalled";
  name?: string;
  isServing: boolean;
  isBusy: boolean;
  /** Without an app the user signs in from a terminal. */
  canOpenApp: boolean;
  error?: TailscaleFailure;
}

export interface TailscaleEntranceOptions {
  runner: TailscaleRunner;
  /** `<app support>/Remote`. */
  directory: string;
  settings: () => Pick<RemoteAccessSettings, "enabled" | "entrance" | "port">;
  onChange: () => void;
}

export class TailscaleEntrance {
  private status?: TailscaleStatus;
  private failure?: TailscaleFailure;
  private installed: boolean;
  private canOpenApp = false;
  private isBusy = false;
  /** Only a change of Serve makes a read under way stale; reads at the same time each have their own result. */
  private serveRevision = 0;
  private release?: Promise<void>;
  private readonly ownership: ServeOwnership;

  constructor(private readonly options: TailscaleEntranceOptions) {
    this.ownership = new ServeOwnership(options.directory);
    this.installed = options.runner.isInstalled();
  }

  view(): TailscaleView {
    const { status } = this;
    return {
      setup: !this.installed ? "notInstalled" : status?.isConnected ? "connected" : "notConnected",
      ...(status?.magicDnsName === undefined ? {} : { name: status.magicDnsName }),
      isServing: status?.isServing ?? false,
      isBusy: this.isBusy,
      canOpenApp: this.canOpenApp,
      ...(this.failure ? { error: this.failure } : {}),
    };
  }

  /** The name phones can open. A signed-out computer still reports its old one, which none can. */
  hostname(): string | undefined {
    return this.installed && this.status?.isConnected ? this.status.magicDnsName : undefined;
  }

  openApp(): void {
    this.options.runner.openApp();
  }

  /** Looks for the program again first, so that an install shows without a restart. */
  async refresh(): Promise<void> {
    const revision = this.serveRevision;
    const { runner } = this.options;
    this.installed = runner.isInstalled();
    if (!this.installed) {
      this.status = undefined;
      this.failure = undefined;
      this.options.onChange();
      return;
    }
    let status: TailscaleStatus | undefined;
    let failure: TailscaleFailure | undefined;
    try {
      status = await tailscaleStatus(runner);
    } catch (error) {
      failure = failureOf(error);
    }
    if (this.serveRevision !== revision) return;
    const { receipt } = this.ownership;
    if (status?.canVerifyServe && receipt && !sameReceipt(status.gatewayProxy, receipt)) this.ownership.forget();
    this.status = status;
    this.failure = failure;
    this.canOpenApp = runner.canOpenApp();
    this.options.onChange();
  }

  /**
   * Turns Picky's own Serve off after the entrance moved away from it. A matching port alone is never enough, and the receipt is used up
   * before the attempt, so that a proxy somebody makes later by hand cannot inherit it.
   */
  releaseServe(port: number): Promise<void> {
    const { receipt } = this.ownership;
    const { runner, settings } = this.options;
    if (this.release) return this.release;
    if (!receipt || !runner.isInstalled()) return Promise.resolve();
    const revision = this.serveRevision;
    this.release = (async () => {
      const current = await tailscaleStatus(runner).catch(() => undefined);
      if (this.serveRevision !== revision || this.isBusy || !sameReceipt(this.ownership.receipt, receipt) || !current?.canVerifyServe) return;
      if (!sameReceipt(current.gatewayProxy, receipt)) {
        this.ownership.forget();
        return;
      }
      if (receipt.port !== port || wantsServe(settings()) || !this.ownership.forget()) return;
      this.setBusy(true);
      try {
        await stopServe(runner).catch(() => undefined);
        this.serveRevision += 1;
        await this.refresh();
      } finally {
        this.setBusy(false);
      }
    })().finally(() => { this.release = undefined; });
    return this.release;
  }

  /** The user's button. A configuration that was there before is never claimed, even when the program says it worked. */
  async setServe(enabled: boolean): Promise<void> {
    if (this.isBusy) return;
    const { runner, settings } = this.options;
    this.setBusy(true);
    const { port } = settings();
    this.ownership.forget();
    let failure: TailscaleFailure | undefined;
    try {
      if (enabled) {
        const wasEmpty = await serveIsEmpty(runner).catch(() => false);
        await startServe(runner, port);
        const status = wasEmpty ? await tailscaleStatus(runner).catch(() => undefined) : undefined;
        if (status?.isConnected && status.gatewayProxy?.port === port) this.record(status.gatewayProxy);
      } else {
        await stopServe(runner);
      }
    } catch (error) {
      failure = failureOf(error);
    }
    this.serveRevision += 1;
    await this.refresh();
    // The command's own words, not the status read after it: they carry the link that turns certificates on.
    if (failure) this.failure = failure;
    this.setBusy(false);
    if (enabled && !wantsServe(settings())) await this.releaseServe(port);
  }

  private record(proxy: { hostname: string; port: number }): void {
    try {
      this.ownership.record(proxy);
    } catch {
      // Without a receipt Picky leaves the entry alone, which is the safe side.
    }
  }

  private setBusy(isBusy: boolean): void {
    this.isBusy = isBusy;
    this.options.onChange();
  }
}

const wantsServe = ({ enabled, entrance }: Pick<RemoteAccessSettings, "enabled" | "entrance">): boolean => enabled && entrance === "tailscale";
const sameReceipt = (left: { hostname: string; port: number } | undefined, right: { hostname: string; port: number }): boolean => left?.hostname === right.hostname && left.port === right.port;
const failureOf = (error: unknown): TailscaleFailure => (error instanceof TailscaleError ? error.failure : { code: "commandFailed", message: error instanceof Error ? error.message : String(error) });
