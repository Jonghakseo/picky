import path from "node:path";
import { z } from "zod";
import { ConnectorStatusSchema, type ConnectorStatus } from "../features/connectors/schema.js";
import { folderKey } from "../platform/paths.js";
import { HostDocumentStore } from "./host-document-store.js";
import { REGISTRY_DIRECTORY } from "./registry.js";

interface PluginChoices {
  /** Decisions of the catalog the user answered with "Keep using", also ones this build no longer has. Sorted. */
  readonly keptRecommendations: readonly string[];
  /** The build whose skills were last put in place, by Pi folder. */
  readonly skillUpdates: Readonly<Record<string, string>>;
}

const PluginChoicesSchema: z.ZodType<PluginChoices> = z.object({ keptRecommendations: z.array(z.string()), skillUpdates: z.record(z.string(), z.string()) });
const EMPTY_CHOICES: PluginChoices = { keptRecommendations: [], skillUpdates: {} };

export interface PluginCatalogSnapshot {
  readonly revision: number;
  readonly seeded: boolean;
  readonly keptRecommendations: readonly string[];
  readonly connectors?: readonly ConnectorStatus[];
}

/**
 * What the plugin and connector pages keep, next to the daemon registry: `plugins.json`, the user's choices, and `connector-status.json`, the
 * last list of services. The second is only a copy of the daemon's answer (with account addresses, so for the user's eyes only like every
 * Host document); it is a file of its own so that one an older build cannot read does not take the choices with it.
 */
export class PluginCatalogStore {
  private readonly choices: HostDocumentStore<PluginChoices>;
  private readonly connectors: HostDocumentStore<ConnectorStatus[] | null>;
  readonly ready: Promise<void>;

  constructor(appSupportDir: string, now: () => number = Date.now) {
    const file = (name: string): string => path.join(appSupportDir, REGISTRY_DIRECTORY, name);
    this.choices = new HostDocumentStore(file("plugins.json"), { key: "plugins", schema: PluginChoicesSchema, empty: EMPTY_CHOICES, label: "plugin choices" }, now);
    this.connectors = new HostDocumentStore(file("connector-status.json"), { key: "connectors", schema: z.array(ConnectorStatusSchema).nullable(), empty: null, label: "connector status" }, now);
    this.ready = Promise.all([this.choices.ready, this.connectors.ready]).then(() => undefined);
  }

  snapshot(): PluginCatalogSnapshot {
    const [choices, connectors] = [this.choices.state(), this.connectors.state()];
    // Each grows with its own changes, so the sum does too.
    return { revision: choices.revision + connectors.revision, seeded: choices.seeded, keptRecommendations: choices.value.keptRecommendations, ...(connectors.value ? { connectors: connectors.value } : {}) };
  }

  async keep(ids: readonly string[]): Promise<void> {
    await this.choices.update((choices) => withKept(choices, ids));
  }

  /** Takes an app's own ids, once. What was kept here before stays. */
  async seedKept(ids: readonly string[]): Promise<void> {
    await this.choices.seed(EMPTY_CHOICES, () => withKept(this.choices.state().value, ids));
  }

  async rememberConnectors(connectors: ConnectorStatus[]): Promise<void> {
    await this.connectors.update(() => connectors);
  }

  updatedBuild(agentDir: string): string | undefined {
    return this.choices.state().value.skillUpdates[folderKey(agentDir)];
  }

  async noteUpdated(agentDir: string, build: string): Promise<void> {
    await this.choices.update((choices) => ({ ...choices, skillUpdates: { ...choices.skillUpdates, [folderKey(agentDir)]: build } }));
  }
}

const withKept = (choices: PluginChoices, ids: readonly string[]): PluginChoices => ({ ...choices, keptRecommendations: [...new Set([...choices.keptRecommendations, ...ids])].sort() });
