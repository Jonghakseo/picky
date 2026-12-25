import { expect, it } from "vitest";
import { KeyboardLease } from "./keyboard-lease";

const [EDITOR, BROWSER] = [100, 200];

/** Windows with one foreground window; taking the right to be active away brings some other window forward, as Electron's call does. */
function desktop() {
  let front = EDITOR;
  const activatable = new Set<number>();
  const window = (handle: number) => ({
    handle,
    setActivatable: (isOn: boolean) => {
      if (isOn) activatable.add(handle);
      else activatable.delete(handle);
      if (!isOn) front = 999;
    },
    focus: () => {},
  });
  const lease = new KeyboardLease({ current: () => front, give: (handle) => { front = handle; return true; } });
  return { lease, window, activatable, front: () => front, userGoesTo: (handle: number) => { front = handle; } };
}

// parity: P05-032, P02-132
it("a card borrows the keyboard and gives it back to the app that had it", () => {
  const { lease, window, activatable, front } = desktop();
  const hud = window(1);
  lease.take(hud);
  expect([front(), activatable.has(1)]).toEqual([1, true]);
  lease.take(hud);
  lease.release(hud);
  expect([front(), activatable.has(1)]).toEqual([EDITOR, false]);
});

// parity: P05-035
it("focus is not pulled back from where the user went", () => {
  const { lease, window, front, userGoesTo, activatable } = desktop();
  const hud = window(1);
  lease.take(hud);
  userGoesTo(BROWSER);
  lease.blurred(hud);
  expect([front(), activatable.has(1)]).toEqual([BROWSER, false]);
  lease.release(hud);
  expect(front()).toBe(BROWSER);
  // The user comes back to the open card, and then closes it.
  lease.take(hud);
  lease.release(hud);
  expect(front()).toBe(BROWSER);
});

it("from one display's card to another's, the user's app is still the one to go back to", () => {
  const { lease, window, front, activatable } = desktop();
  const [left, right] = [window(1), window(2)];
  lease.take(left);
  lease.take(right);
  expect([front(), activatable.has(1)]).toEqual([2, false]);
  lease.release(left);
  expect(front()).toBe(2);
  lease.release(right);
  expect(front()).toBe(EDITOR);
});
