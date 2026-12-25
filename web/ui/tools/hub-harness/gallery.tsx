/** Every shared component in every state, for the eye and for the checks. */
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { HubButton, HubCircleButton, HubGlyphButton, HubPillButton, HubTextLink } from "../../src/hub/components/buttons";
import { HubCaption, HubCardNote, HubDisclosureRow, HubNotice, HubSettingsCard, HubSettingsDetails, HubSettingsRow, HubSettingsRowContent, HubSettingsSubheading, HubStatusText } from "../../src/hub/components/cards";
import { useHub } from "../../src/hub/components/environment";
import { HubSecretField, HubTextArea, HubTextField } from "../../src/hub/components/fields";
import { HubEllipsisMenu, HubMenuPicker } from "../../src/hub/components/menus";
import { confirm, HubDialogBody, HubModalHeader, initialFocus } from "../../src/hub/components/modal";
import { HubPopover } from "../../src/hub/components/popover";
import { HubBadgePill, HubEmptyState, HubInlineStatus, HubLoadingRow, HubPageHeader, HubPlaceholder, HubSectionHeading, HubSubsectionTitle } from "../../src/hub/components/states";
import { HubCheckbox, HubChoiceCards, HubSegments, HubSwitch } from "../../src/hub/components/toggles";
import { toggledTask } from "../../src/hub/markdown/document";
import { HubMarkdown, HubMarkdownEditor } from "../../src/hub/markdown/HubMarkdown";
import { calls } from "./fixture";

const DOCUMENT = "## Agenda\nThe **pricing** page and *why* it is `slow`.\n- [ ] 04:12 Ask Minji\n- [x] Read the [report](https://example.com)\n  - nested\n1. first\n> quoted\n```\nlet x = 1\n```";

/** A dialog that remembers: what is typed in it and how often it was made. */
function Memo(): JSX.Element {
  const { modals } = useHub();
  const [text, setText] = useState("");
  useEffect(() => { calls.push(["press", "made"]); }, []);
  return <HubDialogBody><HubModalHeader title="Memo" onClose={() => modals.dismiss()} /><HubTextField id="memo" label="Memo" value={text} inputRef={initialFocus} onInput={setText} /></HubDialogBody>;
}

/** A popover of a control at the right edge of the window. */
function EdgePopover(): JSX.Element {
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return <div style={{ justifyContent: "flex-end" }}><HubButton id="open-edge" title="At the edge" role="secondary" buttonRef={button} onPress={() => setOpen(!isOpen)} />{isOpen && <HubPopover anchor={button} label="Edge" onClose={() => setOpen(false)}><div style={{ width: "300px", height: "120px" }}>Edge</div></HubPopover>}</div>;
}

export function Gallery(): JSX.Element {
  const { modals } = useHub();
  const [isOn, setOn] = useState(true);
  const [choice, setChoice] = useState<"a" | "b">("a");
  const [picked, setPicked] = useState("b");
  const [text, setText] = useState("");
  const [secret, setSecret] = useState<string>();
  const [isOpen, setOpen] = useState(false);
  const [markdown, setMarkdown] = useState(DOCUMENT);
  const press = (name: string) => (): void => void calls.push(["press", name]);
  const options = [{ value: "a", title: "Apple" }, { value: "b", title: "Banana" }, { value: "c", title: "Blueberry" }, { value: "d", title: "A very long choice that a narrow menu cuts at its end" }];
  return (
    <div class="gallery">
      <div>{(["primary", "secondary", "danger"] as const).map((role) => <HubButton key={role} id={`button-${role}`} title={role} role={role} onPress={press(role)} />)}<HubButton title="With icon" icon="plus" onPress={press("icon")} /><HubButton title="Busy" isBusy onPress={press("busy")} /><HubButton id="button-disabled" title="Disabled" isEnabled={false} onPress={press("disabled")} /></div>
      <div><HubPillButton title="Open console" icon="arrow.up.right" onPress={press("pill")} /><HubPillButton title="Busy" isBusy onPress={press("pill")} /><HubTextLink title="See all" onPress={press("link")} /><HubTextLink title="Quiet" isQuiet onPress={press("link")} /><HubGlyphButton icon="xmark" label="Remove" onPress={press("glyph")} /><HubCircleButton icon="arrow.left" label="Back" onPress={press("circle")} /><HubEllipsisMenu label="More" actions={[{ title: "Rename", onSelect: press("rename") }, { title: "Not now", disabled: true, onSelect: press("not now") }, "divider", { title: "Delete", isDestructive: true, onSelect: press("delete") }]} /></div>
      <div><HubSwitch id="switch" label="Switch" isOn={isOn} onChange={setOn} /><HubSwitch label="Off" isOn={false} onChange={() => undefined} /><HubSwitch label="Disabled" isOn isEnabled={false} onChange={() => undefined} /><HubSwitch label="Small" size="small" isOn={isOn} onChange={setOn} /><HubSwitch label="Mini" size="mini" isOn={isOn} onChange={setOn} /><HubCheckbox label="Check box" isOn={isOn} onChange={setOn} /><HubCheckbox label="Off" isOn={false} onChange={() => undefined} /></div>
      <div class="wide"><HubSegments label="Segments" options={[{ value: "a", title: "One" }, { value: "b", title: "Two" }]} value={choice} onChange={setChoice} /></div>
      <div class="wide"><HubChoiceCards label="Choices" inset={0} options={[{ value: "a", title: "Accuracy", caption: "whisper-large-v3", detail: "Better with names." }, { value: "b", title: "Speed", detail: "A little faster." }]} value={choice} onChange={setChoice} /></div>
      <div><HubMenuPicker label="Fruit" width={180} options={options} value={picked} onChange={setPicked} /><HubMenuPicker label="Disabled" width={180} options={options} value="a" isEnabled={false} onChange={setPicked} /><HubMenuPicker label="Many" width={136} options={Array.from({ length: 60 }, (_, index) => ({ value: String(index), title: `Row ${index}` }))} value="30" onChange={press("many")} /></div>
      <div class="wide"><HubTextField id="field" label="Field" placeholder="Placeholder" value={text} onInput={setText} onSubmit={press("submit")} onCancel={press("cancel")} /></div>
      <div class="wide"><HubTextField label="Invalid" isInvalid value="nope" onInput={() => undefined} /></div>
      <div class="wide"><HubTextField label="Path" isMonospaced value="~/work/shop" onInput={() => undefined} /></div>
      <div class="wide"><HubTextField label="Disabled" isEnabled={false} value="Off" onInput={() => undefined} /></div>
      <div class="wide"><HubSecretField id="secret" label="Key" isStored draft={secret} onInput={setSecret} /></div>
      <div class="wide"><HubTextArea id="area" label="Area" placeholder="Two to four lines" lines={[2, 4]} value={text} onInput={setText} onSubmit={press("area")} /></div>
      <HubSettingsCard title="Card" summary="What the card is about.">
        <HubSettingsRow title="A row" detail="Its explanation goes on until it has to wrap, because the control beside it keeps its own width."><HubSwitch label="A row" isOn={isOn} onChange={setOn} /></HubSettingsRow>
        <HubSettingsRow title="State and action"><HubStatusText text="Not allowed" tone="warning" /><HubButton title="Allow" role="secondary" onPress={press("allow")} /></HubSettingsRow>
        <HubSettingsRow title="Dimmed" isEnabled={false}><HubSwitch label="Dimmed" isOn isEnabled={false} onChange={() => undefined} /></HubSettingsRow>
        <HubSettingsSubheading title="A part" summary="Its own words." />
        <HubSettingsRowContent><HubCaption text="Full width." tone="danger" /></HubSettingsRowContent>
        <HubDisclosureRow title="Fold" isExpanded={isOpen} onToggle={setOpen}><p id="fold-content">Inside</p></HubDisclosureRow>
        <HubSettingsDetails details={["One explanation.", "Another one."]} />
        <HubCardNote text="A note at the end." />
      </HubSettingsCard>
      <HubSettingsCard title="Not here yet" isEnabled={false}><HubSettingsRow title="A row"><HubSwitch id="inert-switch" label="Inert" isOn onChange={setOn} /></HubSettingsRow></HubSettingsCard>
      <HubNotice text="A notice in a card of its own." />
      <div class="wide">{(["neutral", "success", "warning", "error"] as const).map((tone) => <HubInlineStatus key={tone} tone={tone} message={`A ${tone} line`} action={{ title: "Try again", onPress: press(tone) }} />)}</div>
      <HubLoadingRow message="Loading" />
      <HubEmptyState title="Nothing here" message="Things show up here once there are any." action={{ title: "Add one", onPress: press("empty") }} />
      <div class="wide"><HubPageHeader title="Page title" subtitle="What the page is for." /><HubSectionHeading title="Section" icon="book" link={{ title: "See all", onPress: press("section") }} /><HubSubsectionTitle title="Subsection" /></div>
      <div><HubBadgePill text="12" /><HubPlaceholder icon="photo" /></div>
      <div><HubButton id="open-dialog" title="Open dialog" role="secondary" onPress={() => void modals.present({ label: "Dialog", onDismiss: press("dismissed"), content: () => <HubDialogBody><HubModalHeader title="Dialog" meta="12 minutes" onClose={() => modals.dismiss()} /><p>Body</p><HubButton title="Main" isDefault onPress={press("main")} /></HubDialogBody> })} /><HubButton id="open-confirm" title="Confirm" role="danger" onPress={() => void confirm(modals, { title: "Delete it?", message: "It cannot be restored.", confirmTitle: "Delete", onConfirm: press("confirmed") })} /><HubButton id="open-memo" title="Memo" role="secondary" onPress={() => void modals.present({ label: "Memo", content: () => <Memo /> })} /><HubButton id="open-tall" title="Tall" role="secondary" onPress={() => void modals.present({ label: "Tall", content: () => <HubDialogBody><HubModalHeader title="Tall" onClose={() => modals.dismiss()} />{Array.from({ length: 60 }, (_, index) => <p key={index}>Line {index}</p>)}</HubDialogBody> })} /></div>
      <EdgePopover />
      <div class="wide"><HubMarkdown markdown={markdown} onToggleTask={(line) => setMarkdown(toggledTask(markdown, line) ?? markdown)} onOpenLink={(url) => calls.push(["link", url])} /></div>
      {new URLSearchParams(location.search).has("editor") && <div class="wide"><HubMarkdownEditor label="Notes" value={markdown} minHeight={84} maxHeight={320} onInput={setMarkdown} onSubmit={press("editor submit")} onCancel={press("editor cancel")} /></div>}
    </div>
  );
}
