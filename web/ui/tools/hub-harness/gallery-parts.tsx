/** The shared components a few pages need: menus, popovers, segments, fields with a frame, a month, long lists, narrow rows. */
import type { JSX } from "preact";
import { useRef, useState } from "preact/hooks";
import { HubButton, HubTextLink } from "../../src/hub/components/buttons";
import { useHub } from "../../src/hub/components/environment";
import { counted } from "../../src/hub/components/counted";
import { HubDropArea } from "../../src/hub/components/drop";
import { HubFramedField, HubHiddenField, HubTextArea } from "../../src/hub/components/fields";
import { HubFitRow, HubMiddleCut } from "../../src/hub/components/fit";
import { HubMenu, useContextMenu, type HubMenuItem } from "../../src/hub/components/menu";
import { HubMenuPicker } from "../../src/hub/components/menus";
import { HubDialogBody, HubModalHeader } from "../../src/hub/components/modal";
import { HubDayPicker } from "../../src/hub/components/month";
import { HubPopover, type PopoverEdge } from "../../src/hub/components/popover";
import { HubBadgePill } from "../../src/hub/components/states";
import { HubChip, HubChips, HubRadio, HubRadioGroup, HubSegments } from "../../src/hub/components/toggles";
import { HubVirtualRows } from "../../src/hub/components/virtual-rows";
import { HubMarkdownEditor } from "../../src/hub/markdown/HubMarkdown";
import { calls } from "./fixture";

const press = (name: string) => (): void => void calls.push(["press", name]);
const DAY = new Date(2026, 0, 31, 9).getTime();
const PATH = "~/Library/Application Support/Picky/plugins/a-folder-with-a-long-name/index.ts";
const MENU: readonly HubMenuItem[] = [
  { heading: "Meeting" }, { title: "Rename", icon: "pencil", onSelect: press("rename") }, { title: "Not now", disabled: true, onSelect: press("not now") },
  { title: "Speakers", icon: "person.2", items: [{ title: "Automatic", isChecked: false, onSelect: press("automatic") }, { title: "Two speakers in one room", isChecked: true, onSelect: press("two") }] },
  "divider", { title: "Delete", icon: "trash", isDestructive: true, onSelect: press("delete") },
];

function Placed({ id, edge, title, align, height = 120 }: { id: string; edge: PopoverEdge; title: string; align?: "start" | "end"; height?: number }): JSX.Element {
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return <span><HubButton id={id} title={title} role="secondary" buttonRef={button} onPress={() => setOpen(!isOpen)} />{isOpen && <HubPopover anchor={button} edge={edge} {...(align ? { align } : {})} label={title} onClose={() => setOpen(false)}><div id={`${id}-content`} style={{ width: "260px", height: `${height}px`, padding: "8px" }}><HubTextLink title="Inside" onPress={press("inside")} /></div></HubPopover>}</span>;
}

function Menus(): JSX.Element {
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const context = useContextMenu();
  return (
    <div>
      <HubButton id="menu-button" title="Menu" role="secondary" buttonRef={button} onPress={() => setOpen(!isOpen)} />
      {isOpen && <HubMenu anchor={button} label="Menu" items={MENU} onClose={() => setOpen(false)} />}
      <div id="context" class="hb-card" tabIndex={0} style={{ padding: "12px 60px" }} onContextMenu={context.open}>Right click</div>
      {context.at && <HubMenu anchor={context.at} label="Context" items={MENU} onClose={context.close} />}
    </div>
  );
}

function LongList(): JSX.Element {
  const [count, setCount] = useState(300);
  return (
    <>
      <div id="list" style={{ height: "160px", overflow: "auto", scrollbarWidth: "none" }}><HubVirtualRows keys={Array.from({ length: count }, (_, index) => `row-${index}`)} estimate={24} scroller="#list">{(index) => <div class="row" style={{ height: index % 3 === 0 ? "40px" : "20px" }}>Row {index}</div>}</HubVirtualRows></div>
      <HubButton id="list-short" title="Three rows" role="secondary" onPress={() => setCount(3)} />
    </>
  );
}

export function GalleryParts(): JSX.Element {
  const { modals } = useHub();
  const [segment, setSegment] = useState<"a" | "b" | "c">("a");
  const [kind, setKind] = useState("all");
  const [picked, setPicked] = useState<"a" | "b">("a");
  const [radio, setRadio] = useState(0);
  const [text, setText] = useState("");
  const [secret, setSecret] = useState("");
  const [lines, setLines] = useState("Weekly");
  const [focus, setFocus] = useState<number>();
  const [day, setDay] = useState(DAY);
  const [file, setFile] = useState("none");
  const [width, setWidth] = useState(600);
  const [note, setNote] = useState("");
  const radios = (look: "framed" | "plain"): JSX.Element => <HubRadioGroup label={look}>{["Ask every time", "Ask once", "Never ask"].map((title, index) => <HubRadio key={title} look={look} title={title} detail="What it does, in a sentence." isOn={radio === index} onChoose={() => setRadio(index)}>{look === "plain" && <>For <HubMenuPicker isFitted label="Time" options={[{ value: "a", title: "1 min" }, { value: "b", title: "A much longer choice" }]} value={picked} onChange={setPicked} /></>}</HubRadio>)}</HubRadioGroup>;
  return (
    <div class="gallery">
      <Menus />
      <div><Placed id="below" edge="below" title="Below" /><Placed id="above" edge="above" title="Above" /><Placed id="beside" edge="beside" title="Beside" /><span style={{ marginLeft: "auto" }}><Placed id="below-end" edge="below" title="At the end" align="end" /></span></div>
      <div><HubSegments label="System" options={[{ value: "a", title: "Day" }, { value: "b", title: "Week" }, { value: "c", title: "Off", isEnabled: false }]} value={segment} onChange={setSegment} /><HubSegments label="Large" size="large" options={[{ value: "a", title: "Ask", icon: "sparkles" }, { value: "b", title: "By hand" }, { value: "c", title: "Off", isEnabled: false }]} value={segment} onChange={setSegment} /></div>
      <HubChips label="Kinds">{["all", "skills", "extensions"].map((value) => <HubChip key={value} title={value} isSelected={kind === value} onPress={() => setKind(value)} />)}</HubChips>
      <div class="wide">{radios("framed")}</div>
      <div class="wide">{radios("plain")}</div>
      <div class="wide"><HubFramedField id="search" label="Search" placeholder="Search" icon="magnifyingglass" value={text} onInput={setText} onSubmit={press("submit")} onCancel={press("cancel")}>{text && <HubBadgePill text="3" />}</HubFramedField></div>
      <div class="wide"><HubFramedField label="Off" isEnabled={false} icon="magnifyingglass" value="Off" onInput={() => undefined} /></div>
      <div class="wide"><HubHiddenField id="hidden" label="Password" placeholder="Password" value={secret} onInput={setSecret} /></div>
      <div class="wide"><HubTextArea id="lines" label="Name" lines={[1, 3]} value={lines} selectsAll focusKey={focus} onInput={setLines} onSubmit={press("name")} /></div>
      <div class="wide"><HubTextArea id="points" label="Hosts" isMonospaced heights={[56, 96]} placeholder="github.com" value={note} onInput={setNote} onSubmit={press("points")} /></div>
      <div><HubButton id="focus-area" title="Rename" role="secondary" onPress={() => setFocus((key = 0) => key + 1)} /><HubDayPicker label="Date" day={day} canPick={(at) => new Date(at).getDate() !== 13} onPick={setDay} /><HubButton id="open-area" title="Dialog" role="secondary" onPress={() => void modals.present({ label: "Area", content: () => <HubDialogBody><HubModalHeader title="Area" onClose={() => modals.dismiss()} /><HubTextArea id="dialog-area" label="Note" heights={[56, 96]} focusKey={0} value="Kept" onInput={() => undefined} /><HubButton title="Save" isDefault onPress={press("saved")} /></HubDialogBody> })} /></div>
      <div class="wide"><HubDropArea icon="doc.badge.arrow.up" title="Drop a file here" detail="A CSV from another manager" onFile={(dropped) => setFile(dropped?.name ?? "refused")}><HubButton title="Choose a file" role="secondary" onPress={press("choose")} /></HubDropArea></div>
      <div class="wide"><HubDropArea label="Client file" layout="row" onFile={(dropped) => setFile(dropped?.name ?? "refused")}><strong id="file">{file}</strong></HubDropArea></div>
      <div id="narrow" class="wide" style={{ width: `${width}px` }}>
        <HubFitRow><HubButton title="Set up in a Pickle" onPress={press("fit")} /><HubButton title="Do it by hand" role="secondary" onPress={press("fit")} /></HubFitRow>
        <HubMiddleCut text={PATH} />
        <HubMiddleCut lines={2} text={`${PATH}: ${PATH} exited with code 78`} />
      </div>
      <div><HubButton id="narrower" title="Narrower" role="secondary" onPress={() => setWidth(180)} /></div>
      <div id="counted" class="wide">{[[1, 1], [3, 1], [2, 5]].map(([pickles, days]) => <p key={pickles}>{counted("hub.stats.rhythm.calendar.summary", pickles!, days!)}</p>)}</div>
      <div class="wide"><LongList /></div>
      {new URLSearchParams(location.search).has("editor") && <div class="wide"><HubMarkdownEditor label="Memo" placeholder="Write the agenda" value={note} minHeight={84} maxHeight={320} onInput={setNote} /></div>}
    </div>
  );
}
