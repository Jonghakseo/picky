/** Boxes to write in (src/text-box/): one that submits, one for paragraphs, one that is off, and what a page does to them from outside. */
import { signal } from "@preact/signals";
import type { JSX } from "preact";
import { HubTextArea, HubTextField } from "../../src/hub/components/fields";
import { calls } from "./fixture";
import { expose } from "./expose";

const boxes = signal({ one: "", two: "", lines: "", off: "Kept as it is", focus: undefined as number | undefined, selectsAll: false, showsTwo: true });
const change = (part: Partial<typeof boxes.value>): void => { boxes.value = { ...boxes.value, ...part }; };
expose({ boxes });
const ask = (...call: [string, ...unknown[]]) => (): void => void calls.push(call);

function Scene(): JSX.Element {
  const { one, two, lines, off, focus, selectsAll, showsTwo } = boxes.value;
  return (
    <div class="part" style={{ width: "400px", display: "flex", flexDirection: "column", gap: "12px" }} onKeyDown={(event) => { if (event.key === "Escape" || event.key === "Enter") calls.push(["around", event.key]); }}>
      <HubTextField id="before" label="Before" value="" onInput={() => undefined} />
      <HubTextArea id="one" label="One" placeholder="Say something" lines={[1, 4]} value={one} focusKey={focus} selectsAll={selectsAll} onInput={(value) => change({ one: value })} onSubmit={ask("submit")} onCancel={ask("cancel")} onFocusChange={(isFocused) => calls.push(["focus", isFocused])} />
      {showsTwo && <HubTextArea id="two" label="Two" lines={[1, 4]} value={two} onInput={(value) => change({ two: value })} />}
      <HubTextArea id="lines" label="Lines" heights={[56, 96]} value={lines} onInput={(value) => change({ lines: value })} onSubmit={ask("lines")} />
      <HubTextArea id="off" label="Off" lines={[1, 2]} isEnabled={false} value={off} onInput={(value) => change({ off: value })} onSubmit={ask("off")} onCancel={ask("off cancel")} />
    </div>
  );
}
export const textBoxScenes: Record<string, () => JSX.Element> = { boxes: () => <Scene /> };
