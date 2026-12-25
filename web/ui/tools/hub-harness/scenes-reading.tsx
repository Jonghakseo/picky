/** A document alone, in the four looks (src/reading/), and what is asked of it. `readings.value` is what is shown. */
import { signal } from "@preact/signals";
import type { JSX } from "preact";
import { HubMenu } from "../../src/hub/components/menu";
import { ReadingDocument, type ReadingBlock, type ReadingPreset } from "../../src/reading/ReadingDocument";
import { calls } from "./fixture";
import { expose } from "./expose";

const ask = (name: string) => (...values: unknown[]): void => void calls.push([name, ...values]);
const readings = signal<{ text: string | ReadingBlock[]; preset: ReadingPreset; width: number; repliesTo?: boolean; hubMenu?: boolean; noLinks?: boolean; tick?: number }>({ text: "", preset: "hubReading", width: 560 });
expose({ readings });

function Scene(): JSX.Element {
  const { text, preset, width, repliesTo, hubMenu, noLinks, tick } = readings.value;
  return (
    <div class="part" style={{ width: "100vw", height: "100vh", overflow: "auto", background: "var(--picky-hub-color-canvas)" }}>
      <div id="reading" data-tick={tick} style={{ width: `${width}px` }}>
        <ReadingDocument
          text={text} preset={preset} {...(noLinks ? {} : { onOpenLink: ask("openLink"), onOpenFile: ask("openFile") })} {...(repliesTo ? { onReply: ask("reply") } : {})}
          {...(hubMenu ? { menu: ({ at, ...menu }) => <HubMenu anchor={at} {...menu} /> } : {})}
        />
      </div>
      <p id="beside" class="hb-selectable">Beside it</p>
    </div>
  );
}
export const readingScenes: Record<string, () => JSX.Element> = { reading: () => <Scene /> };
