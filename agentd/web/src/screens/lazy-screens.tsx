/**
 * Screens a first open does not need, loaded the first time one is drawn (ui/lazy.tsx): settings, pairing, the Home
 * Screen guide, a file preview, the New Pickle sheet and the share screen. They keep the first load inside its budget
 * (web/build.mjs); the service worker precaches their chunks, so later opens are instant and work offline.
 */
import type { JSX } from "preact";
import { t } from "../app/i18n";
import { Spinner } from "../ui/icons";
import { lazyComponent } from "../ui/lazy";
import type { FilePreviewScreen as FilePreviewScreenType } from "./FilePreviewScreen";
import type { InstallScreen as InstallScreenType } from "./InstallScreen";
import type { NewPickleSheet as NewPickleSheetType } from "./NewPickleSheet";
import type { PairScreenProps } from "./PairScreen";
import type { SettingsScreen as SettingsScreenType } from "./SettingsScreen";
import type { ShareScreenProps } from "./ShareScreen";

type PropsOf<T> = T extends (props: infer P) => unknown ? P : never;

function LoadingRow(): JSX.Element {
  return (
    <div class="app-shell" aria-busy="true">
      <div class="loading-row">
        <Spinner />
        <span>{t("remote.loading")}</span>
      </div>
    </div>
  );
}

export const SettingsScreen = lazyComponent<PropsOf<typeof SettingsScreenType>>(
  () => import("./secondary-screens").then((module) => module.SettingsScreen),
  LoadingRow,
);
export const PairScreen = lazyComponent<PairScreenProps>(() => import("./secondary-screens").then((module) => module.PairScreen), LoadingRow);
export const InstallScreen = lazyComponent<PropsOf<typeof InstallScreenType>>(
  () => import("./secondary-screens").then((module) => module.InstallScreen),
  LoadingRow,
);
export const FilePreviewScreen = lazyComponent<PropsOf<typeof FilePreviewScreenType>>(
  () => import("./secondary-screens").then((module) => module.FilePreviewScreen),
  LoadingRow,
);
export const NewPickleSheet = lazyComponent<PropsOf<typeof NewPickleSheetType>>(() =>
  import("./secondary-screens").then((module) => module.NewPickleSheet),
);
export const ShareScreen = lazyComponent<ShareScreenProps>(() => import("./secondary-screens").then((module) => module.ShareScreen), LoadingRow);
