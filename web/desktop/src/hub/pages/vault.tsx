import "@ui/hub/vault/vault.css";
import type { JSX } from "preact";
import { useEffect } from "preact/hooks";
import type { HubPageProps } from "@ui/hub/shell/registry";
import { VaultPage } from "@ui/hub/vault/VaultPage";
import type { HubPageModule } from "../host";
import { createVault, type VaultModel } from "../shared/vault";

function Vault({ model, ...props }: HubPageProps & { model: VaultModel }): JSX.Element {
  useEffect(() => model.follow(), []);
  return <VaultPage {...props} data={model.data.value} current={() => model.data.value} actions={model.actions} />;
}

export const page: HubPageModule = (host) => {
  const model = createVault(host);
  return { component: (props) => <Vault {...props} model={model} /> };
};
