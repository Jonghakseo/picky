/**
 * Screens a first open does not need, loaded the first time one is drawn (ui/lazy.tsx): settings, pairing, the Home
 * Screen guide, a file preview, the New Pickle and quick capture sheets, and the share screen. They keep the first load inside its budget
 * (web/phone/build.mjs); the service worker precaches their chunks, so later opens are instant and work offline.
 */
import type { JSX } from "preact";
import { reloadFromNetwork } from "../app/app-update";
import { t } from "../app/i18n";
import { DocumentIcon, Spinner } from "../ui/icons";
import { lazyComponent, lazyFailureIsNewBuild, type LazyOptions } from "../ui/lazy";
import type { FilePreviewScreen as FilePreviewScreenType } from "./FilePreviewScreen";
import type { InboxAddSheetProps } from "./InboxAddSheet";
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

/**
 * A screen whose code did not arrive: "Try again", or "Reload" when the gateway already serves a newer build (the old
 * chunk is gone for good). A draft in a composer is kept across the reload (`AppStore.saveDraft`).
 */
function LoadFailed({ retry }: { retry: () => void }): JSX.Element {
  const updated = lazyFailureIsNewBuild();
  return (
    <div class="app-shell">
      <div class="app-scroll app-side-inset">
        <div class="preview-unsupported lazy-failed" role="alert">
          <DocumentIcon size={24} />
          <span class="preview-unsupported-title">{t(updated ? "remote.lazy.updated" : "remote.lazy.failed")}</span>
          <span class="preview-unsupported-body">{t(updated ? "remote.lazy.updated.body" : "remote.lazy.failed.body")}</span>
          <button class="primary-button lazy-retry" type="button" onClick={updated ? reloadFromNetwork : retry}>
            {t(updated ? "remote.lazy.reload" : "remote.lazy.retry")}
          </button>
        </div>
      </div>
    </div>
  );
}

const SCREEN: LazyOptions = { loading: LoadingRow, failed: (retry) => <LoadFailed retry={retry} /> };

export const SettingsScreen = lazyComponent<PropsOf<typeof SettingsScreenType>>(
  () => import("./secondary-screens").then((module) => module.SettingsScreen),
  SCREEN,
);
export const PairScreen = lazyComponent<PairScreenProps>(() => import("./secondary-screens").then((module) => module.PairScreen), SCREEN);
export const RemoteLockedScreen = lazyComponent<{ notSaved: boolean }>(() => import("./secondary-screens").then((module) => module.RemoteLockedScreen), SCREEN);
export const InstallScreen = lazyComponent<PropsOf<typeof InstallScreenType>>(
  () => import("./secondary-screens").then((module) => module.InstallScreen),
  SCREEN,
);
export const FilePreviewScreen = lazyComponent<PropsOf<typeof FilePreviewScreenType>>(
  () => import("./secondary-screens").then((module) => module.FilePreviewScreen),
  SCREEN,
);
export const NewPickleSheet = lazyComponent<PropsOf<typeof NewPickleSheetType>>(
  () => import("./secondary-screens").then((module) => module.NewPickleSheet),
  { place: "list" },
);
export const InboxAddSheet = lazyComponent<InboxAddSheetProps>(() => import("./secondary-screens").then((module) => module.InboxAddSheet), { place: "list" });
export const ShareScreen = lazyComponent<ShareScreenProps>(() => import("./secondary-screens").then((module) => module.ShareScreen), SCREEN);
