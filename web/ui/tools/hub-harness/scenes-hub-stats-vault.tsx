/** The Statistics and Vault pages. `&tab=` opens a tab of the statistics; `&items=` fills the Vault (vault-fixture.ts). */
import type { JSX } from "preact";
import { useEffect } from "preact/hooks";
import "../../src/hub/statistics/statistics.css";
import "../../src/hub/vault/vault.css";
import type { StatisticsTab } from "../../src/hub/model/navigator";
import type { HubPageProps, HubPageRegistry } from "../../src/hub/shell/registry";
import { StatisticsPage } from "../../src/hub/statistics/StatisticsPage";
import { changeStatistics, GALLERY_NOW, longSnapshot, showSnapshot, statistics, statisticsActions, usageSnapshot } from "./statistics-fixture";
import { VaultPage } from "../../src/hub/vault/VaultPage";
import { changeVault, holdVault, importReview, vault, vaultActions, vaultAnswers, VAULT_NOW } from "./vault-fixture";
import { expose } from "./expose";
import { Limits } from "./scenes-hub-limits";

expose({ statistics, changeStatistics, showSnapshot, longSnapshot, usageSnapshot, vault, changeVault, holdVault, vaultAnswers, importReview });

const query = new URLSearchParams(location.search);

function Statistics(props: HubPageProps): JSX.Element {
  useEffect(() => { if (query.has("tab")) props.navigator.send({ type: "showStatistics", tab: query.get("tab") as StatisticsTab }); }, []);
  return <StatisticsPage {...props} data={statistics.value} actions={statisticsActions} week={{ firstDay: 0, weekend: [6, 0] }} now={() => GALLERY_NOW} {...(query.has("limits") ? { planLimits: () => <Limits isActive={props.isActive} /> } : {})} />;
}

const Vault = (props: HubPageProps): JSX.Element => <VaultPage {...props} data={vault.value} current={() => vault.value} actions={vaultActions} now={() => VAULT_NOW} />;

export const statsVaultPages: HubPageRegistry = { statistics: { component: Statistics }, vault: { component: Vault } };
