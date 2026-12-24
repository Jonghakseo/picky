/**
 * Room sheets and menus a first open does not need, loaded the first time one opens (ui/lazy.tsx), so the first load stays inside
 * its budget (web/phone/build.mjs). The service worker precaches the chunk. Their stylesheets stay with the entry.
 */
import type { ComponentProps } from "preact";
import { lazyComponent, type LazyOptions } from "../ui/lazy";
import type { SendTimingMenu as SendTimingMenuType } from "./composer/SendTimingMenu";
import type { SettingsSheet as SettingsSheetType } from "./composer/SettingsSheet";
import type { ContextUsageSheet as ContextUsageSheetType } from "./ContextUsageSheet";
import type { ReportSheet as ReportSheetType } from "./ReportSheet";
import type { RewindSheet as RewindSheetType } from "./RewindSheet";
import type { MainRoomMenu as MainRoomMenuType, RenameSheet as RenameSheetType, RoomMenu as RoomMenuType } from "./RoomMenu";

/** A sheet whose code did not arrive closes (its owner's `onLoadFailed`) and the room says so above the composer. */
const SHEET: LazyOptions = { place: "room" };

export const ContextUsageSheet = lazyComponent<ComponentProps<typeof ContextUsageSheetType>>(() =>
  import("./room-sheets").then((module) => module.ContextUsageSheet),
  SHEET,
);
export const ReportSheet = lazyComponent<ComponentProps<typeof ReportSheetType>>(() => import("./room-sheets").then((module) => module.ReportSheet), SHEET);
export const RewindSheet = lazyComponent<ComponentProps<typeof RewindSheetType>>(() => import("./room-sheets").then((module) => module.RewindSheet), SHEET);
export const RoomMenu = lazyComponent<ComponentProps<typeof RoomMenuType>>(() => import("./room-sheets").then((module) => module.RoomMenu), SHEET);
export const MainRoomMenu = lazyComponent<ComponentProps<typeof MainRoomMenuType>>(() => import("./room-sheets").then((module) => module.MainRoomMenu), SHEET);
export const RenameSheet = lazyComponent<ComponentProps<typeof RenameSheetType>>(() => import("./room-sheets").then((module) => module.RenameSheet), SHEET);
export const SendTimingMenu = lazyComponent<ComponentProps<typeof SendTimingMenuType>>(() =>
  import("./room-sheets").then((module) => module.SendTimingMenu),
  SHEET,
);
export const SettingsSheet = lazyComponent<ComponentProps<typeof SettingsSheetType>>(() =>
  import("./room-sheets").then((module) => module.SettingsSheet),
  SHEET,
);
