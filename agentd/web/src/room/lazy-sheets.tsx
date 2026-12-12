/**
 * Room sheets and menus a first open does not need, loaded the first time one opens (ui/lazy.tsx), so the first load stays inside
 * its budget (web/build.mjs). The service worker precaches the chunk. Their stylesheets stay with the entry.
 */
import type { ComponentProps } from "preact";
import { lazyComponent } from "../ui/lazy";
import type { SendTimingMenu as SendTimingMenuType } from "./composer/SendTimingMenu";
import type { ContextUsageSheet as ContextUsageSheetType } from "./ContextUsageSheet";
import type { ReportSheet as ReportSheetType } from "./ReportSheet";
import type { RewindSheet as RewindSheetType } from "./RewindSheet";
import type { MainRoomMenu as MainRoomMenuType, RenameSheet as RenameSheetType, RoomMenu as RoomMenuType } from "./RoomMenu";

export const ContextUsageSheet = lazyComponent<ComponentProps<typeof ContextUsageSheetType>>(() =>
  import("./room-sheets").then((module) => module.ContextUsageSheet),
);
export const ReportSheet = lazyComponent<ComponentProps<typeof ReportSheetType>>(() => import("./room-sheets").then((module) => module.ReportSheet));
export const RewindSheet = lazyComponent<ComponentProps<typeof RewindSheetType>>(() => import("./room-sheets").then((module) => module.RewindSheet));
export const RoomMenu = lazyComponent<ComponentProps<typeof RoomMenuType>>(() => import("./room-sheets").then((module) => module.RoomMenu));
export const MainRoomMenu = lazyComponent<ComponentProps<typeof MainRoomMenuType>>(() => import("./room-sheets").then((module) => module.MainRoomMenu));
export const RenameSheet = lazyComponent<ComponentProps<typeof RenameSheetType>>(() => import("./room-sheets").then((module) => module.RenameSheet));
export const SendTimingMenu = lazyComponent<ComponentProps<typeof SendTimingMenuType>>(() =>
  import("./room-sheets").then((module) => module.SendTimingMenu),
);
