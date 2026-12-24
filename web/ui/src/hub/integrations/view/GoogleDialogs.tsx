/** What Google may be used for, before its page opens, and the tools that gives (`PickyHubGoogleConnectDialog`, `PickyHubGoogleToolsDialog`). */
import type { JSX } from "preact";
import { useState } from "preact/hooks";
import { t } from "../../../i18n";
import { HubButton } from "../../components/buttons";
import { HubModalHeader } from "../../components/modal";
import { HubCheckbox } from "../../components/toggles";
import { SmallLink } from "../../plugins/shared/parts";
import { endingNotice, SERVICE_TOOLS, serviceDetail, serviceTitle, WORKSPACE, type GoogleService } from "../model/connectors";

const POLICY = "https://developers.google.com/terms/api-services-user-data-policy";

export interface GoogleDialogProps {
  initial: readonly GoogleService[];
  connected: readonly GoogleService[];
  onOpenUrl: (url: string) => void;
  onClose: () => void;
  onConfirm: (services: GoogleService[]) => void;
}
export function GoogleDialog({ initial, connected, onOpenUrl, onClose, onConfirm }: GoogleDialogProps): JSX.Element {
  const [chosen, setChosen] = useState<ReadonlySet<GoogleService>>(new Set(initial));
  const toggle = (service: GoogleService): void => {
    const next = new Set(chosen);
    if (!next.delete(service)) next.add(service);
    setChosen(next);
  };
  const notice = endingNotice(connected, chosen);
  return (
    <div class="hp-form">
      <HubModalHeader title={t("hub.connectors.google.dialog.title")} onClose={onClose} />
      <p class="hp-form-intro">{t("hub.connectors.google.dialog.subtitle")}</p>
      <div class="hi-services">{WORKSPACE.map((service) => <HubCheckbox key={service} label={`${serviceTitle(service)}, ${serviceDetail(service)}`} isOn={chosen.has(service)} onChange={() => toggle(service)}><span class="hi-service"><strong>{serviceTitle(service)}</strong><span>{serviceDetail(service)}</span></span></HubCheckbox>)}</div>
      {notice && <p class="hp-small" role="status">{notice}</p>}
      <section class="hi-box"><h3>{t("hub.connectors.google.dataUse.title")}</h3><p>{t("hub.connectors.google.dataUse.body")}</p><SmallLink title={t("hub.connectors.google.dataUse.policy")} isLink onPress={() => onOpenUrl(POLICY)} /></section>
      <div class="hp-buttons hp-end"><HubButton title={t("common.cancel")} role="secondary" onPress={onClose} /><HubButton title={t("hub.connectors.google.dialog.confirm")} isEnabled={chosen.size > 0} onPress={() => onConfirm(WORKSPACE.filter((service) => chosen.has(service)))} /></div>
    </div>
  );
}

/** Tool names, by item where there are items. */
export function ToolsDialog({ title, meta, groups, onClose }: { title: string; meta?: string; groups: readonly { title?: string; tools: readonly string[] }[]; onClose: () => void }): JSX.Element {
  return (
    <div class="hp-form hp-form-spaced">
      <HubModalHeader title={title} meta={meta} onClose={onClose} />
      <div class={`hi-tools hb-selectable ${groups.some((group) => group.title) ? "hi-tools-tall" : ""}`} tabIndex={0}>{groups.map((group) => <section key={group.title}>{group.title && <h3>{group.title}</h3>}{group.tools.map((tool) => <code key={tool}>{tool}</code>)}</section>)}</div>
    </div>
  );
}
export const googleToolGroups = (services: readonly GoogleService[]): { title: string; tools: readonly string[] }[] => services.map((service) => ({ title: serviceTitle(service), tools: SERVICE_TOOLS[service] }));
