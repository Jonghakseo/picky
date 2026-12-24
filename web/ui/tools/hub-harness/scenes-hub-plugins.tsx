/** The Plugins, Integrations and Memory pages (hub-plugins-fixture.ts). */
import type { JSX } from "preact";
import "../../src/hub/integrations/integrations.css";
import "../../src/hub/memory/memory.css";
import "../../src/hub/plugins/plugins.css";
import { IntegrationsPage } from "../../src/hub/integrations/IntegrationsPage";
import { MemoryPage } from "../../src/hub/memory/MemoryPage";
import { PluginsPage } from "../../src/hub/plugins/PluginsPage";
import type { HubPageProps, HubPageRegistry } from "../../src/hub/shell/registry";
import * as host from "./hub-plugins-fixture";
import { expose } from "./expose";

expose({ host });

const Plugins = (props: HubPageProps): JSX.Element => <PluginsPage {...props} model={host.pluginsModel} />;
const Integrations = (props: HubPageProps): JSX.Element => <IntegrationsPage {...props} connectors={host.connectorsModel} github={host.githubModel} mcp={host.mcpModel} onUseExample={(text) => { host.pageActions.useExample(text); props.navigator.send({ type: "showConversation" }); }} onChooseClientFile={host.pageActions.chooseClientFile} />;
const Memory = (props: HubPageProps): JSX.Element => <MemoryPage {...props} model={host.memoryModel} />;

export const hubPluginsPages: HubPageRegistry = { plugins: { component: Plugins }, integrations: { component: Integrations }, memory: { component: Memory } };
