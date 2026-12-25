/** Every change of a setting goes to its owner here, at once or when the Host is back (`PickyCoreSettingsMirror.sendPendingEdits`). */
import { HeldSettings, type SettingsOwner } from "./held-settings";
import { HostCommandError } from "./host/errors";
import type { HostClient, HostCommand } from "./host/host-client";
import { errorMessage, type Log } from "./log";
import type { SettingChange } from "./page/protocol";
import type { Settings } from "./settings";

export interface SettingsDeliveryOptions {
  host: Pick<HostClient, "send">;
  settings: Settings;
  onChanged(): void;
  log: Log;
}

const command = (owner: SettingsOwner, changes: readonly SettingChange[]): HostCommand => (owner === "app"
  ? { type: "changeAppSettings", changes }
  : { type: "updateCoreSettings", value: Object.fromEntries(changes.map((change) => [change.path[0], "value" in change ? change.value : undefined])) });

export class SettingsDelivery {
  private readonly sending = new Set<SettingsOwner>();
  /** Changes the owner did not answer yet: the newest of each setting. */
  private readonly unanswered = new HeldSettings();

  constructor(private readonly options: SettingsDeliveryOptions) {}

  /** Done when the owner has it, or when it waits for the Host, also because the connection went before the answer: setting it twice does no harm. Rejects when the owner refused, or nobody ever said what the settings are. */
  async change(owner: SettingsOwner, changes: readonly SettingChange[]): Promise<void> {
    const { host, settings, onChanged } = this.options;
    settings.held.forget(owner, changes);
    this.unanswered.hold(owner, changes);
    try {
      await host.send(command(owner, changes));
    } catch (error) {
      if (error instanceof HostCommandError || settings.state()[owner] === null) throw error;
      // One that was changed again meanwhile is not the user's wish any more.
      const newest = this.unanswered.list(owner);
      settings.held.hold(owner, changes.filter((change) => newest.includes(change)));
      onChanged();
    } finally {
      this.unanswered.settle(owner, changes);
    }
  }

  /** The owner said what it has: what waited for it goes there. */
  async deliver(owner: SettingsOwner): Promise<void> {
    const { host, settings, onChanged, log } = this.options;
    const changes = settings.held.list(owner);
    if (changes.length === 0 || this.sending.has(owner)) return;
    this.sending.add(owner);
    try {
      await host.send(command(owner, changes));
      settings.held.settle(owner, changes);
    } catch (error) {
      log("settings changed while the Host was away were not taken", { owner, error: errorMessage(error) });
      // Without an answer they go again with the next connection. A refusal gives the settings back to the Host.
      if (error instanceof HostCommandError) settings.held.settle(owner, changes);
    } finally {
      this.sending.delete(owner);
      onChanged();
    }
  }
}
