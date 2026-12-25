import { expect, it } from "vitest";
import { DisplayStore } from "../hud/display-state";
import { displayStorage } from "./display-storage";
import { RecordedSource } from "./source";

const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

it("the dock is where client-core says it was, and a drag leaves its last place there", async () => {
  const source = new RecordedSource({});
  const opening = displayStorage(source, "42");
  source.set("display/42", { values: { hud: { position: { side: "left", anchorPercent: 30 }, preset: "large" } } });
  const store = new DisplayStore("42", await opening);
  expect(store.state.value).toMatchObject({ position: { side: "left", anchorPercent: 30 }, preset: "large" });

  let answer = (): void => {};
  source.answer = () => new Promise((resolve) => { answer = () => resolve({ ok: true, value: null }); });
  for (const anchorPercent of [31, 40, 55]) store.update({ position: { side: "left", anchorPercent } });
  answer();
  await settled();
  answer();
  await settled();
  expect(source.sent.map(({ name, args }) => [name, (args as { display: string; value: { position: { anchorPercent: number } } }).display, (args as { value: { position: { anchorPercent: number } } }).value.position.anchorPercent])).toEqual([["display.set", "42", 31], ["display.set", "42", 55]]);
});
