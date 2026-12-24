/** Plugins worth trying (`PickyHubDashboardPage.pluginsSection`). The catalog and the details are the Plugins package's. */
import type { ComponentChildren, JSX } from "preact";
import { t } from "../../i18n";
import { HubButton, HubGlyphButton } from "../components/buttons";
import { useHub } from "../components/environment";
import { confirm } from "../components/modal";
import { HubInlineStatus } from "../components/states";
import { DIALOG_WIDTH } from "../constants";

export interface RecommendedPlugin {
  id: string;
  title: string;
  summary: string;
  isInstalled: boolean;
  isBusy: boolean;
  error?: string;
}
export interface PluginActions {
  install(id: string): void;
  remove(id: string): void;
}
/** `present(width:)` of the question. */
const REMOVE_WIDTH = 390;

export function RecommendedPlugins({ plugins, error, feedback, renderDetail, actions }: { plugins: readonly RecommendedPlugin[]; /** The catalog's last failure and its last success. */ error?: string; feedback?: string; renderDetail: (id: string, close: () => void) => ComponentChildren; actions: PluginActions }): JSX.Element {
  const { modals } = useHub();
  if (plugins.length === 0) return <div class="hb-card hd-note"><HubInlineStatus tone="neutral" message={t("hub.dashboard.plugins.empty")} /></div>;
  const remove = ({ id, title }: RecommendedPlugin): void => void confirm(modals, { width: REMOVE_WIDTH, title: t("hub.dashboard.plugins.remove.title"), message: t("hub.dashboard.plugins.remove.message", title), confirmTitle: t("hub.dashboard.plugins.remove.confirm"), onConfirm: () => actions.remove(id) });
  // A row says its own failure; the line below is for one that no row has.
  const isElsewhere = error !== undefined && !plugins.some((plugin) => plugin.error === error);
  return (
    <>
      <div class="hb-card hd-plugins">
        {plugins.map((plugin) => (
          <div key={plugin.id} class="hd-plugin">
            <div>
              <span><strong>{plugin.title}</strong><HubGlyphButton icon="info.circle" size={15} label={t("hub.dashboard.plugins.detail")} onPress={() => modals.present({ width: DIALOG_WIDTH.standard, label: plugin.title, content: () => renderDetail(plugin.id, () => modals.dismiss()) })} /></span>
              <p class="hb-selectable">{plugin.summary}</p>
              {plugin.isInstalled ? (
                <button type="button" class="hd-installed hb-focus" disabled={plugin.isBusy} aria-label={t("hub.dashboard.plugins.remove")} onClick={() => remove(plugin)}><span>{t("hub.dashboard.plugins.installed")}</span><span>{t("hub.dashboard.plugins.remove")}</span></button>
              ) : <HubButton title={t("hub.dashboard.plugins.install")} isBusy={plugin.isBusy} onPress={() => actions.install(plugin.id)} />}
            </div>
            {plugin.error !== undefined && <HubInlineStatus tone="error" message={plugin.error} />}
          </div>
        ))}
      </div>
      {isElsewhere ? <HubInlineStatus tone="error" message={error} /> : feedback !== undefined && <HubInlineStatus tone="success" message={feedback} />}
    </>
  );
}
