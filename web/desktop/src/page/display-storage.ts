/**
 * What the HUD keeps for one display (`hud/display-state.ts`), in client-core. The page's own local storage would not do: client-core
 * serves its pages from another port at every start, and a browser keeps storage by port.
 */
import type { Topic } from "../../../client-core/src/page/protocol";
import type { KeyValueStore } from "../hud/display-state";
import type { PageSource } from "./source";

const NAME = "hud";

/** Resolves once client-core sent what it has, so that the dock is drawn in its place from the first frame. */
export async function displayStorage(source: PageSource, display: string): Promise<KeyValueStore> {
  const topic = `display/${display}` as const satisfies Topic;
  let kept = await new Promise<string | null>((resolve) => {
    // Nothing comes to a page that is not signed in, and it has to say so.
    source.signedOut.subscribe((isOut) => { if (isOut) resolve(null); });
    source.subscribe(topic, ({ values }) => resolve(values[NAME] === undefined ? null : JSON.stringify(values[NAME])));
  });
  let sent = kept;
  let isSending = false;
  // One at a time and only the newest: a drag changes it with every frame.
  const send = async (): Promise<void> => {
    if (isSending) return;
    isSending = true;
    while (sent !== kept && kept !== null) {
      sent = kept;
      await source.command("display.set", { display, key: NAME, value: JSON.parse(kept) as unknown });
    }
    isSending = false;
  };
  return {
    getItem: () => kept,
    setItem: (_key, value) => {
      kept = value;
      void send();
    },
  };
}
