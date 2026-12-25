/** Popovers and pickers in every place of a window, and what happens around them while they are open. */
import { signal } from "@preact/signals";
import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import { HubButton } from "../../src/hub/components/buttons";
import { HubMenuPicker } from "../../src/hub/components/menus";
import { HubPopover, type PopoverEdge } from "../../src/hub/components/popover";
import { HubCheckbox, HubSwitch } from "../../src/hub/components/toggles";
import { t } from "../../src/i18n";
import { expose } from "./expose";

const popovers = signal({ isThere: true, rows: ["one", "two", "three"], pickers: 0, stored: "gone" as string, isOn: true });
expose({ popovers });

function Placed({ id, edge, style }: { id: string; edge: PopoverEdge; style: Record<string, string> }): JSX.Element {
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <div style={{ position: "absolute", ...style }}>
      <HubButton id={id} title={id} role="secondary" buttonRef={button} onPress={() => setOpen(!isOpen)} />
      {isOpen && <HubPopover anchor={button} edge={edge} label={id} onClose={() => setOpen(false)}><div class="hb-caption" style={{ width: "220px", padding: "12px" }}>{popovers.value.rows.map((row) => <p key={row} class="row" style={{ height: "24px" }}>{row}</p>)}{t("common.close")}</div></HubPopover>}
    </div>
  );
}

const CHOICES = [{ value: "a", title: "Same name" }, { value: "b", title: "Same name" }, { value: "c", title: "A title that is much longer than its control" }];

function Pickers(): JSX.Element {
  const [value, setValue] = useState<string>();
  const [asked, setAsked] = useState(0);
  const { stored, pickers } = popovers.value;
  return (
    <div style={{ position: "absolute", left: "20px", top: "20px", display: "flex", flexDirection: "column", gap: "8px" }}>
      <HubMenuPicker label="Stored" width={180} options={CHOICES} value={value ?? stored} onChange={(next) => { setValue(next); setAsked(asked + 1); }} />
      <span id="asked">{asked}</span>
      <HubMenuPicker label="Empty" width={180} options={[]} value="x" onChange={() => setAsked(asked + 1)} />
      <HubMenuPicker label="Off" width={180} isEnabled={false} options={CHOICES} value="a" onChange={() => undefined} />
      <div id="many" style={{ height: "80px", overflow: "auto" }}>{Array.from({ length: pickers }, (_, index) => <HubMenuPicker key={index} label={`Model ${index}`} width={180} options={Array.from({ length: 200 }, (__, at) => ({ value: at, title: `Model number ${at}` }))} value={index} onChange={() => undefined} />)}</div>
      <HubSwitch label="Regular" isOn={popovers.value.isOn} onChange={(isOn) => { popovers.value = { ...popovers.value, isOn }; }} />
      <HubSwitch label="Small" size="small" isOn={false} onChange={() => undefined} /><HubSwitch label="Mini" size="mini" isOn isEnabled={false} onChange={() => undefined} />
      <HubCheckbox label="With its words" isOn={popovers.value.isOn} onChange={(isOn) => { popovers.value = { ...popovers.value, isOn }; }} />
      <HubCheckbox label="Unseen name" isOn={false} onChange={() => undefined}><span /></HubCheckbox>
    </div>
  );
}

const Scene = (): JSX.Element => (
  <div style={{ position: "relative", width: "100vw", height: "100vh" }}>
    <Pickers />
    <Placed id="above" edge="above" style={{ left: "480px", top: "360px" }} />
    <Placed id="below" edge="below" style={{ left: "480px", top: "300px" }} />
    <Placed id="beside" edge="beside" style={{ left: "480px", top: "420px" }} />
    <Placed id="before" edge="before" style={{ left: "480px", top: "480px" }} />
    <Placed id="no-above" edge="above" style={{ left: "480px", top: "10px" }} />
    <Placed id="no-below" edge="below" style={{ left: "480px", bottom: "10px" }} />
    <Placed id="no-beside" edge="beside" style={{ right: "10px", top: "300px" }} />
    <Placed id="no-before" edge="before" style={{ left: "10px", top: "480px" }} />
    <Placed id="corner" edge="below" style={{ right: "10px", top: "10px" }} />
    {popovers.value.isThere && <Placed id="gone" edge="below" style={{ left: "620px", top: "300px" }} />}
  </div>
);
export const popoverScenes: Record<string, () => JSX.Element> = { popovers: () => <Scene /> };
