/**
 * The dock alone, as the Swift gallery draws it (`rendersActualDockCasesWhenRequested` in PickyHUDDockChromeTests.swift): one
 * scene named like its picture, `<s|m|l>-<light|dark>-<vertical|horizontal>-<scene>`, 20 points inside a transparent page.
 */
import type { JSX } from "preact";
import { useLayoutEffect } from "preact/hooks";
import type { DockModel } from "../dock/model";
import { MinimizedDock, Rail, type RailProps } from "../dock/Rail";
import { withCollapse } from "../dock/layout";
import { dockMetrics, dockSizeKey, type DockSide } from "../tokens";
import { REFERENCE_NOW, presetOfLetter, referenceScene, type ReferenceScene } from "./recordings";

const nothing = (): void => {};
const NO_ACTIONS: RailProps["actions"] = {
  toggleCard: nothing, toggleArmed: nothing, archive: nothing, setCollapsed: nothing, setGroupColor: nothing, removeGroup: nothing, moveSession: nothing, moveGroup: nothing, setPreset: nothing,
  setPinned: nothing, minimize: nothing, dragDock: nothing, toggleOrientation: nothing, flashed: nothing, openRowMenu: nothing, openGroupMenu: nothing, openColorMenu: nothing, openNew: nothing,
  openArchive: nothing, snoozeAlarm: nothing, dismissAlarm: nothing, openMail: nothing, dismissMail: nothing, openMeeting: nothing, pressMeeting: nothing,
};

export function ReferencePage({ name, fontScale, edge }: { name: string; fontScale: number; edge?: DockSide }): JSX.Element {
  const [letter = "m", theme, orientation, ...rest] = name.split("-");
  const minimized = name.startsWith("minimized-");
  const side: DockSide = edge ?? (orientation === "horizontal" ? "bottom" : "right");
  const metrics = dockMetrics(presetOfLetter(letter), fontScale);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = minimized ? name.slice("minimized-".length) : theme;
    document.documentElement.classList.remove("is-browser");
  }, []);
  const at = { position: "absolute", left: "20px", top: "20px" } as const;
  if (minimized) return <div data-dock-size={dockSizeKey(metrics.preset)}><div style={at}><MinimizedDock unread={0} onRestore={nothing} onDrag={nothing} /></div></div>;
  const scene = referenceScene(rest.join("-") as ReferenceScene, side);
  const model: DockModel = {
    layout: withCollapse(scene.dock.entries, {}), rows: scene.dock.rows, side, metrics, available: scene.available, flashing: new Set(), canEdit: true, pinned: false, showsNumbers: false, now: REFERENCE_NOW, locale: "ko",
    ...(scene.openId ? { openId: scene.openId } : {}), ...(scene.armed ? { armed: scene.armed } : {}), ...(scene.alarm ? { alarm: scene.alarm } : {}), ...(scene.mail ? { mail: scene.mail } : {}),
  };
  return (
    <div data-reference={name} data-dock-size={dockSizeKey(metrics.preset)}>
      <div style={at}><Rail model={model} actions={NO_ACTIONS} held={false} addingTo={undefined} still={{ expanded: scene.expanded, ...(scene.hoversMail ? { hovers: "mail" } : {}) }} /></div>
    </div>
  );
}
